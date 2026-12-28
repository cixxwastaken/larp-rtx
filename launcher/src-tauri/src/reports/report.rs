//! The report one play session sends: hardware, settings and frame figures,
//! with no names, folder paths, saves or mod list.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

pub(crate) use super::session::Summary;
use crate::config::Config;
use crate::hardware::Hardware;

const SCHEMA: u32 = 1;
const MIB: f64 = 1_048_576.0;
const GIB: f64 = 1_073_741_824.0;

static PLAIN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-z0-9][a-z0-9._x-]{0,23}$").unwrap());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    schema: u32,
    install_id: String,
    launcher: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    build: Option<String>,
    hardware: HardwareFields,
    settings: Settings,
    session: Session,
}

/// This PC's hardware as the reports (and the hub) describe it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HardwareFields {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) gpu: Option<String>,
    pub(crate) gpu_vendor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) vram_mb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) driver: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) cpu: Option<String>,
    pub(crate) logical_cores: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) ram_gb: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) os: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Settings {
    #[serde(skip_serializing_if = "Option::is_none")]
    display: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    console: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resolution: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    upscaler: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    upscaler_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ray_reconstruction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    frame_rate: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    frame_generation: Option<String>,
    vsync: bool,
    async_compute: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    #[serde(flatten)]
    figures: Summary,
    #[serde(skip_serializing_if = "Option::is_none")]
    vram_peak_mb: Option<u64>,
    clean_exit: bool,
    mods: bool,
}

/// A setting value is kept only as a short lowercase word or number.
fn plain(value: &str) -> Option<String> {
    let value = value.trim().to_ascii_lowercase();
    PLAIN.is_match(&value).then_some(value)
}

/// Hardware text is cut to 96 printable characters.
fn model(text: &str) -> Option<String> {
    let text: String = text.chars().filter(|c| !c.is_control()).take(96).collect();
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

impl Settings {
    /// True when the captured setting asks for frame generation.
    pub(crate) fn frame_generation_on(&self) -> bool {
        self.frame_generation.as_deref().is_some_and(|v| v != "off")
    }

    /// The settings a session starts with, from the launch options and the
    /// effective `settings.ini` values.
    pub(crate) fn capture(
        config: &Config,
        values: &crate::settings::Values,
        hw: &Hardware,
    ) -> Settings {
        let value = |key: &str| values.get(key).and_then(|v| plain(v));
        Settings {
            display: hw
                .display_width
                .zip(hw.display_height)
                .map(|(w, h)| format!("{w}x{h}")),
            console: plain(&config.launch.console),
            resolution: value("resolution"),
            upscaler: value("upscaler"),
            upscaler_mode: value("upscaler_mode"),
            rt: plain(&config.launch.rt),
            ray_reconstruction: value("ray_reconstruction"),
            frame_rate: value("frame_rate"),
            frame_generation: value("frame_generation"),
            vsync: config.launch.vsync,
            async_compute: config.launch.async_compute,
        }
    }
}

pub(crate) fn windows_name(build: u32) -> String {
    let release = if build >= 22_000 { 11 } else { 10 };
    format!("Windows {release} {build}")
}

fn os_name() -> Option<String> {
    #[cfg(windows)]
    return crate::hardware::os_build().map(windows_name);
    #[cfg(not(windows))]
    return Some("Linux".into());
}

fn vendor(id: Option<u32>) -> &'static str {
    match id {
        Some(0x10de) => "nvidia",
        Some(0x1002) => "amd",
        Some(0x8086) => "intel",
        _ => "other",
    }
}

