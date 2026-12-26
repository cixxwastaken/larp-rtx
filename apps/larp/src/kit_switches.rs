//! Switch names benchmark kits set, read as this build's own switches.
//!
//! A kit that asks for exact shader math, or for draws to wait for their
//! pipelines, may put the request in names this build never read:
//! `LARP_FAST_MATH=0` or `LARP_NV_FAST_FLOAT=0` for exact float math, and
//! `LARP_ASYNC_PIPELINES=0` or `LARP_COMPILE_ASYNC=0` for waits. The request
//! was then lost: the run kept the fast float passes (on by default outside
//! AMD) and dropped depth-tested world geometry and shadow draws whose
//! pipeline was still being made.
//!
//! An explicit off in one of those names is read here as this build's own
//! switch, `LARP_SHADER_OPT` with the fast float passes taken out and
//! `LARP_WAIT_PIPELINES=1`. The own switch is set only when it is not set
//! already, so an explicit own value still wins. A run that sets none of the
//! kit names is unchanged, and so is its shader cache key.
//!
//! The shader options are part of the shader cache key (`LARP_SHADER_OPT` is
//! one of `larp_shader::SWITCHES`), so a run with exact math neither reuses
//! nor overwrites translations made with fast math.
use std::ffi::{OsStr, OsString};

/// The fast float passes of `LARP_SHADER_OPT` (`larp_shader::emit`): 256
/// host float multiply for legacy instructions, 512 fast-math flags and
/// direct float intrinsics, 16384 host multiply outside a class check's cone.
/// The same three the default leaves out on AMD.
const FAST_FLOAT_PASSES: u32 = 256 | 512 | 16384;

/// Every optional pass but the fast float ones. The translator keeps only
/// the bits of passes it has, so passes added later stay on.
fn exact_float_mask() -> String {
    format!("{:#x}", !FAST_FLOAT_PASSES)
}

/// One kit request, read as the build's own switch.
#[derive(Debug, PartialEq, Eq)]
pub struct Read {
    pub kit: &'static str,
    pub kit_value: String,
    pub own: &'static str,
    pub own_value: String,
    pub what: &'static str,
}

