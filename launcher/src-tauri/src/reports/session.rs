//! A play session's frame figures, built from the game's 5-second
//! "times between presents" lines.

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

/// Presents before this much time has passed are the title screen and
/// shader warm-up, so their windows do not count.
const WARM_UP_US: u64 = 60_000_000;
/// Sessions shorter than this send no report.
const LEAST_US: u64 = 300_000_000;
/// Per-window values kept: 6 hours of 5-second windows.
const KEPT_WINDOWS: usize = 4_320;
/// The endpoint's bounds (telemetry/worker.js).
const MAX_MINUTES: f64 = 1_440.0;
const MAX_FRAME_MS: f64 = 60_000.0;
const MAX_FPS: f64 = 2_000.0;

static ANSI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*[A-Za-z]").unwrap());
static WINDOW: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"times between presents over (\d+) frames: shortest ([\d.]+) ms, median ([\d.]+), 95th percentile ([\d.]+), 99th ([\d.]+), longest ([\d.]+);.*total interval (\d+) us",
    )
    .unwrap()
});

/// The game's own lines saying which frame generation runs (crates/larp-gpu
/// `dlssfg.rs`, `xefg.rs`).
static FG_ON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\b(DLSS|FSR) frame generation: on, \d+ generated to each frame of the title \(([2-4])x\)",
    )
    .unwrap()
});
static FG_OFF: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"frame generation: [^;]*;? ?the title's frames are presented as they are|XeSS frame generation declined the swap chain|XeSS frame generation: not loaded",
    )
    .unwrap()
});
static FG_XESS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"XeSS frame generation: generating\b").unwrap());

/// Frame generation as the game's log last said it, in the order a tie is
/// settled.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Generation {
    Dlss(u8),
    Fsr(u8),
    Xess,
    Off,
    Unseen,
}

struct Window {
    frames: u64,
    median: f64,
    p95: f64,
    p99: f64,
}

#[derive(Default)]
pub(crate) struct SessionStats {
    seen_us: u64,
    frames: u64,
    counted_us: u64,
    longest: f64,
    kept: Vec<Window>,
    generation: Option<Generation>,
    /// Counted frames under each frame generation state.
    generation_frames: Vec<(Generation, u64)>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    pub minutes: f64,
    pub fps_avg: f64,
    pub low1pct_est: f64,
    pub frame_ms_median: f64,
    pub frame_ms_p95: f64,
    pub frame_ms_p99: f64,
    pub frame_ms_longest: f64,
    /// `off`, `dlss`, `fsr`, `xess` or `unknown`: what the game's log said
    /// ran for most counted frames.
    pub frame_generation_ran: &'static str,
    /// 2 to 4, for DLSS and FSR only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_generation_multiplier: Option<u8>,
}

impl SessionStats {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Takes one line of the game's output. True when it was a frame-time
    /// window, counted or skipped as warm-up.
    pub(crate) fn observe(&mut self, line: &str) -> bool {
        let plain = ANSI.replace_all(line, "");
        let Some(caps) = WINDOW.captures(&plain) else {
            if let Some(generation) = generation_line(&plain) {
                self.generation = Some(generation);
            }
            return false;
        };
        let number = |i: usize| {
            caps[i]
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && *v >= 0.0)
        };
        let (Ok(frames), Ok(us)) = (caps[1].parse::<u64>(), caps[7].parse::<u64>()) else {
            return false;
        };
        let (Some(median), Some(p95), Some(p99), Some(longest)) =
            (number(3), number(4), number(5), number(6))
        else {
            return false;
        };
        if frames == 0 || us == 0 {
            return false;
        }
        let warm = self.seen_us >= WARM_UP_US;
        self.seen_us = self.seen_us.saturating_add(us);
        if !warm {
            return true;
        }
        self.frames += frames;
        self.counted_us += us;
        self.longest = self.longest.max(longest);
        let generation = self.generation.unwrap_or(Generation::Unseen);
        match self
            .generation_frames
            .iter_mut()
            .find(|(g, _)| *g == generation)
        {
            Some((_, n)) => *n += frames,
            None => self.generation_frames.push((generation, frames)),
        }
        if self.kept.len() < KEPT_WINDOWS {
            self.kept.push(Window {
                frames,
                median,
                p95,
                p99,
            });
        }
        true
    }

    /// The session's figures, or `None` under 5 counted minutes.
    /// `frame_generation_setting_on`: what the settings asked for, used only
    /// when the log never said.
    pub(crate) fn summary(&self, frame_generation_setting_on: bool) -> Option<Summary> {
        if self.counted_us < LEAST_US || self.kept.is_empty() {
            return None;
        }
        let kept_frames: u64 = self.kept.iter().map(|w| w.frames).sum();
        let weighted_median = |value: fn(&Window) -> f64| {
            let mut pairs: Vec<(f64, u64)> =
                self.kept.iter().map(|w| (value(w), w.frames)).collect();
            pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut seen = 0;
            for (v, frames) in &pairs {
                seen += frames;
                if seen * 2 >= kept_frames {
                    return *v;
                }
            }
            pairs.last().map_or(0.0, |p| p.0)
        };
        let p99_mean = self
            .kept
            .iter()
            .map(|w| w.p99 * w.frames as f64)
            .sum::<f64>()
            / kept_frames as f64;
        // Kept within the bounds the endpoint accepts, so that a stall (sleep,
        // a minimized window) or a day-long session does not lose the report.
        let ms = |v: f64| round1(v.min(MAX_FRAME_MS));
        let rate = |v: f64| round1(v.min(MAX_FPS));
        let low = if p99_mean > 0.0 {
            1000.0 / p99_mean
        } else {
            0.0
        };
        let ran = self.generation_ran(frame_generation_setting_on);
        Some(Summary {
            minutes: round1((self.counted_us as f64 / 60e6).min(MAX_MINUTES)),
            fps_avg: rate(self.frames as f64 * 1e6 / self.counted_us as f64),
            low1pct_est: rate(low),
            frame_ms_median: ms(weighted_median(|w| w.median)),
            frame_ms_p95: ms(weighted_median(|w| w.p95)),
            frame_ms_p99: ms(weighted_median(|w| w.p99)),
            frame_ms_longest: ms(self.longest),
            frame_generation_ran: ran.0,
            frame_generation_multiplier: ran.1,
        })
    }

    fn generation_ran(&self, setting_on: bool) -> (&'static str, Option<u8>) {
        let most = self
            .generation_frames
            .iter()
            .max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(&a.0)))
            .map_or(Generation::Unseen, |(g, _)| *g);
        match most {
            Generation::Dlss(m) => ("dlss", Some(m)),
            Generation::Fsr(m) => ("fsr", Some(m)),
            Generation::Xess => ("xess", None),
            Generation::Off => ("off", None),
            Generation::Unseen if setting_on => ("unknown", None),
            Generation::Unseen => ("off", None),
        }
    }
}

