//! Signing in, the token cache, the HTTP calls and the error mapping.
//! Every call is made on behalf of a user action; nothing here retries in a
//! loop and nothing logs a token or a key.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::identity::{self, Identity, Loaded};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum HubError {
    NotJoined,
    Unreadable,
    Busy,
    Offline,
    /// The key signed in fine but the hub has no account for it (deleted on
    /// another PC, or the hub was reset): join again with the same key.
    Gone,
    /// The build has no hub address.
    Unavailable,
    Refused {
        status: u16,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        /// A rename wait: the first day (UTC, `YYYY-MM-DD`) it works again.
        #[serde(rename = "nextDay", skip_serializing_if = "Option::is_none")]
        next_day: Option<String>,
    },
    /// Something on this PC, not the hub.
    Local {
        reason: String,
    },
}

impl std::fmt::Display for HubError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotJoined => f.write_str("You have not joined the hub."),
            Self::Unreadable => f.write_str("The hub key on this PC can't be read. Restore it from a backup."),
            Self::Busy => f.write_str("The hub is busy right now. Try again after midnight UTC."),
            Self::Offline => f.write_str("Can't reach the hub. Check your connection and try again."),
            Self::Unavailable => f.write_str("The hub is not built into this launcher."),
            Self::Gone => f.write_str("The hub no longer has an account for this key."),
            Self::Refused { status: 401, .. } => f.write_str("Signed out of the hub. Try again."),
            Self::Refused { status: 403, .. } => f.write_str("The hub refused this: the account is banned or locked."),
            Self::Refused { status: 409, .. } => f.write_str("This was already posted."),
            Self::Refused { status: 429, next_day: Some(day), .. } => write!(f, "You can rename again on {day}."),
            Self::Refused { status: 429, .. } => f.write_str("Too many requests. Try again later."),
            Self::Refused { status, reason: Some(reason), .. } => write!(f, "The hub refused this ({status}: {reason})."),
            Self::Refused { status, reason: None, .. } => write!(f, "The hub refused this ({status})."),
            Self::Local { reason } => f.write_str(reason),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Account {
    pub(crate) name: String,
    pub(crate) moderator: bool,
    pub(crate) banned: bool,
}

pub(crate) struct Client {
    url: String,
    base: PathBuf,
    token: Mutex<Option<(String, Instant)>>,
    account: Mutex<Option<Account>>,
}

const TIMEOUT: Duration = Duration::from_secs(10);
/// A session token is valid for an hour on the server; one is renewed a
/// minute early. Time is measured from when the token arrived, never against
/// this PC's clock.
const TOKEN_LIFETIME: Duration = Duration::from_secs(3600 - 60);
const SIGN_IN_PREFIX: &str = "larprtx-hub-signin\n";

