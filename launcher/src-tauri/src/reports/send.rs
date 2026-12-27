//! Collecting a play session and sending its report after the game exits.

use std::io::Write;
use std::path::Path;
use std::sync::{Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use super::foreground::{self, Foreground};
use super::report::{self, Settings};
use super::session::SessionStats;
use super::store::{self, Answer};
use super::vram::{self, Sampler};
use crate::config::Config;
use crate::hardware::Hardware;
use crate::process::Kind;

const TIMEOUT: Duration = Duration::from_secs(20);

/// Reports still being built or sent, so that a launcher about to quit
/// (quick play) can let them finish first.
static IN_FLIGHT: (Mutex<usize>, Condvar) = (Mutex::new(0), Condvar::new());

/// Counts one report in flight from when the game exits until it is sent
/// or dropped.
pub(crate) struct Sending(());

impl Sending {
    pub(crate) fn start() -> Self {
        *IN_FLIGHT.0.lock().unwrap() += 1;
        Self(())
    }
}

impl Drop for Sending {
    fn drop(&mut self) {
        let mut count = IN_FLIGHT.0.lock().unwrap();
        *count = count.saturating_sub(1);
        IN_FLIGHT.1.notify_all();
    }
}

/// Waits until no report is in flight, at most `limit`. True when none is.
pub(crate) fn wait_for_sends(limit: Duration) -> bool {
    let count = IN_FLIGHT.0.lock().unwrap();
    let (count, _) = IN_FLIGHT
        .1
        .wait_timeout_while(count, limit, |count| *count > 0)
        .unwrap();
    *count == 0
}

/// A play session that collects: it exists only after the player's yes.
pub(crate) struct Collecting {
    stats: SessionStats,
    vram: Option<Sampler>,
    foreground: Option<Foreground>,
    settings: Settings,
    mods: bool,
    hardware: Hardware,
}

impl Collecting {
    /// Starts reading the game's video memory once its process is known.
    pub(crate) fn watch_process(&mut self, pid: u32) {
        if self.vram.is_none() && pid != 0 {
            self.vram = vram::for_process(pid);
        }
        if self.foreground.is_none() && pid != 0 {
            self.foreground = foreground::for_process(pid);
        }
    }

    /// Takes one line of the game's output; see [`SessionStats::observe`].
    pub(crate) fn observe_line(&mut self, line: &str) -> bool {
        let foreground = &self.foreground;
        self.stats.observe(line, || {
            foreground.as_ref().map(Foreground::take_away_seconds)
        })
    }
}

/// A collecting session for `kind`, or `None` unless it is play, this
/// build sends reports and the stored answer is yes.
pub(crate) fn begin(
    base: &Path,
    kind: Kind,
    config: &Config,
    hardware: &Hardware,
) -> Option<Collecting> {
    begin_with(super::available(), base, kind, config, hardware)
}

pub(crate) fn begin_with(
    available: bool,
    base: &Path,
    kind: Kind,
    config: &Config,
    hardware: &Hardware,
) -> Option<Collecting> {
    if kind != Kind::Play || !available || store::load(base).answer != Answer::Yes {
        return None;
    }
    let values = crate::settings::load(&config.paths.data_dir).unwrap_or_default();
    Some(Collecting {
        stats: SessionStats::new(),
        vram: None,
        foreground: None,
        settings: Settings::capture(config, &values, hardware),
        mods: report::mods_on(config),
        hardware: hardware.clone(),
    })
}

/// After the game exits: builds the report and sends it on a thread of its
/// own. `None` when nothing is sent.
pub(crate) fn finish(
    collecting: Collecting,
    base: &Path,
    failed: bool,
    build: Option<String>,
) -> Option<JoinHandle<()>> {
    finish_with(
        super::REPORT_URL.filter(|_| super::available()),
        collecting,
        base,
        failed,
        build,
    )
}

pub(crate) fn finish_with(
    url: Option<&str>,
    collecting: Collecting,
    base: &Path,
    failed: bool,
    build: Option<String>,
) -> Option<JoinHandle<()>> {
    let vram_peak = collecting.vram.and_then(Sampler::finish);
    // Never seen in front (another process's window, or no check): every
    // window counts and the report leaves the field out.
    let tracked = collecting.foreground.is_some_and(Foreground::finish);
    let url = url?.to_owned();
    let summary = collecting
        .stats
        .summary(collecting.settings.frame_generation_on(), tracked)?;
    // The player may have turned reports off while the game ran.
    let current = store::load(base);
    let today = store::utc_today();
    if current.answer != Answer::Yes || !current.may_send(&today) {
        return None;
    }
    let install_id = current.install_id?;
    let report = report::build(
        &install_id,
        build,
        &collecting.hardware,
        collecting.settings,
        summary,
        vram_peak,
        !failed,
        collecting.mods,
    );
    let json = serde_json::to_string(&report).ok()?;
    let base = base.to_owned();
    Some(std::thread::spawn(move || match post(&url, &json) {
        Ok(()) => {
            // Only count against a store still read as yes: never write back
            // an answer the player changed, or a store that could not be read.
            let mut store = store::load(&base);
            if store.answer == Answer::Yes {
                store.note_sent(&today);
                let _ = store::save(&base, &store);
            }
        }
        Err(error) => log(&base, &format!("performance report not sent: {error}")),
    }))
}

/// Sends `json` once. The error never carries the address.
pub(crate) fn post(url: &str, json: &str) -> Result<(), String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(TIMEOUT)
        .build()
        .map_err(|_| "no HTTP client".to_owned())?;
    let reply = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(json.to_owned())
        .send()
        .map_err(|error| {
            if error.is_timeout() {
                "timed out".to_owned()
            } else if error.is_connect() {
                "could not connect".to_owned()
            } else {
                "request failed".to_owned()
            }
        })?;
    if reply.status().is_success() {
        Ok(())
    } else {
        Err(format!("HTTP {}", reply.status().as_u16()))
    }
}

