//! Live messages: news, tips and known issues the LarpRTX team posts in one
//! file on GitHub, read without a launcher update. One plain GET with no
//! cookies and nothing about the player; the file is checked here for size,
//! JSON and version, and each message in the page (`src/live/rules.ts`).

use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{State, async_runtime};

use crate::{Launcher, Reply, reply};

pub(crate) const FEED_URL: &str =
    "https://raw.githubusercontent.com/cixxwastaken/larp-rtx/live/live.json";
/// A larger file is refused whole.
pub(crate) const MAX_BYTES: usize = 65_536;
/// Says what asks, and nothing about which launcher or player.
pub(crate) const USER_AGENT: &str = "LarpRTX-Launcher";
const TIMEOUT: Duration = Duration::from_secs(10);
const FILE: &str = "live-messages.json";
/// Entries kept in each of the dismissed, read and first-seen lists.
const KEEP: usize = 500;

/// The sites a message may link to, exactly.
const APPROVED_PREFIXES: &[&str] = &[
    "https://github.com/cixxwastaken/",
    "https://fluxer.gg/",
    "https://discord.gg/",
    "https://discord.com/invite/",
    "https://www.nvidia.com/",
];

/// Store reads and writes one at a time: a refresh and a dismissal may race.
static STORE: Mutex<()> = Mutex::new(());

/// True for an `https` address on an approved site, with no user name,
/// password or port.
pub(crate) fn approved_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url) else {
        return false;
    };
    parsed.scheme() == "https"
        && url_chars(parsed.as_str())
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.port().is_none()
        && APPROVED_PREFIXES
            .iter()
            .any(|prefix| parsed.as_str().starts_with(prefix))
}

/// Characters an opened address may hold: no commas or brackets, which
/// Explorer's command line reads as separators (same list as `rules.ts`).
fn url_chars(url: &str) -> bool {
    !url.is_empty()
        && url
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~:/?#@!$&'()*+;=%".contains(&b))
}

/// The approved address as it is opened (normalized), or `None`.
fn approved_target(url: &str) -> Option<String> {
    approved_url(url).then(|| reqwest::Url::parse(url).ok().map(String::from))?
}

/// Message IDs: what `rules.ts` accepts.
fn good_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-_.".contains(&b))
}

/// The file's text as JSON, or why it is refused.
fn accept_feed(bytes: &[u8]) -> Result<Value> {
    if bytes.len() > MAX_BYTES {
        bail!("the file is over {MAX_BYTES} bytes");
    }
    let feed: Value = serde_json::from_slice(bytes).context("the file is not JSON")?;
    if feed.get("version") != Some(&Value::from(1)) {
        bail!("the file is not version 1");
    }
    if !feed.get("messages").is_some_and(Value::is_array) {
        bail!("the file has no message list");
    }
    Ok(feed)
}

#[derive(Debug, PartialEq)]
enum Fetched {
    New { body: Vec<u8>, etag: Option<String> },
    Unchanged,
}

fn fetch_with(url: &str, etag: Option<&str>) -> Result<Fetched> {
    use reqwest::header::{CONTENT_LENGTH, ETAG, IF_NONE_MATCH};
    use reqwest::redirect::Policy;
    let client = reqwest::blocking::Client::builder()
        .timeout(TIMEOUT)
        .user_agent(USER_AGENT)
        .https_only(!cfg!(test))
        .referer(false)
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() < 5
                && attempt.url().host_str() == Some("raw.githubusercontent.com")
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .context("no HTTP client")?;
    let mut request = client.get(url);
    if let Some(etag) = etag {
        request = request.header(IF_NONE_MATCH, etag);
    }
    let reply = request.send().context("the request failed")?;
    let status = reply.status();
    if status == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(Fetched::Unchanged);
    }
    if !status.is_success() {
        bail!("HTTP {}", status.as_u16());
    }
    let declared = reply
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok());
    if declared.is_some_and(|n| n > MAX_BYTES as u64) {
        bail!("the file is over {MAX_BYTES} bytes");
    }
    let etag = reply
        .headers()
        .get(ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let mut body = Vec::new();
    reply
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut body)
        .context("the file could not be read")?;
    Ok(Fetched::New { body, etag })
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct LiveStore {
    enabled: bool,
    etag: Option<String>,
    feed: Option<Value>,
    dismissed: Vec<String>,
    read: Vec<String>,
    first_seen: BTreeMap<String, String>,
}