/// The hardware block: texts cut by `model`, sizes rounded, and the CPU
/// and Windows build read from this PC.
pub(crate) fn hardware_fields(hw: &Hardware) -> HardwareFields {
    let ram: u64 = hw.memory_modules.iter().map(|m| m.capacity_bytes).sum();
    HardwareFields {
        gpu: hw.gpu.as_deref().and_then(model),
        gpu_vendor: vendor(hw.vendor_id).to_owned(),
        vram_mb: hw.vram_bytes.map(|b| (b as f64 / MIB).round() as u64),
        driver: hw.driver.as_deref().and_then(model),
        cpu: crate::hardware::cpu_name().as_deref().and_then(model),
        logical_cores: hw.logical_cores,
        ram_gb: (ram > 0).then(|| (ram as f64 / GIB).round() as u64),
        os: os_name(),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build(
    install_id: &str,
    build: Option<String>,
    hw: &Hardware,
    settings: Settings,
    summary: Summary,
    vram_peak_bytes: Option<u64>,
    clean_exit: bool,
    mods: bool,
) -> Report {
    Report {
        schema: SCHEMA,
        install_id: install_id.to_owned(),
        launcher: env!("CARGO_PKG_VERSION"),
        build: build.and_then(|b| model(&b)),
        hardware: hardware_fields(hw),
        settings,
        session: Session {
            figures: summary,
            vram_peak_mb: vram_peak_bytes.map(|b| (b as f64 / MIB).round() as u64),
            clean_exit,
            mods,
        },
    }
}

/// Whether any mod was on at launch: native mods not turned off and at
/// least one enabled. Which mods is never kept.
pub(crate) fn mods_on(config: &Config) -> bool {
    !config.launch.disable_native_mods && crate::mods::list(config).mods.iter().any(|m| m.enabled)
}

/// The example the question shows: this PC's hardware and settings with
/// sample session figures.
pub(crate) fn example(
    install_id: &str,
    config: &Config,
    values: &crate::settings::Values,
    hw: &Hardware,
) -> Report {
    let sample = Summary {
        minutes: 42.5,
        fps_avg: 58.1,
        low1pct_est: 41.3,
        frame_ms_median: 16.6,
        frame_ms_p95: 21.0,
        frame_ms_p99: 24.2,
        frame_ms_longest: 88.0,
        frame_generation_ran: "off",
        frame_generation_multiplier: None,
        background_minutes: None,
    };
    let build_id = crate::updater::installed_build_id(&config.paths.larp_exe);
    build(
        install_id,
        build_id,
        hw,
        Settings::capture(config, values, hw),
        sample,
        None,
        true,
        mods_on(config),
    )
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::config::Config;

    fn hardware() -> crate::hardware::Hardware {
        serde_json::from_value(serde_json::json!({
            "gpu": "NVIDIA GeForce RTX 5070", "arch": "blackwell", "vendorId": 0x10de,
            "vramBytes": 12_820_939_776u64, "displayWidth": 2560, "displayHeight": 1440,
            "logicalCores": 32, "os": "Windows", "driver": "617.70",
        }))
        .unwrap()
    }

    fn summary() -> Summary {
        Summary {
            minutes: 42.5,
            fps_avg: 58.1,
            low1pct_est: 41.3,
            frame_ms_median: 16.6,
            frame_ms_p95: 21.0,
            frame_ms_p99: 24.2,
            frame_ms_longest: 88.0,
            frame_generation_ran: "off",
            frame_generation_multiplier: None,
            background_minutes: None,
        }
    }

    fn values(pairs: &[(&str, &str)]) -> crate::settings::Values {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    #[test]
    fn frame_generation_is_on_unless_off_or_unset() {
        let on = |v: Option<&str>| {
            Settings {
                frame_generation: v.map(str::to_owned),
                ..Settings::default()
            }
            .frame_generation_on()
        };
        assert!(on(Some("2x")));
        assert!(!on(Some("off")));
        assert!(!on(None));
    }

    #[test]
    fn report_has_the_spec_shape() {
        let hw = hardware();
        let settings = Settings::capture(&Config::default(), &values(&[("upscaler", "dlss")]), &hw);
        let report = build(
            &"a".repeat(32),
            Some("b123".into()),
            &hw,
            settings,
            summary(),
            Some(8_325_693_440),
            true,
            false,
        );
        let json = serde_json::to_value(&report).unwrap();
        let keys: Vec<&str> = json
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        let mut keys = keys;
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "build",
                "hardware",
                "installId",
                "launcher",
                "schema",
                "session",
                "settings"
            ]
        );
        assert_eq!(json["schema"], 1);
        assert_eq!(json["session"]["fpsAvg"], 58.1);
        assert_eq!(json["session"]["cleanExit"], true);
        assert_eq!(json["session"]["vramPeakMb"], 7940);
        assert_eq!(json["hardware"]["gpuVendor"], "nvidia");
        assert_eq!(json["hardware"]["vramMb"], 12227);
        assert_eq!(json["settings"]["display"], "2560x1440");
        assert_eq!(json["settings"]["upscaler"], "dlss");
    }

    fn key_paths(value: &serde_json::Value, path: &str, out: &mut Vec<String>) {
        if let Some(object) = value.as_object() {
            for (key, inner) in object {
                let here = format!("{path}{key}");
                key_paths(inner, &format!("{here}."), out);
                out.push(here);
            }
        }
    }

    #[test]
    fn a_full_report_has_exactly_the_workers_fixture_keys() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../telemetry/tests/fixtures/report-full.json"
        ))
        .unwrap();
        let hw = hardware();
        let settings = Settings::capture(&Config::default(), &values(&[("upscaler", "dlss")]), &hw);
        let figures = Summary {
            frame_generation_ran: "dlss",
            frame_generation_multiplier: Some(2),
            background_minutes: Some(1.5),
            ..summary()
        };
        let report = build(
            &"a".repeat(32),
            Some("b123".into()),
            &hw,
            settings,
            figures,
            Some(8_325_693_440),
            true,
            false,
        );
        let json = serde_json::to_value(&report).unwrap();
        let (mut ours, mut theirs) = (Vec::new(), Vec::new());
        key_paths(&json, "", &mut ours);
        key_paths(&fixture, "", &mut theirs);
        for key in &ours {
            assert!(theirs.contains(key), "{key} is not in the Worker's fixture");
        }
        let session = |paths: &[String]| {
            let mut s: Vec<String> = paths
                .iter()
                .filter(|p| p.starts_with("session."))
                .cloned()
                .collect();
            s.sort();
            s
        };
        assert_eq!(session(&ours), session(&theirs));
        assert_eq!(json["session"]["frameGenerationRan"], "dlss");
        assert_eq!(json["session"]["frameGenerationMultiplier"], 2);
        assert_eq!(json["session"]["backgroundMinutes"], 1.5);
    }

    #[test]
    fn report_never_carries_paths_names_or_mods() {
        let mut config = Config::default();
        let secret = PathBuf::from(r"C:\Users\secret-user\Games\secret-mod.asi");
        config.paths.game_dir = secret.clone();
        config.paths.larp_exe = secret.clone();
        config.paths.data_dir = secret.clone();
        config.paths.cache_dir = secret.clone();
        config.paths.mods_dir = secret;
        let hw = hardware();
        let settings =
            Settings::capture(&config, &values(&[("resolution", r"C:\secret-user")]), &hw);
        let report = build(
            &"a".repeat(32),
            None,
            &hw,
            settings,
            summary(),
            None,
            true,
            true,
        );
        let text = serde_json::to_string(&report).unwrap();
        for leak in ["secret-user", "secret-mod", "\\\\"] {
            assert!(!text.contains(leak), "{leak} in {text}");
        }
        assert!(
            serde_json::to_value(&report).unwrap()["settings"]
                .get("resolution")
                .is_none()
        );
    }

    #[test]
    fn settings_keep_only_short_plain_values() {
        let hw = hardware();
        let settings = Settings::capture(
            &Config::default(),
            &values(&[
                ("upscaler", "DLSS"),
                ("upscaler_mode", "quality mode with spaces"),
                ("frame_rate", "60"),
            ]),
            &hw,
        );
        let json = serde_json::to_value(&settings).unwrap();
        assert_eq!(json["upscaler"], "dlss");
        assert!(json.get("upscalerMode").is_none());
        assert_eq!(json["frameRate"], "60");
    }

    #[cfg(windows)]
    #[test]
    fn this_pc_reports_its_processor_and_windows_build() {
        assert!(crate::hardware::cpu_name().is_some_and(|name| !name.is_empty()));
        assert!(
            os_name().is_some_and(|name| name.starts_with("Windows 1")),
            "{:?}",
            os_name()
        );
    }

    /// The hardware block as the report serializes it, without the two
    /// fields that come from the machine running the test.
    fn hardware_json(report: &Report) -> String {
        let text = serde_json::to_string(&report.hardware).unwrap();
        let cpu = Regex::new(r#""cpu":"[^"]*","#).unwrap();
        let os = Regex::new(r#","os":"[^"]*""#).unwrap();
        os.replace(&cpu.replace(&text, ""), "").into_owned()
    }

    #[test]
    fn hardware_fields_keep_the_report_json_unchanged() {
        let hw = hardware();
        let report = build(
            &"a".repeat(32),
            None,
            &hw,
            Settings::default(),
            summary(),
            None,
            true,
            false,
        );
        assert_eq!(
            hardware_json(&report),
            r#"{"gpu":"NVIDIA GeForce RTX 5070","gpuVendor":"nvidia","vramMb":12227,"driver":"617.70","logicalCores":32}"#
        );
    }

    #[test]
    fn os_names_follow_the_build_number() {
        assert_eq!(windows_name(26100), "Windows 11 26100");
        assert_eq!(windows_name(19045), "Windows 10 19045");
    }
}