fn log(base: &Path, line: &str) {
    let logs = base.join("logs");
    let _ = std::fs::create_dir_all(&logs);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(logs.join("launcher.log"))
    {
        let _ = writeln!(file, "{line}");
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    use super::*;
    use crate::reports::store::{self, Answer};

    struct Request {
        line: String,
        content_type: String,
        body: String,
    }

    /// Serves one HTTP reply with `status` and hands back what was asked.
    fn server(status: u16) -> (String, mpsc::Receiver<Request>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/report", listener.local_addr().unwrap());
        let (send, receive) = mpsc::channel();
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let (mut length, mut content_type) = (0usize, String::new());
            loop {
                let mut header = String::new();
                reader.read_line(&mut header).unwrap();
                let header = header.trim_end();
                if header.is_empty() {
                    break;
                }
                let (name, value) = header.split_once(':').unwrap();
                match name.to_ascii_lowercase().as_str() {
                    "content-length" => length = value.trim().parse().unwrap(),
                    "content-type" => content_type = value.trim().to_owned(),
                    _ => {}
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let mut stream = stream;
            write!(
                stream,
                "HTTP/1.1 {status} X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
            )
            .unwrap();
            send.send(Request {
                line,
                content_type,
                body: String::from_utf8(body).unwrap(),
            })
            .unwrap();
        });
        (url, receive)
    }

    fn hardware() -> crate::hardware::Hardware {
        serde_json::from_value(serde_json::json!({
            "gpu": "RTX 5070", "arch": "blackwell", "vendorId": 0x10de,
            "vramBytes": 12_820_939_776u64, "logicalCores": 16, "os": "Windows",
        }))
        .unwrap()
    }

    fn window() -> String {
        "times between presents over 300 frames: shortest 5.0 ms, median 16.0, 95th percentile 20.0, 99th 25.0, \
         longest 40.0; change from one to the next: median 0.5 ms, 95th percentile 1.0, largest 3.0; total \
         interval 5000000 us"
            .to_owned()
    }

    /// A collecting session of 6 counted minutes after the minute of warm-up.
    fn six_minutes(base: &Path) -> Collecting {
        let mut collecting =
            begin_with(true, base, Kind::Play, &Config::default(), &hardware()).unwrap();
        for _ in 0..(12 + 72) {
            collecting.observe_line(&window());
        }
        collecting
    }

    #[test]
    fn post_sends_json_and_accepts_2xx() {
        let (url, asked) = server(204);
        assert_eq!(post(&url, r#"{"schema":1}"#), Ok(()));
        let request = asked.recv().unwrap();
        assert!(
            request.line.starts_with("POST /v1/report "),
            "{}",
            request.line
        );
        assert_eq!(request.content_type, "application/json");
        assert_eq!(request.body, r#"{"schema":1}"#);
    }

    #[test]
    fn post_reports_a_refusal_without_the_url() {
        let (url, _asked) = server(429);
        assert_eq!(post(&url, "{}"), Err("HTTP 429".into()));
        let closed = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/report", closed.local_addr().unwrap());
        drop(closed);
        let error = post(&url, "{}").unwrap_err();
        assert!(!error.contains("127.0.0.1"), "{error}");
    }

    #[test]
    fn no_collecting_when_not_play_or_not_yes() {
        let temp = tempfile::tempdir().unwrap();
        store::set_answer(temp.path(), true).unwrap();
        assert!(
            begin_with(
                true,
                temp.path(),
                Kind::Shaders,
                &Config::default(),
                &hardware()
            )
            .is_none()
        );
        assert!(
            begin_with(
                false,
                temp.path(),
                Kind::Play,
                &Config::default(),
                &hardware()
            )
            .is_none()
        );
        store::set_answer(temp.path(), false).unwrap();
        assert!(
            begin_with(
                true,
                temp.path(),
                Kind::Play,
                &Config::default(),
                &hardware()
            )
            .is_none()
        );
        let unasked = tempfile::tempdir().unwrap();
        assert!(
            begin_with(
                true,
                unasked.path(),
                Kind::Play,
                &Config::default(),
                &hardware()
            )
            .is_none()
        );
    }

    #[test]
    fn turning_off_mid_session_sends_nothing() {
        let temp = tempfile::tempdir().unwrap();
        store::set_answer(temp.path(), true).unwrap();
        let collecting = six_minutes(temp.path());
        store::set_answer(temp.path(), false).unwrap();
        let (url, _asked) = server(204);
        assert!(finish_with(Some(&url), collecting, temp.path(), false, None).is_none());
    }

    #[test]
    fn a_crash_after_five_minutes_still_reports() {
        let temp = tempfile::tempdir().unwrap();
        store::set_answer(temp.path(), true).unwrap();
        let collecting = six_minutes(temp.path());
        let (url, asked) = server(204);
        finish_with(Some(&url), collecting, temp.path(), true, None)
            .unwrap()
            .join()
            .unwrap();
        let body: serde_json::Value = serde_json::from_str(&asked.recv().unwrap().body).unwrap();
        assert_eq!(body["session"]["cleanExit"], false);
        assert_eq!(body["session"]["minutes"], 6.0);
        assert_eq!(store::load(temp.path()).sent_today, 1);
    }

    #[test]
    fn a_failed_send_leaves_the_count() {
        let temp = tempfile::tempdir().unwrap();
        store::set_answer(temp.path(), true).unwrap();
        let collecting = six_minutes(temp.path());
        let (url, _asked) = server(500);
        finish_with(Some(&url), collecting, temp.path(), false, None)
            .unwrap()
            .join()
            .unwrap();
        let after = store::load(temp.path());
        assert_eq!(after.answer, Answer::Yes);
        assert_eq!(after.sent_today, 0);
        let log = std::fs::read_to_string(temp.path().join("logs").join("launcher.log")).unwrap();
        assert!(
            log.contains("performance report not sent: HTTP 500"),
            "{log}"
        );
    }

    #[test]
    fn a_send_in_flight_holds_the_wait() {
        let sending = Sending::start();
        assert!(!wait_for_sends(Duration::from_millis(50)));
        drop(sending);
        assert!(wait_for_sends(Duration::from_millis(50)));
    }

    #[test]
    fn a_store_changed_during_the_send_is_left_alone() {
        let temp = tempfile::tempdir().unwrap();
        store::set_answer(temp.path(), true).unwrap();
        let collecting = six_minutes(temp.path());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/report", listener.local_addr().unwrap());
        let (release, released) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 16384];
            let _ = stream.read(&mut buffer).unwrap();
            released.recv().unwrap();
            write!(
                stream,
                "HTTP/1.1 204 X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
            )
            .unwrap();
        });
        let sending = finish_with(Some(&url), collecting, temp.path(), false, None).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        std::fs::write(temp.path().join(store::FILE), "{not json").unwrap();
        release.send(()).unwrap();
        sending.join().unwrap();
        assert_eq!(
            std::fs::read_to_string(temp.path().join(store::FILE)).unwrap(),
            "{not json"
        );
    }

    #[test]
    fn a_short_session_sends_nothing() {
        let temp = tempfile::tempdir().unwrap();
        store::set_answer(temp.path(), true).unwrap();
        let mut collecting = begin_with(
            true,
            temp.path(),
            Kind::Play,
            &Config::default(),
            &hardware(),
        )
        .unwrap();
        for _ in 0..(12 + 59) {
            collecting.observe_line(&window());
        }
        let (url, _asked) = server(204);
        assert!(finish_with(Some(&url), collecting, temp.path(), false, None).is_none());
    }
}
