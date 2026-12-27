//! Opt-in performance reports: nothing is collected or sent before the
//! player's yes, and a build without a report address never asks.

pub(crate) mod foreground;
pub(crate) mod report;
pub(crate) mod send;
pub(crate) mod session;
pub(crate) mod store;
pub(crate) mod vram;

/// The report address, built in at build time. Without it there is no
/// question, no setting and no sending.
pub(crate) const REPORT_URL: Option<&str> = option_env!("LARPRTX_REPORT_URL");

pub(crate) fn available() -> bool {
    accepts(REPORT_URL)
}

/// Only an `https://` address counts as a report address.
fn accepts(url: Option<&str>) -> bool {
    url.is_some_and(|url| url.starts_with("https://") && url.len() > "https://".len())
}

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    pub available: bool,
    pub answer: store::Answer,
}

pub(crate) fn status(base: &std::path::Path) -> Status {
    Status {
        available: available(),
        answer: store::load(base).answer,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_https_address_counts() {
        assert!(!accepts(None));
        assert!(!accepts(Some("")));
        assert!(!accepts(Some("http://reports.example/v1/report")));
        assert!(accepts(Some("https://reports.example/v1/report")));
        assert_eq!(available(), accepts(REPORT_URL));
    }
}
