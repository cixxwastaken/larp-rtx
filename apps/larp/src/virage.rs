//! Runs started by the VIrage benchmark (https://github.com/VIrage-bench/VIrage).
//!
//! VIrage starts `larp.exe run <game> --execute` itself, not through the launcher, so
//! nothing of `launch.ps1` is in place: the title would hold its own 30 fps cap, every
//! mod in the mods folders would load beside `virage.dll` (VIrage asks for no other
//! script hook or trainer in a run), and the cache would be a new, empty one beside the
//! game folder, translated during the measured flight while Windows Defender scans every
//! new file (a run of 2026-12-21 was marked `contaminated` by that load). VIrage also ends
//! each run by terminating the process, which our crash marker takes for a crash: the next
//! start, VIrage's or the player's, would come up in Safe Mode.
//!
//! When VIrage's variables are present this fills in the launcher's choices, each only
//! where the tester left the variable unset or empty (so `LARP_FRAME_RATE=40`,
//! `LARP_NO_MODS=0` or VIrage's own `--cache` still win), and [`running`] keeps the
//! crash marker out of the run. Outside VIrage it reads two variables and does nothing else.

use std::path::{Path, PathBuf};

/// Variables VIrage's runner sets for every run (record.py), never by hand.
const MARKERS: [&str; 2] = ["VIRAGE_FLIGHT", "BENCHMARK_FRAME_FILE"];

/// The launcher's choices for a benchmark run: 60 fps (options.ini's default) and no mods.
const FIXED: [(&str, &str); 2] = [("LARP_FRAME_RATE", "60"), ("LARP_NO_MODS", "1")];

fn set(get: &impl Fn(&str) -> Option<String>, name: &str) -> bool {
    get(name).is_some_and(|v| !v.trim().is_empty())
}

/// Whether VIrage started this run.
pub fn running(get: impl Fn(&str) -> Option<String>) -> bool {
    MARKERS.iter().any(|m| get(m).is_some())
}

/// The variables to set for this run, given a reader of the environment and the package's
/// own cache folder (`<package>\cache`, the launcher's `LARP_CACHE_DIR`) when it exists.
pub fn defaults(get: impl Fn(&str) -> Option<String>, package_cache: Option<&Path>) -> Vec<(&'static str, String)> {
    if !running(&get) {
        return Vec::new();
    }
    let mut out: Vec<(&'static str, String)> = FIXED
        .iter()
        .filter(|(var, _)| !set(&get, var))
        .map(|(var, value)| (*var, value.to_string()))
        .collect();
    if let Some(cache) = package_cache {
        if !set(&get, "LARP_CACHE_DIR") {
            out.push(("LARP_CACHE_DIR", cache.display().to_string()));
        }
    }
    out
}

/// `<package>\cache` beside `bin\larp.exe`, when that folder exists (a package that has
/// been played through its launcher).
fn package_cache() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let cache = exe.parent()?.parent()?.join("cache");
    cache.is_dir().then_some(cache)
}

/// Whether VIrage started this run, from the process environment.
pub fn running_now() -> bool {
    running(|name| std::env::var(name).ok())
}

/// Puts [`defaults`] in place and says so. Call at the start of `run`, before the cache
/// folder, Safe Mode, the settings, the mods or the title read the environment.
pub fn apply() {
    if !running_now() {
        return;
    }
    let set = defaults(|name| std::env::var(name).ok(), package_cache().as_deref());
    for (var, value) in &set {
        // SAFETY: at the start of `run`, before any thread of ours reads the environment.
        unsafe { std::env::set_var(var, value) };
    }
    let list: Vec<String> = set.iter().map(|(v, x)| format!("{v}={x}")).collect();
    let line = format!(
        "virage: benchmark run; launcher defaults put in: {}; crash marker left out of this run",
        if list.is_empty() { "none (all set by the tester)".to_string() } else { list.join(", ") }
    );
    println!("{line}");
    tracing::info!("{line}");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env(vars: &[(&str, &str)]) -> HashMap<String, String> {
        vars.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn run(vars: &[(&str, &str)], cache: Option<&str>) -> Vec<(&'static str, String)> {
        let env = env(vars);
        defaults(|name| env.get(name).cloned(), cache.map(Path::new))
    }

    fn names(v: &[(&'static str, String)]) -> Vec<&'static str> {
        v.iter().map(|(n, _)| *n).collect()
    }

    #[test]
    fn nothing_outside_virage() {
        assert!(run(&[], Some("C:\\LarpRTX\\cache")).is_empty());
        assert!(run(&[("LARP_FRAME_RATE", "30")], None).is_empty());
        let e = env(&[]);
        assert!(!running(|n| e.get(n).cloned()));
    }

    #[test]
    fn virage_gets_60_fps_no_mods_and_the_package_cache() {
        let got = run(&[("VIRAGE_FLIGHT", "1")], Some("C:\\LarpRTX\\cache"));
        assert_eq!(
            got,
            vec![
                ("LARP_FRAME_RATE", "60".to_string()),
                ("LARP_NO_MODS", "1".to_string()),
                ("LARP_CACHE_DIR", "C:\\LarpRTX\\cache".to_string()),
            ]
        );
        // The scout mode and a runner that only names the frame file count too.
        assert_eq!(run(&[("VIRAGE_FLIGHT", "0")], None).len(), 2);
        assert_eq!(run(&[("BENCHMARK_FRAME_FILE", "C:\\runs\\x\\presents.csv")], None).len(), 2);
        let e = env(&[("VIRAGE_FLIGHT", "1")]);
        assert!(running(|n| e.get(n).cloned()));
    }

    #[test]
    fn no_package_cache_leaves_the_cache_alone() {
        assert_eq!(names(&run(&[("VIRAGE_FLIGHT", "1")], None)), vec!["LARP_FRAME_RATE", "LARP_NO_MODS"]);
    }

    #[test]
    fn the_testers_own_values_win() {
        assert!(run(
            &[
                ("VIRAGE_FLIGHT", "1"),
                ("LARP_FRAME_RATE", "40"),
                ("LARP_NO_MODS", "0"),
                ("LARP_CACHE_DIR", "D:\\bench-cache"),
            ],
            Some("C:\\LarpRTX\\cache"),
        )
        .is_empty());
        assert_eq!(
            names(&run(&[("VIRAGE_FLIGHT", "1"), ("LARP_NO_MODS", "0")], None)),
            vec!["LARP_FRAME_RATE"]
        );
    }

    #[test]
    fn an_empty_value_counts_as_unset() {
        assert_eq!(
            run(&[("VIRAGE_FLIGHT", "1"), ("LARP_FRAME_RATE", ""), ("LARP_NO_MODS", " "), ("LARP_CACHE_DIR", "")], Some("C:\\c"))
                .len(),
            3
        );
    }
}