impl Default for LiveStore {
    fn default() -> Self {
        Self {
            enabled: true,
            etag: None,
            feed: None,
            dismissed: Vec::new(),
            read: Vec::new(),
            first_seen: BTreeMap::new(),
        }
    }
}

fn load(base: &Path) -> LiveStore {
    std::fs::read(base.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save(base: &Path, store: &LiveStore) -> Result<()> {
    crate::settings::atomic_write(&base.join(FILE), &serde_json::to_vec_pretty(store)?)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LiveView {
    enabled: bool,
    feed: Option<Value>,
    dismissed: Vec<String>,
    read: Vec<String>,
    first_seen: BTreeMap<String, String>,
    /// The last check failed (the saved copy, if any, is shown).
    failed: bool,
    /// The `link` targets that are names of the launcher's own links.
    link_names: Vec<&'static str>,
}

fn view(store: LiveStore, failed: bool) -> LiveView {
    LiveView {
        enabled: store.enabled,
        feed: store.feed,
        dismissed: store.dismissed,
        read: store.read,
        first_seen: store.first_seen,
        failed,
        link_names: crate::COMMUNITY_LINKS
            .iter()
            .map(|(name, _)| *name)
            .collect(),
    }
}

/// Keeps the newest `KEEP` entries.
fn trim(list: &mut Vec<String>) {
    if list.len() > KEEP {
        list.drain(..list.len() - KEEP);
    }
}

fn refresh_with(base: &Path, url: &str) -> LiveView {
    let etag = {
        let _lock = STORE.lock().unwrap_or_else(|e| e.into_inner());
        let store = load(base);
        if !store.enabled {
            return view(store, false);
        }
        // Without a saved copy an "unchanged" answer would leave nothing to show.
        store.feed.as_ref().and(store.etag.clone())
    };
    // The check runs unlocked: dismissals and the switch stay quick meanwhile.
    let fetched = fetch_with(url, etag.as_deref());
    let _lock = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load(base);
    if !store.enabled {
        return view(store, false);
    }
    let failed = match fetched {
        Ok(Fetched::Unchanged) => store.feed.is_none(),
        Ok(Fetched::New { body, etag }) => match accept_feed(&body) {
            Ok(feed) => {
                take_feed(&mut store, feed, etag);
                let _ = save(base, &store);
                false
            }
            Err(_) => true,
        },
        Err(_) => true,
    };
    view(store, failed)
}

fn take_feed(store: &mut LiveStore, feed: Value, etag: Option<String>) {
    let ids: Vec<String> = feed["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m.get("id")?.as_str())
        .filter(|id| good_id(id))
        .map(str::to_owned)
        .collect();
    let today = crate::reports::store::utc_today();
    store.first_seen.retain(|id, _| ids.contains(id));
    for id in &ids {
        store
            .first_seen
            .entry(id.clone())
            .or_insert_with(|| today.clone());
    }
    store.dismissed.retain(|id| ids.contains(id));
    store.read.retain(|id| ids.contains(id));
    store.feed = Some(feed);
    store.etag = etag;
}

fn mark(base: &Path, ids: Vec<String>, read: bool) -> Result<()> {
    let _lock = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load(base);
    let list = if read {
        &mut store.read
    } else {
        &mut store.dismissed
    };
    for id in ids {
        if good_id(&id) && !list.contains(&id) {
            list.push(id);
        }
    }
    trim(list);
    save(base, &store)
}

#[tauri::command]
pub(crate) fn live_status(state: State<'_, Launcher>) -> LiveView {
    let _lock = STORE.lock().unwrap_or_else(|e| e.into_inner());
    view(load(&state.base), false)
}

#[tauri::command]
pub(crate) async fn live_refresh(state: State<'_, Launcher>) -> Reply<LiveView> {
    let base = state.base.clone();
    async_runtime::spawn_blocking(move || refresh_with(&base, FEED_URL))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn live_set_enabled(state: State<'_, Launcher>, enabled: bool) -> Reply<LiveView> {
    reply(set_enabled(&state.base, enabled)).map(|store| view(store, false))
}

fn set_enabled(base: &Path, enabled: bool) -> Result<LiveStore> {
    let _lock = STORE.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load(base);
    store.enabled = enabled;
    save(base, &store)?;
    Ok(store)
}

#[tauri::command]
pub(crate) fn live_mark(state: State<'_, Launcher>, ids: Vec<String>, read: bool) -> Reply<()> {
    reply(mark(&state.base, ids, read))
}

#[tauri::command]
pub(crate) fn open_message_link(url: String) -> Reply<()> {
    reply((|| {
        let Some(target) = approved_target(&url) else {
            bail!("This link is not on an approved site");
        };
        crate::platform::open(target.as_ref())
    })())
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    use super::*;

    /// A one-request server answering `status` with `headers` and `body`;
    /// the receiver gets the request's head.
    fn server(status: u16, headers: &str, body: &str) -> (String, mpsc::Receiver<String>) {
        slow_server(Duration::ZERO, status, headers, body)
    }

    /// Like `server`, answering only after `delay`.
    fn slow_server(
        delay: Duration,
        status: u16,
        headers: &str,
        body: &str,
    ) -> (String, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/live.json", listener.local_addr().unwrap());
        let (send, receive) = mpsc::channel();
        let (headers, body) = (headers.to_owned(), body.to_owned());
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim_end().is_empty() {
                    break;
                }
                head.push_str(&line);
            }
            std::thread::sleep(delay);
            let mut stream = stream;
            write!(
                stream,
                "HTTP/1.1 {status} X\r\n{headers}content-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            let _ = send.send(head);
        });
        (url, receive)
    }

    const FEED: &str = r#"{"version":1,"messages":[{"id":"a"},{"id":"b"}]}"#;

    fn with_feed(dir: &Path) {
        let store = LiveStore {
            etag: Some("\"abc\"".into()),
            feed: Some(serde_json::from_str(FEED).unwrap()),
            ..LiveStore::default()
        };
        save(dir, &store).unwrap();
    }

    #[test]
    fn approves_only_the_listed_sites() {
        for ok in [
            "https://github.com/cixxwastaken/larp-rtx/releases",
            "https://fluxer.gg/pyn9buDF",
            "https://discord.gg/abc",
            "https://discord.com/invite/abc",
            "https://www.nvidia.com/en-us/geforce/drivers/",
        ] {
            assert!(approved_url(ok), "{ok}");
        }
        for bad in [
            "http://github.com/cixxwastaken/",
            "https://github.com/someoneelse/x",
            "https://github.com/cixxwastaken.evil.com/",
            "https://user:pw@fluxer.gg/x",
            "https://user@fluxer.gg/x",
            "https://fluxer.gg:8443/x",
            "https://discord.com/channels/1",
            "https://fluxer.gg.evil.com/x",
            "https://github.com/cixxwastaken/a,C:/Windows/System32/calc.exe",
            "https://github.com/cixxwastaken/a,b",
            "https://github.com/cixxwastaken/[x]",
            "javascript:alert(1)",
            "",
        ] {
            assert!(!approved_url(bad), "{bad}");
        }
    }

    #[test]
    fn refuses_large_non_json_and_unknown_version_files() {
        let mut large = br#"{"version":1,"messages":[],"pad":""#.to_vec();
        large.resize(MAX_BYTES + 1, b' ');
        assert!(accept_feed(&large).is_err());
        assert!(accept_feed(b"not json").is_err());
        assert!(accept_feed(br#"{"version":2,"messages":[]}"#).is_err());
        assert!(accept_feed(br#"{"version":1}"#).is_err());
        assert!(accept_feed(br#"{"version":1,"messages":[]}"#).is_ok());
    }

    #[test]
    fn a_new_store_is_enabled_and_empty() {
        let temp = tempfile::tempdir().unwrap();
        assert_eq!(load(temp.path()), LiveStore::default());
        assert!(LiveStore::default().enabled);
        std::fs::write(temp.path().join(FILE), "{broken").unwrap();
        assert_eq!(load(temp.path()), LiveStore::default());
    }

    #[test]
    fn a_fetch_sends_no_cookies_a_neutral_agent_and_the_etag() {
        let (url, head) = server(200, "etag: \"def\"\r\n", FEED);
        let fetched = fetch_with(&url, Some("\"abc\"")).unwrap();
        assert_eq!(
            fetched,
            Fetched::New {
                body: FEED.as_bytes().to_vec(),
                etag: Some("\"def\"".into())
            }
        );
        let head = head.recv().unwrap().to_ascii_lowercase();
        assert!(head.starts_with("get "), "{head}");
        assert!(head.contains("user-agent: larprtx-launcher\r\n"), "{head}");
        assert!(head.contains("if-none-match: \"abc\"\r\n"), "{head}");
        assert!(!head.contains("cookie"), "{head}");
        assert!(!head.contains("referer"), "{head}");
    }

    #[test]
    fn a_304_is_unchanged_and_a_500_is_an_error() {
        let (url, _) = server(304, "", "");
        assert_eq!(
            fetch_with(&url, Some("\"abc\"")).unwrap(),
            Fetched::Unchanged
        );
        let (url, _) = server(500, "", "");
        assert!(fetch_with(&url, None).is_err());
    }

    #[test]
    fn a_new_file_is_kept_with_first_seen_dates_and_old_ids_dropped() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = LiveStore {
            dismissed: vec!["gone".into(), "a".into()],
            ..LiveStore::default()
        };
        store.first_seen.insert("gone".into(), "2026-01-01".into());
        save(temp.path(), &store).unwrap();
        let (url, _) = server(200, "etag: \"e1\"\r\n", FEED);
        let view = refresh_with(temp.path(), &url);
        assert!(!view.failed);
        assert_eq!(
            view.feed,
            Some(serde_json::from_str::<Value>(FEED).unwrap())
        );
        assert_eq!(view.dismissed, ["a"]);
        assert_eq!(view.first_seen.keys().collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(load(temp.path()).etag.as_deref(), Some("\"e1\""));
        assert!(view.link_names.contains(&"releases"));
    }

    #[test]
    fn refresh_keeps_the_last_good_copy_on_failure() {
        let temp = tempfile::tempdir().unwrap();
        with_feed(temp.path());
        let (url, _) = server(500, "", "");
        let view = refresh_with(temp.path(), &url);
        assert!(view.failed);
        assert_eq!(
            view.feed,
            Some(serde_json::from_str::<Value>(FEED).unwrap())
        );
        let (url, _) = server(200, "", "not json");
        let view = refresh_with(temp.path(), &url);
        assert!(view.failed);
        assert!(view.feed.is_some());
    }

    #[test]
    fn a_304_keeps_the_saved_copy() {
        let temp = tempfile::tempdir().unwrap();
        with_feed(temp.path());
        let (url, _) = server(304, "", "");
        let view = refresh_with(temp.path(), &url);
        assert!(!view.failed);
        assert!(view.feed.is_some());
    }

    #[test]
    fn a_304_without_a_saved_copy_is_a_failure() {
        let temp = tempfile::tempdir().unwrap();
        let (url, _) = server(304, "", "");
        let view = refresh_with(temp.path(), &url);
        assert!(view.failed);
        assert_eq!(view.feed, None);
    }

    #[test]
    fn turned_off_never_fetches() {
        let temp = tempfile::tempdir().unwrap();
        save(
            temp.path(),
            &LiveStore {
                enabled: false,
                ..LiveStore::default()
            },
        )
        .unwrap();
        let (url, head) = server(200, "", FEED);
        let view = refresh_with(temp.path(), &url);
        assert!(!view.enabled);
        assert_eq!(view.feed, None);
        assert!(head.recv_timeout(Duration::from_millis(200)).is_err());
    }

    #[test]
    fn a_dismissal_during_a_slow_check_is_quick_and_kept() {
        let temp = tempfile::tempdir().unwrap();
        let (url, _) = slow_server(Duration::from_millis(800), 200, "", FEED);
        let base = temp.path().to_owned();
        let refresh = std::thread::spawn(move || refresh_with(&base, &url));
        std::thread::sleep(Duration::from_millis(200));
        let started = std::time::Instant::now();
        mark(temp.path(), vec!["a".into()], false).unwrap();
        assert!(
            started.elapsed() < Duration::from_millis(400),
            "{:?}",
            started.elapsed()
        );
        let view = refresh.join().unwrap();
        assert_eq!(view.dismissed, ["a"]);
        assert_eq!(load(temp.path()).dismissed, ["a"]);
    }

    #[test]
    fn turning_off_during_a_check_keeps_it_off() {
        let temp = tempfile::tempdir().unwrap();
        let (url, _) = slow_server(Duration::from_millis(600), 200, "", FEED);
        let base = temp.path().to_owned();
        let refresh = std::thread::spawn(move || refresh_with(&base, &url));
        std::thread::sleep(Duration::from_millis(200));
        set_enabled(temp.path(), false).unwrap();
        let view = refresh.join().unwrap();
        assert!(!view.enabled);
        assert!(!load(temp.path()).enabled);
    }

    #[test]
    fn marking_keeps_good_ids_once() {
        let temp = tempfile::tempdir().unwrap();
        mark(
            temp.path(),
            vec!["a".into(), "a".into(), "Bad ID".into(), "<x>".into()],
            false,
        )
        .unwrap();
        mark(temp.path(), vec!["b".into()], true).unwrap();
        let store = load(temp.path());
        assert_eq!(store.dismissed, ["a"]);
        assert_eq!(store.read, ["b"]);
    }
}