/// Each own switch, the kit names that ask for it, and its value.
fn requests() -> [(&'static str, &'static [&'static str], String, &'static str); 2] {
    [
        (
            "LARP_SHADER_OPT",
            &["LARP_FAST_MATH", "LARP_NV_FAST_FLOAT"],
            exact_float_mask(),
            "exact float math: every shader pass but the fast float ones (256, 512, 16384)",
        ),
        (
            "LARP_WAIT_PIPELINES",
            &["LARP_ASYNC_PIPELINES", "LARP_COMPILE_ASYNC"],
            "1".to_owned(),
            "draws wait for their pipeline, world geometry and shadows too",
        ),
    ]
}

fn off(value: &OsStr) -> bool {
    value.to_str().map(str::trim).is_some_and(|v| {
        v == "0" || v.eq_ignore_ascii_case("off") || v.eq_ignore_ascii_case("false")
    })
}

/// What the environment `get` reads asks for: the own switches to set.
fn plan(get: impl Fn(&str) -> Option<OsString>) -> Vec<Read> {
    let mut out = Vec::new();
    for (own, kit_names, own_value, what) in requests() {
        if get(own).is_some() {
            continue;
        }
        let asked = kit_names
            .iter()
            .find_map(|&kit| get(kit).filter(|v| off(v)).map(|v| (kit, v)));
        if let Some((kit, kit_value)) = asked {
            out.push(Read {
                kit,
                kit_value: kit_value.to_string_lossy().into_owned(),
                own,
                own_value,
                what,
            });
        }
    }
    out
}

/// Sets the own switches the kit names ask for. Call first in `main`,
/// before any thread starts and before anything reads the switches.
pub fn apply() -> Vec<Read> {
    let reads = plan(|name| std::env::var_os(name));
    for read in &reads {
        // SAFETY: called at the start of `main`, before any other thread
        // exists, so nothing reads the environment while it changes.
        unsafe { std::env::set_var(read.own, &read.own_value) };
    }
    reads
}

/// Says in the log what [`apply`] set, once logging is up.
pub fn log(reads: &[Read]) {
    for r in reads {
        tracing::info!(
            "kit switch: {}={} read as {}={} ({})",
            r.kit,
            r.kit_value,
            r.own,
            r.own_value,
            r.what
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<OsString> {
        let map: HashMap<String, OsString> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), OsString::from(v)))
            .collect();
        move |name| map.get(name).cloned()
    }

    fn set(reads: &[Read]) -> Vec<(&str, &str)> {
        reads
            .iter()
            .map(|r| (r.own, r.own_value.as_str()))
            .collect()
    }

    #[test]
    fn nothing_changes_without_kit_names() {
        assert!(plan(env(&[])).is_empty());
        assert!(
            plan(env(&[
                ("LARP_SHADER_OPT", "0"),
                ("LARP_WAIT_PIPELINES", "1")
            ]))
            .is_empty()
        );
    }

    #[test]
    fn the_kits_off_values_ask_for_exact_math_and_waits() {
        let reads = plan(env(&[
            ("LARP_FAST_MATH", "0"),
            ("LARP_NV_FAST_FLOAT", "0"),
            ("LARP_ASYNC_PIPELINES", "0"),
            ("LARP_COMPILE_ASYNC", "0"),
        ]));
        assert_eq!(
            set(&reads),
            [
                ("LARP_SHADER_OPT", "0xffffbcff"),
                ("LARP_WAIT_PIPELINES", "1")
            ]
        );
        assert_eq!(
            (reads[0].kit, reads[1].kit),
            ("LARP_FAST_MATH", "LARP_ASYNC_PIPELINES")
        );
        for name in ["LARP_NV_FAST_FLOAT", "LARP_COMPILE_ASYNC"] {
            assert_eq!(plan(env(&[(name, " OFF ")])).len(), 1, "{name}");
            assert_eq!(plan(env(&[(name, "false")])).len(), 1, "{name}");
        }
    }

    #[test]
    fn on_or_unknown_values_change_nothing() {
        for value in ["1", "on", "true", "", "2", "fast"] {
            for name in [
                "LARP_FAST_MATH",
                "LARP_NV_FAST_FLOAT",
                "LARP_ASYNC_PIPELINES",
                "LARP_COMPILE_ASYNC",
            ] {
                assert!(plan(env(&[(name, value)])).is_empty(), "{name}={value}");
            }
        }
    }

    #[test]
    fn an_own_switch_already_set_wins() {
        let reads = plan(env(&[
            ("LARP_FAST_MATH", "0"),
            ("LARP_SHADER_OPT", "0x7fff"),
            ("LARP_ASYNC_PIPELINES", "0"),
            ("LARP_WAIT_PIPELINES", "0"),
        ]));
        assert!(reads.is_empty());
    }

    #[test]
    fn the_exact_mask_drops_only_the_fast_float_passes() {
        let mask = u32::from_str_radix(exact_float_mask().trim_start_matches("0x"), 16).unwrap();
        // The release mask on NVIDIA (`shader_opt=32767` in the vendor policy line).
        assert_eq!(0x7fff & mask, 0x7fff & !(256 | 512 | 16384));
        assert_eq!(0x7fff & mask, 15615);
    }

    #[test]
    fn applied_first_in_main() {
        let source = include_str!("main.rs");
        let body = &source[source.find("fn main() -> Result<()> {").unwrap()..];
        let at = |text: &str| body.find(text).unwrap_or_else(|| panic!("{text}"));
        let applied = at("kit_switches::apply()");
        for later in ["Cli::try_parse()", "logging::init()", "run::run("] {
            assert!(applied < at(later), "{later}");
        }
        assert!(at("\"LarpRTX build\"") < at("kit_switches::log("));
    }
}
