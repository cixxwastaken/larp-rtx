//! The player's answer, the random install ID and the daily count, kept in
//! `performance-reports.json` beside `playtime.json`.

use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};

pub(crate) const FILE: &str = "performance-reports.json";
const VERSION: u64 = 1;
/// Reports sent on one UTC date at most.
const DAILY_LIMIT: u32 = 5;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Answer {
    Unasked,
    Yes,
    No,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Store {
    version: u64,
    pub answer: Answer,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_on: Option<String>,
    #[serde(default)]
    pub sent_today: u32,
}

impl Default for Store {
    fn default() -> Self {
        Self {
            version: VERSION,
            answer: Answer::Unasked,
            install_id: None,
            sent_on: None,
            sent_today: 0,
        }
    }
}

impl Store {
    /// Whether one more report may go out on `today` (UTC `YYYY-MM-DD`).
    pub(crate) fn may_send(&self, today: &str) -> bool {
        self.sent_on.as_deref() != Some(today) || self.sent_today < DAILY_LIMIT
    }

    pub(crate) fn note_sent(&mut self, today: &str) {
        if self.sent_on.as_deref() == Some(today) {
            self.sent_today += 1;
        } else {
            self.sent_on = Some(today.to_owned());
            self.sent_today = 1;
        }
    }

    /// A yes counts only with a well-formed ID beside it.
    fn checked(mut self) -> Self {
        let id_ok = self
            .install_id
            .as_deref()
            .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
        if self.answer != Answer::Yes || !id_ok {
            self.install_id = None;
            if self.answer == Answer::Yes {
                self.answer = Answer::No;
            }
        }
        self
    }
}

/// A missing file has not been asked. Anything that cannot be read as a
/// store counts as no, so a damaged file never sends and never asks again.
pub(crate) fn load(base: &Path) -> Store {
    let path = base.join(FILE);
    match std::fs::read(&path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Store::default(),
        Err(_) => Store {
            answer: Answer::No,
            ..Store::default()
        },
        Ok(bytes) => match serde_json::from_slice::<Store>(&bytes) {
            Ok(store) if store.version == VERSION => store.checked(),
            _ => Store {
                answer: Answer::No,
                ..Store::default()
            },
        },
    }
}

pub(crate) fn save(base: &Path, store: &Store) -> Result<()> {
    crate::settings::atomic_write(&base.join(FILE), &serde_json::to_vec_pretty(store)?)
}

/// Records the player's answer. A yes makes a new random install ID; a no
/// deletes it. The daily count stays either way.
pub(crate) fn set_answer(base: &Path, yes: bool) -> Result<Store> {
    let mut store = load(base);
    if yes {
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes)
            .map_err(|error| anyhow::anyhow!("no random source: {error}"))?;
        store.answer = Answer::Yes;
        store.install_id = Some(bytes.iter().map(|b| format!("{b:02x}")).collect());
    } else {
        store.answer = Answer::No;
        store.install_id = None;
    }
    save(base, &store)?;
    Ok(store)
}

/// Today's UTC date as `YYYY-MM-DD`.
pub(crate) fn utc_today() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default();
    civil_date((secs / 86_400) as i64)
}

/// Days since 1970-01-01 to a proleptic Gregorian date (Hinnant's algorithm).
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
    fn missing_file_is_unasked() {
        let temp = tempfile::tempdir().unwrap();
        let store = load(temp.path());
        assert_eq!(store.answer, Answer::Unasked);
        assert_eq!(store.install_id, None);
    }

    #[test]
    fn damaged_file_is_no_and_never_asks_again() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join(FILE), "{not json").unwrap();
        let store = load(temp.path());
        assert_eq!(store.answer, Answer::No);
        assert_eq!(store.install_id, None);
    }

    #[test]
    fn yes_makes_a_fresh_random_id_and_no_deletes_it() {
        let temp = tempfile::tempdir().unwrap();
        let first = set_answer(temp.path(), true).unwrap().install_id.unwrap();
        assert_eq!(first.len(), 32);
        assert!(first.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(set_answer(temp.path(), false).unwrap().install_id, None);
        assert_eq!(load(temp.path()).install_id, None);
        let second = set_answer(temp.path(), true).unwrap().install_id.unwrap();
        assert_ne!(first, second);
        assert_eq!(
            load(temp.path()).install_id.as_deref(),
            Some(second.as_str())
        );
    }

    #[test]
    fn five_a_day_then_rolls_over() {
        let mut store = Store::default();
        for _ in 0..5 {
            assert!(store.may_send("2026-12-26"));
            store.note_sent("2026-12-26");
        }
        assert!(!store.may_send("2026-12-26"));
        assert!(store.may_send("2026-12-27"));
        store.note_sent("2026-12-27");
        assert_eq!(store.sent_today, 1);
    }

    #[test]
    fn civil_dates_match_known_days() {
        assert_eq!(civil_date(0), "1970-01-01");
        assert_eq!(civil_date(20_813), "2026-12-26");
        assert_eq!(civil_date(11_016), "2000-02-29");
    }

    #[test]
    fn utc_today_has_the_date_shape() {
        let today = utc_today();
        let shape = regex::Regex::new(r"^\d{4}-\d{2}-\d{2}$").unwrap();
        assert!(shape.is_match(&today), "{today}");
    }
}
