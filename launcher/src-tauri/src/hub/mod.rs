//! The hub: device-key accounts, run posts and chat, backed by the hub
//! Worker. Nothing here shares an ID, a table or a request with the
//! performance reports.

pub(crate) mod identity;

/// The hub address, built in at build time. Without it there is no Hub
/// tab, no setting and no posting.
pub(crate) const HUB_URL: Option<&str> = option_env!("LARPRTX_HUB_URL");

pub(crate) fn available() -> bool {
    accepts(HUB_URL)
}

/// Only an `https://` address counts as a hub address.
fn accepts(url: Option<&str>) -> bool {
    url.is_some_and(|url| url.starts_with("https://") && url.len() > "https://".len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_https_address_counts() {
        assert!(!accepts(None));
        assert!(!accepts(Some("")));
        assert!(!accepts(Some("https://")));
        assert!(!accepts(Some("http://hub.example")));
        assert!(accepts(Some("https://hub.example")));
        assert_eq!(available(), accepts(HUB_URL));
    }
}
