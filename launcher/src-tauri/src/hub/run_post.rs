//! What the hub is sent: a run post built from one saved benchmark run, and
//! this PC's hardware cleaned to the character sets the Worker accepts.

use anyhow::{Result, anyhow, ensure};
use serde_json::{Map, Value, json};

use crate::benchmark::Entry;
use crate::reports::report::HardwareFields;

/// The settings the Worker accepts in a post (`SNAPSHOT_KEYS` in `hub/runs.js`).
/// The launcher's snapshot also holds profile, vsync and the DLSS presets;
/// those never leave this PC (vsync only feeds `capped`).
const SETTING_KEYS: [&str; 11] = [
    "resolution",
    "upscaler",
    "upscaler_mode",
    "texture_detail",
    "frame_generation",
    "frame_rate",
    "frame_pacing",
    "reflex",
    "frame_generator",
    "ray_reconstruction",
    "hdr",
];

/// The run post for the hub, exactly the body the Worker's run check takes.
pub(crate) fn build(entry: &Entry) -> Result<Value> {
    ensure!(entry.postable, "This run can't be posted: it was not a finished, warmed run with its hardware saved");
    let meta = &entry.meta;
    let missing = |what: &str| anyhow!("This run didn't save its {what}, so it can't be posted");
    let summary = entry.summary.as_ref().ok_or_else(|| missing("summary"))?;
    let hardware = meta.hardware.clone().ok_or_else(|| missing("hardware"))?;
    let track_hash = entry.track_hash.as_deref().ok_or_else(|| missing("route hash"))?;
    let profile = meta.profile.as_deref().ok_or_else(|| missing("profile"))?;
    let resolution = meta.render_resolution.as_deref().ok_or_else(|| missing("render resolution"))?;
    let uncapped = meta.uncapped.ok_or_else(|| missing("frame cap"))?;
    let vsync = meta.vsync.ok_or_else(|| missing("vsync"))?;

    let mut settings = Map::new();
    for key in SETTING_KEYS {
        let value = meta.settings.get(key).ok_or_else(|| missing(&format!("{key} setting")))?;
        settings.insert(key.to_owned(), Value::String(value.clone()));
    }
    let setting = |key: &str| settings[key].clone();

    let mut body = json!({
        "schema": 1,
        "runId": entry.id,
        "track": meta.track,
        "virage": meta.virage,
        "trackHash": track_hash,
        "profile": profile,
        "resolution": resolution,
        "upscaler": setting("upscaler"),
        "upscalerMode": setting("upscaler_mode"),
        "textureDetail": setting("texture_detail"),
        "rayReconstruction": setting("ray_reconstruction"),
        "capped": !uncapped || vsync,
        "launcher": meta.vodka,
        "settings": settings,
        "summary": {
            "fpsMean": summary.fps_mean,
            "frametimeP95Ms": summary.frametime_p95_ms,
            "frametimeP99Ms": summary.frametime_p99_ms,
        },
        "hardware": clean_hardware(hardware),
    });
    if let Some(build) = &meta.build {
        body["build"] = Value::String(build.clone());
    }
    Ok(body)
}

const NAME_CHARS: &str = " .,+()/@_-";
const DRIVER_CHARS: &str = " .()_-";

/// Keeps only the characters the Worker accepts, so `(TM)` stays and a
/// trademark sign goes; spaces are collapsed and the text cut to `max`.
fn clean_text(text: &str, extra: &str, max: usize) -> Option<String> {
    let kept: String = text
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || extra.contains(*c))
        .collect();
    let mut cleaned = kept.split(' ').filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    cleaned.truncate(max);
    let cleaned = cleaned.trim_end().to_owned();
    (!cleaned.is_empty()).then_some(cleaned)
}

/// A GPU name must name its vendor (the Worker's `VENDOR_WORDS`); "other" has no list.
fn names_vendor(gpu: &str, vendor: &str) -> bool {
    let words: &[&str] = match vendor {
        "nvidia" => &["nvidia", "geforce", "rtx", "gtx", "quadro", "titan"],
        "amd" => &["amd", "radeon"],
        "intel" => &["intel", "arc", "uhd", "iris"],
        _ => return true,
    };
    let gpu = gpu.to_ascii_lowercase();
    words.iter().any(|word| gpu.contains(word))
}

/// Windows 10/11 with a 4 to 6 digit build, or Linux.
fn os_accepted(os: &str) -> bool {
    let build = os.strip_prefix("Windows 10 ").or_else(|| os.strip_prefix("Windows 11 "));
    os == "Linux" || build.is_some_and(|b| (4..=6).contains(&b.len()) && b.bytes().all(|d| d.is_ascii_digit()))
}