fn generation_line(plain: &str) -> Option<Generation> {
    if let Some(caps) = FG_ON.captures(plain) {
        let m = caps[2].parse().ok()?;
        return Some(if &caps[1] == "DLSS" {
            Generation::Dlss(m)
        } else {
            Generation::Fsr(m)
        });
    }
    if FG_XESS.is_match(plain) {
        return Some(Generation::Xess);
    }
    FG_OFF.is_match(plain).then_some(Generation::Off)
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(n: u32, median: f64, p95: f64, p99: f64, longest: f64, us: u64) -> String {
        format!(
            "times between presents over {n} frames: shortest 5.0 ms, median {median:.1}, 95th percentile {p95:.1}, \
             99th {p99:.1}, longest {longest:.1}; change from one to the next: median 0.5 ms, 95th percentile 1.0, \
             largest 3.0; total interval {us} us"
        )
    }

    fn warmed() -> SessionStats {
        let mut stats = SessionStats::new();
        for _ in 0..12 {
            assert!(stats.observe(&line(300, 16.0, 20.0, 25.0, 40.0, 5_000_000)));
        }
        stats
    }

    const FG: &str = "2026-12-27T10:00:00Z \u{1b}[32m INFO\u{1b}[0m larp_gpu::dlssfg: ";

    fn minutes_of(stats: &mut SessionStats, minutes: u32) {
        for _ in 0..minutes * 12 {
            stats.observe(&line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000));
        }
    }

    #[test]
    fn records_dlss_and_its_multiplier_from_the_log() {
        let mut stats = warmed();
        assert!(!stats.observe(&format!(
            "{FG}DLSS frame generation: on, 1 generated to each frame of the title (2x); Streamline presents and paces generated_each=1"
        )));
        minutes_of(&mut stats, 6);
        let s = stats.summary(true).unwrap();
        assert_eq!(s.frame_generation_ran, "dlss");
        assert_eq!(s.frame_generation_multiplier, Some(2));
    }

    #[test]
    fn the_generator_with_most_counted_frames_wins() {
        let mut stats = warmed();
        stats.observe(&format!(
            "{FG}FSR frame generation: on, 1 generated to each frame of the title (2x)"
        ));
        minutes_of(&mut stats, 4);
        stats.observe(&format!(
            "{FG}frame generation: off; the title's frames are presented as they are"
        ));
        minutes_of(&mut stats, 2);
        let s = stats.summary(true).unwrap();
        assert_eq!(
            (s.frame_generation_ran, s.frame_generation_multiplier),
            ("fsr", Some(2))
        );
    }

    #[test]
    fn xess_is_recorded_without_a_multiplier() {
        let mut stats = warmed();
        stats.observe(&format!("{FG}XeSS frame generation: generating shown=2"));
        minutes_of(&mut stats, 6);
        let s = stats.summary(true).unwrap();
        assert_eq!(
            (s.frame_generation_ran, s.frame_generation_multiplier),
            ("xess", None)
        );
    }

    #[test]
    fn xess_declining_counts_as_off() {
        let mut stats = warmed();
        stats.observe(&format!(
            "{FG}XeSS frame generation declined the swap chain, using plain presentation why=x"
        ));
        minutes_of(&mut stats, 6);
        let s = stats.summary(true).unwrap();
        assert_eq!(
            (s.frame_generation_ran, s.frame_generation_multiplier),
            ("off", None)
        );
    }

    #[test]
    fn fsr_failing_to_start_counts_as_off() {
        let mut stats = warmed();
        stats.observe(&format!(
            "{FG}FSR frame generation: the context could not be made; the title's frames are presented as they are"
        ));
        minutes_of(&mut stats, 6);
        assert_eq!(stats.summary(true).unwrap().frame_generation_ran, "off");
    }

    #[test]
    fn no_line_is_off_only_when_the_setting_is_off() {
        let mut stats = warmed();
        minutes_of(&mut stats, 6);
        assert_eq!(stats.summary(false).unwrap().frame_generation_ran, "off");
        assert_eq!(stats.summary(true).unwrap().frame_generation_ran, "unknown");
        assert_eq!(
            stats.summary(true).unwrap().frame_generation_multiplier,
            None
        );
    }

    #[test]
    fn paused_lines_change_nothing() {
        let mut stats = warmed();
        stats.observe(&format!(
            "{FG}DLSS frame generation: on, 2 generated to each frame of the title (3x)"
        ));
        for _ in 0..72 {
            stats.observe(&format!("{FG}DLSS frame generation: paused for frame"));
            stats.observe(&line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000));
        }
        let s = stats.summary(true).unwrap();
        assert_eq!(
            (s.frame_generation_ran, s.frame_generation_multiplier),
            ("dlss", Some(3))
        );
    }

    #[test]
    fn the_first_minute_does_not_count() {
        let mut stats = warmed();
        for _ in 0..60 {
            stats.observe(&line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000));
        }
        let summary = stats.summary(false).unwrap();
        assert_eq!(summary.minutes, 5.0);
        assert_eq!(summary.fps_avg, 60.0);
        assert_eq!(summary.frame_ms_median, 10.0);
        assert_eq!(summary.frame_ms_p95, 12.0);
        assert_eq!(summary.frame_ms_p99, 14.0);
        assert_eq!(summary.frame_ms_longest, 30.0);
        assert_eq!(summary.low1pct_est, 71.4);
    }

    #[test]
    fn under_five_counted_minutes_is_no_report() {
        let mut stats = warmed();
        for _ in 0..59 {
            stats.observe(&line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000));
        }
        assert_eq!(stats.summary(false), None);
    }

    #[test]
    fn weighting_follows_frames() {
        let mut stats = warmed();
        for _ in 0..30 {
            stats.observe(&line(100, 30.0, 35.0, 40.0, 50.0, 5_000_000));
            stats.observe(&line(500, 8.0, 9.0, 10.0, 20.0, 5_000_000));
        }
        let summary = stats.summary(false).unwrap();
        assert_eq!(summary.frame_ms_median, 8.0);
        assert_eq!(summary.fps_avg, 60.0);
        assert_eq!(summary.frame_ms_longest, 50.0);
    }

    #[test]
    fn prefixed_and_coloured_lines_parse() {
        let mut stats = SessionStats::new();
        let text = format!(
            "2026-12-26T10:00:00Z \u{1b}[32m INFO\u{1b}[0m larp_gpu::host: {}",
            line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000)
        );
        assert!(stats.observe(&text));
    }

    #[test]
    fn other_and_malformed_lines_are_ignored() {
        let mut stats = SessionStats::new();
        assert!(!stats.observe("60.0 fps, 16.7 ms/frame"));
        let good = line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000);
        assert!(
            !stats.observe(&good.replace("total interval 5000000 us", "total interval abc us"))
        );
        assert!(!stats.observe(&line(0, 10.0, 12.0, 14.0, 30.0, 5_000_000)));
        assert!(!stats.observe(&line(300, 10.0, 12.0, 14.0, 30.0, 0)));
    }

    #[test]
    fn a_long_stall_is_capped_to_what_the_endpoint_accepts() {
        let mut stats = warmed();
        for _ in 0..59 {
            stats.observe(&line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000));
        }
        stats.observe(&line(300, 10.0, 12.0, 14.0, 90_000.0, 5_000_000));
        assert_eq!(stats.summary(false).unwrap().frame_ms_longest, 60_000.0);
    }

    #[test]
    fn a_day_long_session_is_capped_to_what_the_endpoint_accepts() {
        let mut stats = warmed();
        for _ in 0..17_400 {
            stats.observe(&line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000));
        }
        assert_eq!(stats.summary(false).unwrap().minutes, 1440.0);
    }

    #[test]
    fn window_cap_keeps_totals() {
        let mut stats = warmed();
        for _ in 0..4_320 {
            stats.observe(&line(300, 10.0, 12.0, 14.0, 30.0, 5_000_000));
        }
        for _ in 0..80 {
            stats.observe(&line(300, 50.0, 60.0, 70.0, 99.0, 5_000_000));
        }
        let summary = stats.summary(false).unwrap();
        assert_eq!(summary.frame_ms_median, 10.0);
        assert_eq!(summary.frame_ms_longest, 99.0);
        assert_eq!(summary.minutes, 366.7);
    }
}