/// The server's reply as the launcher sees it. A 503 saying busy, and a
/// 429 that is not our own JSON (Cloudflare's), both mean the hub is busy.
/// A 5xx that is not our own JSON (Cloudflare's 502/503/504 pages) means the
/// hub can't be reached right now. A session 401 saying `unknown` means the
/// account for this key is gone.
pub(crate) fn map_reply(status: u16, text: &str) -> Result<Value, HubError> {
    let ours = serde_json::from_str::<Value>(text).ok().filter(|value| value.get("ok").is_some());
    if (200..300).contains(&status) {
        return Ok(serde_json::from_str(text).unwrap_or_else(|_| Value::Object(Default::default())));
    }
    let busy = ours.as_ref().is_some_and(|value| value["busy"] == Value::Bool(true));
    if (status == 503 && busy) || (status == 429 && ours.is_none()) {
        return Err(HubError::Busy);
    }
    if status >= 500 && ours.is_none() {
        return Err(HubError::Offline);
    }
    let text_of = |name: &str| ours.as_ref().and_then(|value| value[name].as_str().map(str::to_owned));
    if status == 401 && text_of("reason").as_deref() == Some("unknown") {
        return Err(HubError::Gone);
    }
    Err(HubError::Refused { status, reason: text_of("reason"), next_day: text_of("nextDay") })
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Client {
    pub(crate) fn new(url: String, base: PathBuf) -> Self {
        Self { url, base, token: Mutex::new(None), account: Mutex::new(None) }
    }

    /// One HTTP exchange. Connection errors and timeouts are `Offline`.
    fn send(&self, method: Method, path: &str, token: Option<&str>, body: Option<&Value>) -> Result<Value, HubError> {
        let client = reqwest::blocking::Client::builder()
            .timeout(TIMEOUT)
            .user_agent("LarpRTX-Launcher")
            .build()
            .map_err(|_| HubError::Offline)?;
        let mut request = client.request(method, format!("{}{path}", self.url));
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.header(reqwest::header::CONTENT_TYPE, "application/json").body(body.to_string());
        }
        let reply = request.send().map_err(|_| HubError::Offline)?;
        let status = reply.status().as_u16();
        let text = reply.text().map_err(|_| HubError::Offline)?;
        map_reply(status, &text)
    }

    fn identity(&self) -> Result<Identity, HubError> {
        match identity::load(&self.base) {
            Loaded::Ready(identity) => Ok(identity),
            Loaded::Missing => Err(HubError::NotJoined),
            Loaded::Unreadable => Err(HubError::Unreadable),
        }
    }

    /// Challenge, signature, session. Returns the token and who it is for.
    fn session(&self) -> Result<(String, Account), HubError> {
        let identity = self.identity()?;
        let key = identity.public_key_b64();
        let asked = self.send(Method::POST, "/v1/challenge", None, Some(&json!({ "publicKey": key })))?;
        let challenge = asked["challenge"].as_str().ok_or(HubError::Refused { status: 200, reason: Some("no challenge".into()), next_day: None })?;
        let signature = identity.sign_b64(format!("{SIGN_IN_PREFIX}{challenge}").as_bytes());
        let body = json!({ "publicKey": key, "challenge": challenge, "signature": signature });
        let reply = self.send(Method::POST, "/v1/session", None, Some(&body))?;
        let token = reply["token"].as_str().ok_or(HubError::Refused { status: 200, reason: Some("no token".into()), next_day: None })?;
        let account = Account {
            name: reply["name"].as_str().unwrap_or_default().to_owned(),
            moderator: reply["moderator"].as_bool().unwrap_or(false),
            banned: reply["banned"].as_bool().unwrap_or(false),
        };
        Ok((token.to_owned(), account))
    }

    /// The cached token while it is fresh, else a new sign-in. One sign-in at
    /// a time: the cache stays locked while it runs.
    pub(crate) fn token(&self) -> Result<String, HubError> {
        let mut cached = lock(&self.token);
        if let Some((token, since)) = cached.as_ref()
            && since.elapsed() < TOKEN_LIFETIME
        {
            return Ok(token.clone());
        }
        *cached = None;
        let (token, account) = self.session()?;
        *lock(&self.account) = Some(account);
        *cached = Some((token.clone(), Instant::now()));
        Ok(token)
    }

    /// A call with the session token. A 401 (an expired token, or a PC clock
    /// the server disagrees with) signs in again once and retries once.
    pub(crate) fn call(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, HubError> {
        let token = self.token()?;
        match self.send(method.clone(), path, Some(&token), body.as_ref()) {
            Err(HubError::Refused { status: 401, .. }) => {
                let token = self.renew(&token)?;
                self.send(method, path, Some(&token), body.as_ref())
            }
            other => other,
        }
    }

    /// A new token after the server refused `stale`. The cache is dropped only
    /// if it still holds `stale`, so a token someone else just renewed stays.
    pub(crate) fn renew(&self, stale: &str) -> Result<String, HubError> {
        {
            let mut cached = lock(&self.token);
            if cached.as_ref().is_some_and(|(held, _)| held == stale) {
                *cached = None;
            }
        }
        self.token()
    }

    /// A call that needs no sign-in.
    pub(crate) fn call_public(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, HubError> {
        self.send(method, path, None, body.as_ref())
    }

    /// A call before there is a session (joining).
    pub(crate) fn join(&self, public_key: &str) -> Result<Value, HubError> {
        self.send(Method::POST, "/v1/join", None, Some(&json!({ "publicKey": public_key })))
    }

    /// Signs in afresh and says who is signed in.
    pub(crate) fn sign_in(&self) -> Result<Account, HubError> {
        *lock(&self.token) = None;
        self.token()?;
        self.account().ok_or(HubError::NotJoined)
    }

    /// Who the last sign-in said this is.
    pub(crate) fn account(&self) -> Option<Account> {
        lock(&self.account).clone()
    }

    /// Replaces who this session is for (after a rename).
    pub(crate) fn set_account(&self, account: Account) {
        *lock(&self.account) = Some(account);
    }

    /// Forgets the token and who it was for (after a delete or a new key).
    pub(crate) fn drop_session(&self) {
        *lock(&self.token) = None;
        *lock(&self.account) = None;
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::stub::Stub;
    use super::*;

    fn signed_up(base: &std::path::Path) -> Identity {
        identity::create(base).unwrap()
    }

    /// Answers the sign-in routes; `rest` answers anything else.
    fn hub(rest: impl Fn(&super::super::stub::Recorded, usize) -> (u16, String) + Send + 'static) -> Stub {
        Stub::start(move |request, count| match request.path.as_str() {
            "/v1/challenge" => (200, json!({"challenge": "1.abc"}).to_string()),
            "/v1/session" => {
                let n = count; // distinct tokens per sign-in
                (200, json!({"token": format!("token{n}"), "expires": 1, "name": "QuietFalcon-417", "moderator": false, "banned": false}).to_string())
            }
            _ => rest(request, count),
        })
    }

    #[test]
    fn map_reply_maps_the_documented_cases() {
        assert_eq!(map_reply(200, r#"{"ok":true}"#), Ok(json!({"ok": true})));
        assert_eq!(map_reply(503, r#"{"ok":false,"busy":true}"#), Err(HubError::Busy));
        assert_eq!(map_reply(429, "<html>Too many</html>"), Err(HubError::Busy));
        assert_eq!(map_reply(429, ""), Err(HubError::Busy));
        // Our own 429 (a rename wait, a join limit) is a refusal, not "busy".
        assert_eq!(
            map_reply(429, r#"{"ok":false,"reason":"wait","nextDay":"2027-01-01"}"#),
            Err(HubError::Refused { status: 429, reason: Some("wait".into()), next_day: Some("2027-01-01".into()) })
        );
        assert_eq!(map_reply(409, r#"{"ok":false,"reason":"posted"}"#), Err(HubError::Refused { status: 409, reason: Some("posted".into()), next_day: None }));
        assert_eq!(map_reply(500, r#"{"ok":false}"#), Err(HubError::Refused { status: 500, reason: None, next_day: None }));
        assert_eq!(map_reply(503, r#"{"ok":false}"#), Err(HubError::Refused { status: 503, reason: None, next_day: None }));
    }

    #[test]
    fn a_5xx_that_is_not_the_hubs_own_json_is_offline() {
        // Cloudflare's own error pages in front of the Worker: the hub can't be reached right now, and Try again shows.
        for status in [500, 502, 503, 504, 520, 522] {
            assert_eq!(map_reply(status, "<html><body>Bad gateway</body></html>"), Err(HubError::Offline), "{status}");
            assert_eq!(map_reply(status, ""), Err(HubError::Offline), "{status}");
        }
        // The hub's own JSON keeps its meaning.
        assert_eq!(map_reply(503, r#"{"ok":false,"busy":true}"#), Err(HubError::Busy));
        assert_eq!(map_reply(500, r#"{"ok":false}"#), Err(HubError::Refused { status: 500, reason: None, next_day: None }));
        // A 4xx that is not ours is still a refusal.
        assert_eq!(map_reply(404, "<html>Not found</html>"), Err(HubError::Refused { status: 404, reason: None, next_day: None }));
    }

    #[test]
    fn a_session_401_saying_unknown_means_the_account_is_gone() {
        assert_eq!(map_reply(401, r#"{"ok":false,"reason":"unknown"}"#), Err(HubError::Gone));
        assert_eq!(map_reply(401, r#"{"ok":false}"#), Err(HubError::Refused { status: 401, reason: None, next_day: None }));
        assert_eq!(serde_json::to_string(&HubError::Gone).unwrap(), r#"{"kind":"gone"}"#);
    }

    #[test]
    fn a_gone_account_is_not_retried_as_an_expired_token() {
        let temp = tempfile::tempdir().unwrap();
        signed_up(temp.path());
        let stub = Stub::start(|request, _| match request.path.as_str() {
            "/v1/challenge" => (200, json!({"challenge": "1.abc"}).to_string()),
            _ => (401, json!({"ok": false, "reason": "unknown"}).to_string()),
        });
        let client = Client::new(stub.url.clone(), temp.path().to_path_buf());
        assert_eq!(client.call(Method::DELETE, "/v1/me", None), Err(HubError::Gone));
        assert_eq!(stub.lines(), ["POST /v1/challenge", "POST /v1/session"]);
    }

    #[test]
    fn errors_serialize_as_kind_status_reason() {
        let value = |e: HubError| serde_json::to_value(e).unwrap();
        assert_eq!(value(HubError::Busy), json!({"kind": "busy"}));
        assert_eq!(value(HubError::NotJoined), json!({"kind": "notJoined"}));
        assert_eq!(
            value(HubError::Refused { status: 403, reason: None, next_day: None }),
            json!({"kind": "refused", "status": 403})
        );
        assert_eq!(
            value(HubError::Refused { status: 409, reason: Some("posted".into()), next_day: None }),
            json!({"kind": "refused", "status": 409, "reason": "posted"})
        );
    }

    #[test]
    fn a_rename_wait_keeps_its_next_day_in_the_error_payload() {
        let error = map_reply(429, r#"{"ok":false,"reason":"wait","nextDay":"2027-01-01"}"#).unwrap_err();
        assert_eq!(serde_json::to_value(&error).unwrap(), json!({"kind": "refused", "status": 429, "reason": "wait", "nextDay": "2027-01-01"}));
        assert_eq!(error.to_string(), "You can rename again on 2027-01-01.");
    }

    #[test]
    fn every_error_kind_serializes_for_the_web_view() {
        let value = |e: HubError| serde_json::to_string(&e).unwrap();
        assert_eq!(value(HubError::NotJoined), r#"{"kind":"notJoined"}"#);
        assert_eq!(value(HubError::Unreadable), r#"{"kind":"unreadable"}"#);
        assert_eq!(value(HubError::Busy), r#"{"kind":"busy"}"#);
        assert_eq!(value(HubError::Offline), r#"{"kind":"offline"}"#);
        assert_eq!(value(HubError::Unavailable), r#"{"kind":"unavailable"}"#);
        assert_eq!(value(HubError::Local { reason: "x".into() }), r#"{"kind":"local","reason":"x"}"#);
        assert_eq!(
            value(HubError::Refused { status: 429, reason: Some("wait".into()), next_day: Some("2027-01-01".into()) }),
            r#"{"kind":"refused","status":429,"reason":"wait","nextDay":"2027-01-01"}"#
        );
    }

    #[test]
    fn the_busy_message_is_the_exact_copy() {
        assert_eq!(HubError::Busy.to_string(), "The hub is busy right now. Try again after midnight UTC.");
    }

    #[test]
    fn expired_token_signs_in_again_once() {
        let temp = tempfile::tempdir().unwrap();
        signed_up(temp.path());
        let stub = hub(|request, _| {
            if request.authorization.as_deref() == Some("Bearer token1") {
                (401, r#"{"ok":false}"#.into())
            } else {
                (200, r#"{"ok":true}"#.into())
            }
        });
        let client = Client::new(stub.url.clone(), temp.path().to_path_buf());
        client.call(Method::GET, "/v1/profile/QuietFalcon-417", None).unwrap();
        let seen = stub.requests();
        assert_eq!(
            stub.lines(),
            ["POST /v1/challenge", "POST /v1/session", "GET /v1/profile/QuietFalcon-417", "POST /v1/challenge", "POST /v1/session", "GET /v1/profile/QuietFalcon-417"]
        );
        assert_eq!(seen[2].authorization.as_deref(), Some("Bearer token1"));
        assert_eq!(seen[5].authorization.as_deref(), Some("Bearer token4"));
        // The new token is kept: the next call signs in no more.
        client.call(Method::GET, "/v1/profile/QuietFalcon-417", None).unwrap();
        assert_eq!(stub.requests().len(), 7);
    }

    #[test]
    fn a_second_401_is_reported_not_retried_again() {
        let temp = tempfile::tempdir().unwrap();
        signed_up(temp.path());
        let stub = hub(|_, _| (401, r#"{"ok":false}"#.into()));
        let client = Client::new(stub.url.clone(), temp.path().to_path_buf());
        let error = client.call(Method::GET, "/v1/runs", None).unwrap_err();
        assert_eq!(error, HubError::Refused { status: 401, reason: None, next_day: None });
        // sign in, call, sign in, call: and nothing more.
        assert_eq!(stub.requests().len(), 6);
    }

    #[test]
    fn busy_and_offline_map_to_hub_busy() {
        let temp = tempfile::tempdir().unwrap();
        signed_up(temp.path());
        let stub = hub(|_, count| match count {
            2 => (503, r#"{"ok":false,"busy":true}"#.into()),
            _ => (429, "error code: 1015".into()),
        });
        let client = Client::new(stub.url.clone(), temp.path().to_path_buf());
        assert_eq!(client.call(Method::GET, "/v1/runs", None), Err(HubError::Busy));
        assert_eq!(client.call(Method::GET, "/v1/runs", None), Err(HubError::Busy));

        // A refused connection: a port nothing listens on.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", closed.local_addr().unwrap());
        drop(closed);
        let client = Client::new(url, temp.path().to_path_buf());
        assert_eq!(client.call_public(Method::GET, "/v1/runs", None), Err(HubError::Offline));
        assert_eq!(client.call(Method::GET, "/v1/runs", None), Err(HubError::Offline));
    }

    #[test]
    fn not_joined_and_unreadable_make_no_request() {
        let temp = tempfile::tempdir().unwrap();
        let stub = hub(|_, _| (200, "{}".into()));
        let client = Client::new(stub.url.clone(), temp.path().to_path_buf());
        assert_eq!(client.call(Method::GET, "/v1/runs", None), Err(HubError::NotJoined));
        std::fs::write(temp.path().join(identity::FILE), "{not json").unwrap();
        assert_eq!(client.call(Method::GET, "/v1/runs", None), Err(HubError::Unreadable));
        assert!(stub.requests().is_empty());
    }
}