/// The hub's own copy of the hardware block. The reports JSON is untouched;
/// the Worker refuses text outside its character sets, so the copy is
/// cleaned here instead, and anything that can't be made to fit is left out.
pub(crate) fn clean_hardware(mut hardware: HardwareFields) -> HardwareFields {
    hardware.gpu = hardware
        .gpu
        .as_deref()
        .and_then(|gpu| clean_text(gpu, NAME_CHARS, 64))
        .filter(|gpu| names_vendor(gpu, &hardware.gpu_vendor));
    hardware.cpu = hardware.cpu.as_deref().and_then(|cpu| clean_text(cpu, NAME_CHARS, 64));
    hardware.driver = hardware.driver.as_deref().and_then(|driver| clean_text(driver, DRIVER_CHARS, 32));
    hardware.os = hardware.os.filter(|os| os_accepted(os));
    hardware.vram_mb = hardware.vram_mb.filter(|mb| *mb <= 262_144);
    hardware.ram_gb = hardware.ram_gb.filter(|gb| (1..=4096).contains(gb));
    hardware.logical_cores = hardware.logical_cores.clamp(1, 1024);
    hardware
}

/// The profile's "Show my hardware": GPU, VRAM, CPU, RAM and Windows build
/// (with the vendor the Worker checks the GPU name against). Driver and core
/// count only ever go with a posted run.
pub(crate) fn profile_hardware(hardware: HardwareFields) -> Value {
    let clean = clean_hardware(hardware);
    let mut value = json!({ "gpuVendor": clean.gpu_vendor });
    let fields: [(&str, Option<Value>); 5] = [
        ("gpu", clean.gpu.map(Value::from)),
        ("vramMb", clean.vram_mb.map(Value::from)),
        ("cpu", clean.cpu.map(Value::from)),
        ("ramGb", clean.ram_gb.map(Value::from)),
        ("os", clean.os.map(Value::from)),
    ];
    for (name, field) in fields {
        if let Some(field) = field {
            value[name] = field;
        }
    }
    value
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::json;

    const FIXTURE: &str = include_str!("../../../../hub/tests/fixtures/run-post.json");

    fn fixture() -> Value {
        serde_json::from_str(FIXTURE).unwrap()
    }

    /// A run folder as the benchmark writes it, built from the Worker's fixture.
    pub(in crate::hub) fn saved(base: &std::path::Path, patch: impl FnOnce(&mut Value)) -> Entry {
        let post = fixture();
        let id = post["runId"].as_str().unwrap();
        let mut settings = post["settings"].clone();
        settings["profile"] = json!("series-x");
        settings["vsync"] = json!("off");
        settings["dlss_preset"] = json!("default");
        settings["rr_preset"] = json!("default");
        let mut meta = json!({
            "batch": "b", "variant": 0, "repeat": 1, "warmup": false, "warmed": true,
            "started": 1, "duration": 60, "track": post["track"], "status": "complete",
            "message": null, "settings": settings, "vodka": "0.5.1", "virage": post["virage"],
            "adapter": null, "profile": post["profile"], "renderResolution": post["resolution"],
            "uncapped": true, "vsync": false, "build": post["build"], "hardware": post["hardware"],
        });
        patch(&mut meta);
        let dir = base.join("benchmarks").join(id);
        std::fs::create_dir_all(dir.join("pass")).unwrap();
        std::fs::write(dir.join("vodka.json"), meta.to_string()).unwrap();
        let report = json!({
            "track": { "sha256": post["trackHash"] },
            "summary": {
                "fps_mean": post["summary"]["fpsMean"],
                "frametime_p95_ms": post["summary"]["frametimeP95Ms"],
                "frametime_p99_ms": post["summary"]["frametimeP99Ms"],
            },
            "passes": [],
        });
        std::fs::write(dir.join("pass").join("run.json"), report.to_string()).unwrap();
        crate::benchmark::load_entry(base, id).unwrap()
    }

    #[test]
    fn run_post_matches_the_worker_fixture() {
        let temp = tempfile::tempdir().unwrap();
        let entry = saved(temp.path(), |_| {});
        assert!(entry.postable);
        let body = build(&entry).unwrap();
        // The launcher version is the one that ran the run, not this build's.
        assert_ne!(crate::updater::CURRENT_VERSION, "0.5.1");
        assert_eq!(body, fixture());
        // The launcher's own extra settings never go to the server.
        let settings = body["settings"].as_object().unwrap();
        for key in ["profile", "vsync", "dlss_preset", "rr_preset"] {
            assert!(!settings.contains_key(key), "{key}");
        }
        assert_eq!(settings.len(), 11);
    }

    #[test]
    fn capped_is_not_uncapped_or_vsync() {
        let temp = tempfile::tempdir().unwrap();
        let cases = [(true, false, false), (true, true, true), (false, false, true), (false, true, true)];
        for (uncapped, vsync, capped) in cases {
            let entry = saved(temp.path(), |meta| {
                meta["uncapped"] = json!(uncapped);
                meta["vsync"] = json!(vsync);
            });
            assert_eq!(build(&entry).unwrap()["capped"], json!(capped), "{uncapped} {vsync}");
        }
    }

    #[test]
    fn unpostable_run_is_refused_locally() {
        let temp = tempfile::tempdir().unwrap();
        let entry = saved(temp.path(), |meta| meta["warmed"] = json!(false));
        assert!(!entry.postable);
        assert!(build(&entry).is_err());
        let entry = saved(temp.path(), |meta| meta["hardware"] = Value::Null);
        assert!(build(&entry).is_err());
    }

    #[test]
    fn a_run_missing_one_of_the_eleven_settings_is_not_sent() {
        let temp = tempfile::tempdir().unwrap();
        let entry = saved(temp.path(), |meta| {
            meta["settings"].as_object_mut().unwrap().remove("reflex");
        });
        let error = build(&entry).unwrap_err().to_string();
        assert!(error.contains("reflex"), "{error}");
    }

    fn hardware(gpu: &str, cpu: &str, driver: &str, vendor: &str) -> HardwareFields {
        serde_json::from_value(json!({
            "gpu": gpu, "gpuVendor": vendor, "driver": driver, "cpu": cpu,
            "logicalCores": 8, "os": "Windows 11 26100",
        }))
        .unwrap()
    }

    #[test]
    fn names_are_cleaned_to_what_the_server_accepts() {
        let clean = clean_hardware(hardware(
            "NVIDIA GeForce RTX\u{2122} 5070 \u{00ae}",
            "AMD Ryzen\u{2122} 9 7950X 16-Core Processor",
            "576.80\u{00a9}",
            "nvidia",
        ));
        assert_eq!(clean.gpu.as_deref(), Some("NVIDIA GeForce RTX 5070"));
        assert_eq!(clean.cpu.as_deref(), Some("AMD Ryzen 9 7950X 16-Core Processor"));
        assert_eq!(clean.driver.as_deref(), Some("576.80"));

        let clean = clean_hardware(hardware("Intel(R) Arc(TM)   A770", "Intel(R) Core(TM) i7-13700K", "31.0.101.5186", "intel"));
        assert_eq!(clean.gpu.as_deref(), Some("Intel(R) Arc(TM) A770"));
        assert_eq!(clean.cpu.as_deref(), Some("Intel(R) Core(TM) i7-13700K"));

        // Cut to the limits, no stray space left at the cut.
        let long = format!("NVIDIA {} x", "a".repeat(80));
        let clean = clean_hardware(hardware(&long, &long, &"1".repeat(40), "nvidia"));
        assert_eq!(clean.gpu.as_ref().unwrap().len(), 64);
        assert_eq!(clean.cpu.as_ref().unwrap().len(), 64);
        assert_eq!(clean.driver.as_ref().unwrap().len(), 32);
    }

    #[test]
    fn cleaned_hardware_passes_the_servers_character_sets() {
        let ok = |text: &str, extra: &str, max: usize| {
            !text.is_empty()
                && text.len() <= max
                && text.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
        };
        for name in ["\u{2122}\u{00ae}weird \u{2014} name\t\n", "NVIDIA   GeForce\u{200b}RTX", "Radeon RX 7900 XTX"] {
            let clean = clean_hardware(hardware(name, name, name, "other"));
            assert!(ok(clean.cpu.as_deref().unwrap(), " .,+()/@_-", 64), "{clean:?}");
            assert!(ok(clean.driver.as_deref().unwrap(), " .()_-", 32), "{clean:?}");
        }
    }

    #[test]
    fn a_gpu_without_its_vendor_word_is_left_out() {
        let clean = clean_hardware(hardware("Mystery Card", "x", "1", "nvidia"));
        assert_eq!(clean.gpu, None);
        let clean = clean_hardware(hardware("Mystery Card", "x", "1", "other"));
        assert_eq!(clean.gpu.as_deref(), Some("Mystery Card"));
    }
}
