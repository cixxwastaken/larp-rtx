//! `hub-local.json`: what the player chose to share, when playtime was last
//! sent, and who the hub last said this PC is (shown without a network call).
//! Never holds a key or a token.

use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};

use super::client::Account;

pub(crate) const FILE: &str = "hub-local.json";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Local {
    pub(crate) share_hardware: bool,
    pub(crate) share_playtime: bool,
    pub(crate) share_runs: bool,
    /// UTC day, `YYYY-MM-DD`, of the last profile send that carried playtime.
    pub(crate) playtime_sent_on: Option<String>,
    /// A sharing change the hub has not been told yet.
    pub(crate) pending: bool,
    pub(crate) account: Option<Account>,
    /// A join request went out and its answer was never seen: the hub may
    /// already know this key, so the next Join sends it again.
    pub(crate) join_unconfirmed: bool,
}

/// A missing or damaged file is the default: nothing shared.
pub(crate) fn load(base: &Path) -> Local {
    std::fs::read(base.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub(crate) fn save(base: &Path, local: &Local) -> Result<()> {
    crate::settings::atomic_write(&base.join(FILE), &serde_json::to_vec_pretty(local)?)
}

pub(crate) fn reset(base: &Path) -> Result<()> {
    match std::fs::remove_file(base.join(FILE)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// Today's UTC date as `YYYY-MM-DD`.
pub(crate) fn utc_today() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    civil_date((secs / 86_400) as i64)
}

/// Days since 1970-01-01 as a Gregorian date (Hinnant's algorithm).
fn civil_date(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_dates_match_known_days() {
        assert_eq!(civil_date(0), "1970-01-01");
        assert_eq!(civil_date(20_815), "2026-12-28");
        assert_eq!(civil_date(11_016), "2000-02-29");
    }

    #[test]
    fn a_damaged_file_means_nothing_shared() {
        let temp = tempfile::tempdir().unwrap();
        assert_eq!(load(temp.path()), Local::default());
        std::fs::write(temp.path().join(FILE), "{nope").unwrap();
        assert_eq!(load(temp.path()), Local::default());
        let local = Local { share_runs: true, playtime_sent_on: Some("2026-12-28".into()), ..Local::default() };
        save(temp.path(), &local).unwrap();
        assert_eq!(load(temp.path()), local);
        reset(temp.path()).unwrap();
        assert_eq!(load(temp.path()), Local::default());
    }
}
