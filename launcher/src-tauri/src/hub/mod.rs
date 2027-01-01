//! The hub: device-key accounts, run posts and chat, backed by the hub
//! Worker. Nothing here shares an ID, a table or a request with the
//! performance reports.

pub(crate) mod chat;
pub(crate) mod client;
pub(crate) mod identity;
mod local;
pub(crate) mod run_post;
#[cfg(test)]
mod stub;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use client::{Client, HubError};

use crate::reports::report::HardwareFields;
use crate::{Launcher, Reply, playtime};
use tauri::{Emitter, State, async_runtime};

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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Joined {
    No,
    Yes,
    Unreadable,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HubStatus {
    available: bool,
    joined: Joined,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    moderator: bool,
    banned: bool,
    /// What the player chose to share (all off until chosen), from `hub-local.json`.
    sharing: Sharing,
    /// A join request went out and its answer was never seen: Join sends it again.
    join_unconfirmed: bool,
    /// A sharing change the hub has not been told yet: it is sent on the next open.
    sharing_pending: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Sharing {
    hardware: bool,
    playtime: bool,
    runs: bool,
}

/// The run list's filters, as the Worker takes them.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunsQuery {
    track: Option<String>,
    virage: Option<String>,
    vendor: Option<String>,
    gpu: Option<String>,
    launcher: Option<String>,
    resolution: Option<String>,
    sort: Option<String>,
    page: Option<u32>,
}

type Outcome<T> = Result<T, HubError>;

/// Everything the hub commands do, so the commands stay thin and the tests
/// can run it against a stub server.
pub(crate) struct Hub {
    base: PathBuf,
    url: Option<String>,
    client: std::sync::Arc<Client>,
    chat: chat::Chat,
    /// One join at a time: a double-click must not send two requests.
    join: Mutex<()>,
    /// One writer of `hub-local.json` at a time.
    local: Mutex<()>,
    detect: fn() -> Option<HardwareFields>,
}

impl Hub {
    pub(crate) fn new(base: PathBuf) -> Self {
        let url = HUB_URL.filter(|_| available()).map(str::to_owned);
        Self::with(base, url, detect_hardware)
    }

    fn with(base: PathBuf, url: Option<String>, detect: fn() -> Option<HardwareFields>) -> Self {
        let client = std::sync::Arc::new(Client::new(url.clone().unwrap_or_default(), base.clone()));
        Self { base, url, client, chat: chat::Chat::default(), join: Mutex::default(), local: Mutex::default(), detect }
    }

    fn require(&self) -> Outcome<()> {
        self.url.as_ref().map(|_| ()).ok_or(HubError::Unavailable)
    }

    /// The hub is built in and this PC holds a readable key.
    fn ensure_joined(&self) -> Outcome<identity::Identity> {
        self.require()?;
        match identity::load(&self.base) {
            identity::Loaded::Ready(identity) => Ok(identity),
            identity::Loaded::Missing => Err(HubError::NotJoined),
            identity::Loaded::Unreadable => Err(HubError::Unreadable),
        }
    }

    fn lock<'a>(mutex: &'a Mutex<()>) -> std::sync::MutexGuard<'a, ()> {
        mutex.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Keeps who the hub said this is, to show without a network call.
    fn remember(&self, account: Option<client::Account>) {
        let _guard = Self::lock(&self.local);
        let mut local = local::load(&self.base);
        if local.account != account {
            local.account = account;
            let _ = local::save(&self.base, &local);
        }
    }

    fn set_join_unconfirmed(&self, yes: bool) {
        let _guard = Self::lock(&self.local);
        let mut local = local::load(&self.base);
        if local.join_unconfirmed != yes {
            local.join_unconfirmed = yes;
            let _ = local::save(&self.base, &local);
        }
    }

    /// No network call: what the key file and the last sign-in say.
    pub(crate) fn status(&self) -> HubStatus {
        let mut status = HubStatus {
            available: self.url.is_some(),
            joined: Joined::No,
            name: None,
            moderator: false,
            banned: false,
            sharing: Sharing::default(),
            join_unconfirmed: false,
            sharing_pending: false,
        };
        if self.url.is_none() {
            return status;
        }
        let saved = local::load(&self.base);
        status.sharing = Sharing { hardware: saved.share_hardware, playtime: saved.share_playtime, runs: saved.share_runs };
        status.join_unconfirmed = saved.join_unconfirmed;
        status.sharing_pending = saved.pending;
        match identity::load(&self.base) {
            identity::Loaded::Missing => {}
            identity::Loaded::Unreadable => status.joined = Joined::Unreadable,
            identity::Loaded::Ready(_) => {
                status.joined = Joined::Yes;
                if let Some(account) = self.client.account().or(saved.account) {
                    status.name = Some(account.name).filter(|name| !name.is_empty());
                    status.moderator = account.moderator;
                    status.banned = account.banned;
                }
            }
        }
        status
    }

    /// Makes the key, joins, signs in. A second call while one runs waits, then
    /// finds the key and only signs in.
    pub(crate) fn join(&self) -> Outcome<HubStatus> {
        self.require()?;
        let _one_at_a_time = Self::lock(&self.join);
        let (identity, created) = match identity::load(&self.base) {
            identity::Loaded::Ready(identity) => (identity, false),
            identity::Loaded::Unreadable => return Err(HubError::Unreadable),
            identity::Loaded::Missing => (identity::create(&self.base).map_err(local_error)?, true),
        };
        // Set only by an earlier request whose answer was never seen.
        let was_unconfirmed = !created && local::load(&self.base).join_unconfirmed;
        if created || was_unconfirmed {
            self.send_join(&identity, created)?;
        }
        let account = match self.client.sign_in() {
            // The hub has no account for a key this PC kept (deleted on another PC, or the hub was reset):
            // join again with the same key. A 409 "exists" then means it came back meanwhile, which is fine.
            Err(HubError::Gone) if !created => {
                self.send_join(&identity, false)?;
                self.client.sign_in()?
            }
            other => other?,
        };
        self.remember(Some(account));
        Ok(self.status())
    }

    /// One join request. `created`: the key was made just now, so a definite
    /// refusal forgets it, and a 409 "exists" is a refusal (someone else's key).
    fn send_join(&self, identity: &identity::Identity, created: bool) -> Outcome<()> {
        self.set_join_unconfirmed(true);
        match self.client.join(&identity.public_key_b64()) {
            Ok(_) => self.set_join_unconfirmed(false),
            // 409 "exists" is success only for a key an earlier request may have made.
            Err(HubError::Refused { status: 409, reason: Some(reason), .. }) if !created && reason == "exists" => {
                self.set_join_unconfirmed(false);
            }
            // The request may have arrived: keep the key, ask again next time.
            Err(HubError::Offline) => return Err(HubError::Offline),
            Err(error) => {
                // A definite refusal: nothing was created for a key made just now.
                if created {
                    let _ = identity::forget(&self.base);
                    self.set_join_unconfirmed(false);
                }
                return Err(error);
            }
        }
        Ok(())
    }

    /// Signs in, and sends the profile when something is due: a sharing change
    /// that never arrived, or playtime not yet sent today (UTC). A send that
    /// fails does not fail the open: the change stays pending (the status says
    /// so) and goes again next time.
    pub(crate) fn open(&self) -> Outcome<HubStatus> {
        self.open_on(&local::utc_today())
    }

    fn open_on(&self, today: &str) -> Outcome<HubStatus> {
        self.ensure_joined()?;
        let account = self.client.sign_in()?;
        self.remember(Some(account));
        let _guard = Self::lock(&self.local);
        let mut local = local::load(&self.base);
        let playtime_due = local.share_playtime && local.playtime_sent_on.as_deref() != Some(today);
        if local.pending || playtime_due {
            // Kept pending on failure; the Me tab shows it.
            let _ = self.push_profile(&mut local, today);
        }
        Ok(self.status())
    }

    /// Sends exactly what is shared now; what isn't shared goes as null, which
    /// deletes it on the server.
    fn push_profile(&self, local: &mut local::Local, today: &str) -> Outcome<()> {
        let hardware = if local.share_hardware { (self.detect)().map(run_post::profile_hardware) } else { None };
        let hours = local.share_playtime.then(|| playtime::total_seconds(&self.base) / 3600);
        let body = json!({ "hardware": hardware, "playtimeHours": hours, "showRuns": local.share_runs });
        self.client.call(Method::PUT, "/v1/me/profile", Some(body))?;
        local.pending = false;
        local.playtime_sent_on = hours.map(|_| today.to_owned());
        local::save(&self.base, local).map_err(local_error)
    }

    /// Saves the choices, then tells the hub (when joined).
    pub(crate) fn set_sharing(&self, hardware: bool, playtime: bool, runs: bool) -> Outcome<HubStatus> {
        self.require()?;
        {
            let _guard = Self::lock(&self.local);
            let mut local = local::load(&self.base);
            local.share_hardware = hardware;
            local.share_playtime = playtime;
            local.share_runs = runs;
            local.pending = true;
            local::save(&self.base, &local).map_err(local_error)?;
            if matches!(identity::load(&self.base), identity::Loaded::Ready(_)) {
                self.push_profile(&mut local, &local::utc_today())?;
            }
        }
        Ok(self.status())
    }

    /// Viewing a profile needs sign-in (the Worker asks for a token).
    pub(crate) fn profile(&self, name: &str) -> Outcome<Value> {
        self.ensure_joined()?;
        let plain = !name.is_empty() && name.len() <= 40 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !plain {
            return Err(HubError::Local { reason: "That is not a hub name.".into() });
        }
        self.client.call(Method::GET, &format!("/v1/profile/{name}"), None)
    }

    pub(crate) fn runs(&self, query: &RunsQuery) -> Outcome<Value> {
        self.require()?;
        let mut params: Vec<(&str, String)> = [
            ("track", &query.track),
            ("virage", &query.virage),
            ("vendor", &query.vendor),
            ("gpu", &query.gpu),
            ("launcher", &query.launcher),
            ("resolution", &query.resolution),
            ("sort", &query.sort),
        ]
        .into_iter()
        .filter_map(|(name, value)| value.as_ref().filter(|v| !v.is_empty()).map(|v| (name, v.clone())))
        .collect();
        if let Some(page) = query.page {
            params.push(("page", page.to_string()));
        }
        self.client.call_public(Method::GET, &with_query("/v1/runs", &params), None)
    }

    /// Builds the post from the saved run (nothing detected now), then sends it.
    pub(crate) fn post_run(&self, id: &str) -> Outcome<Value> {
        self.ensure_joined()?;
        // A run that is gone, unreadable or not a finished, warmed run with its hardware saved: one local code.
        let unpostable = |_| HubError::Local { reason: UNPOSTABLE.into() };
        let entry = crate::benchmark::load_entry(&self.base, id).map_err(unpostable)?;
        let body = run_post::build(&entry).map_err(unpostable)?;
        self.client.call(Method::POST, "/v1/runs", Some(body))
    }

    pub(crate) fn delete_run(&self, id: i64) -> Outcome<()> {
        self.ensure_joined()?;
        self.client.call(Method::DELETE, &format!("/v1/runs/{}", row_id(id)?), None).map(|_| ())
    }

    /// Public (boards and board groups): no key needed, no Authorization header.
    pub(crate) fn leaderboard(&self, kind: &str, group: Option<&str>) -> Outcome<Value> {
        self.require()?;
        if !["fastest", "groups", "playtime", "runs"].contains(&kind) {
            return Err(HubError::Local { reason: "Unknown leaderboard.".into() });
        }
        let mut params = Vec::new();
        if kind == "fastest" {
            let group = group.filter(|group| !group.is_empty());
            params.push(("group", group.ok_or_else(|| HubError::Local { reason: "Pick a group first.".into() })?.to_owned()));
        }
        self.client.call_public(Method::GET, &with_query(&format!("/v1/leaderboards/{kind}"), &params), None)
    }

    pub(crate) fn rename(&self) -> Outcome<HubStatus> {
        self.ensure_joined()?;
        let reply = self.client.call(Method::POST, "/v1/me/rename", None)?;
        if let (Some(name), Some(mut account)) = (reply["name"].as_str(), self.client.account()) {
            account.name = name.to_owned();
            self.client.set_account(account.clone());
            self.remember(Some(account));
        }
        Ok(self.status())
    }

    /// Server first; only when that worked is the key forgotten. An account the
    /// hub no longer has counts as deleted: the key here is forgotten too.
    pub(crate) fn delete_account(&self) -> Outcome<()> {
        self.ensure_joined()?;
        self.chat.close();
        let _one_at_a_time = Self::lock(&self.join);
        match self.client.call(Method::DELETE, "/v1/me", None) {
            Ok(_) | Err(HubError::Gone) => {}
            Err(error) => return Err(error),
        }
        identity::forget(&self.base).map_err(local_error)?;
        self.client.drop_session();
        let _guard = Self::lock(&self.local);
        local::reset(&self.base).map_err(local_error)
    }

    /// Starts the chat thread (replacing a running one). It needs a key on this PC; the outcome comes as events.
    /// `ticket` comes from `chat_ticket`, taken when the command arrived: a close since then cancels this open.
    pub(crate) fn chat_open(&self, ticket: u64, sink: std::sync::Arc<dyn chat::Sink>) -> Outcome<()> {
        self.ensure_joined()?;
        let url = self.url.as_deref().ok_or(HubError::Unavailable)?;
        self.chat.open_ticketed(ticket, url, self.client.clone(), sink)
    }

    pub(crate) fn chat_ticket(&self) -> u64 {
        self.chat.ticket()
    }

    /// Cancels opens still on their way. Instant, so it can run before the work is queued.
    pub(crate) fn chat_cancel(&self) {
        self.chat.cancel();
    }

    pub(crate) fn chat_close(&self) -> Outcome<()> {
        self.chat.close();
        Ok(())
    }

    pub(crate) fn chat_send(&self, text: &str) -> Outcome<()> {
        self.require()?;
        self.chat.send_text(text)
    }

    pub(crate) fn chat_report(&self, id: &str) -> Outcome<()> {
        self.require()?;
        self.chat.send_report(id)
    }

    pub(crate) fn chat_mod(&self, frame: Value) -> Outcome<()> {
        self.require()?;
        self.chat.send_mod(frame)
    }

    pub(crate) fn export_key(&self, to: &Path) -> Outcome<()> {
        self.ensure_joined()?;
        identity::export(&self.base, to).map_err(local_error)
    }

    pub(crate) fn import_key(&self, from: &Path) -> Outcome<HubStatus> {
        self.require()?;
        let _one_at_a_time = Self::lock(&self.join);
        identity::import(&self.base, from).map_err(|error| {
            if error.downcast_ref::<identity::NotBackup>().is_some() { HubError::Local { reason: NOT_BACKUP.into() } } else { local_error(error) }
        })?;
        // The open socket belongs to the old key: it must not keep posting as that account.
        self.chat.close();
        self.client.drop_session();
        {
            let _guard = Self::lock(&self.local);
            let mut local = local::load(&self.base);
            local.account = None;
            local.join_unconfirmed = false;
            let _ = local::save(&self.base, &local);
        }
        Ok(self.status())
    }

    /// Moves a key this PC can't read aside (never deletes it), so the player can join again. A readable key is never touched here.
    pub(crate) fn start_over(&self) -> Outcome<HubStatus> {
        self.require()?;
        let _one_at_a_time = Self::lock(&self.join);
        if !matches!(identity::load(&self.base), identity::Loaded::Unreadable) {
            return Err(HubError::Local { reason: "There is no unreadable hub key to replace.".into() });
        }
        self.chat.close();
        identity::set_aside(&self.base).map_err(local_error)?;
        self.client.drop_session();
        let _guard = Self::lock(&self.local);
        local::reset(&self.base).map_err(local_error)?;
        Ok(self.status())
    }

    pub(crate) fn copy_id(&self) -> Outcome<String> {
        Ok(self.ensure_joined()?.public_key_b64())
    }

    pub(crate) fn mod_reports(&self) -> Outcome<Value> {
        self.ensure_joined()?;
        self.client.call(Method::GET, "/v1/mod/reports", None)
    }

    pub(crate) fn mod_close_report(&self, id: i64) -> Outcome<()> {
        self.ensure_joined()?;
        self.client.call(Method::POST, &format!("/v1/mod/reports/{}/close", row_id(id)?), None).map(|_| ())
    }

    /// Asks a moderator for a custom name. The hub checks the name and the shared playtime.
    pub(crate) fn request_name(&self, name: &str) -> Outcome<Value> {
        self.ensure_joined()?;
        self.client.call(Method::POST, "/v1/me/name-request", Some(json!({ "name": name })))
    }

    pub(crate) fn mod_name_requests(&self) -> Outcome<Value> {
        self.ensure_joined()?;
        self.client.call(Method::GET, "/v1/mod/names", None)
    }

    /// `name` is the name the moderator was shown: the hub refuses (409 `changed`) if the player has replaced it since.
    pub(crate) fn mod_name_approve(&self, id: i64, name: &str) -> Outcome<Value> {
        self.ensure_joined()?;
        self.client.call(Method::POST, &format!("/v1/mod/names/{}/approve", row_id(id)?), Some(json!({ "name": name })))
    }

    pub(crate) fn mod_name_decline(&self, id: i64, name: &str) -> Outcome<Value> {
        self.ensure_joined()?;
        self.client.call(Method::POST, &format!("/v1/mod/names/{}/decline", row_id(id)?), Some(json!({ "name": name })))
    }

    /// Gives any account a name; for the moderator's own key, the name shown here changes too.
    pub(crate) fn mod_set_name(&self, key: &str, name: &str) -> Outcome<Value> {
        let own = self.ensure_joined()?.public_key_b64();
        let reply = self.client.call(Method::POST, "/v1/mod/name", Some(json!({ "key": key, "name": name })))?;
        if key == own
            && let (Some(name), Some(mut account)) = (reply["name"].as_str(), self.client.account())
        {
            account.name = name.to_owned();
            self.client.set_account(account.clone());
            self.remember(Some(account));
        }
        Ok(reply)
    }

    pub(crate) fn mod_hide_run(&self, id: i64, hidden: bool) -> Outcome<()> {
        self.ensure_joined()?;
        let path = format!("/v1/mod/runs/{}/hide", row_id(id)?);
        self.client.call(Method::POST, &path, Some(json!({ "hidden": hidden }))).map(|_| ())
    }
}

/// Local failure codes the UI shows in the player's language (`HubError::Local { reason }`).
const NOT_BACKUP: &str = "notBackup";
const UNPOSTABLE: &str = "unpostable";

fn local_error(error: anyhow::Error) -> HubError {
    HubError::Local { reason: format!("{error:#}") }
}

fn row_id(id: i64) -> Outcome<i64> {
    if id >= 0 { Ok(id) } else { Err(HubError::Local { reason: "That is not a valid id.".into() }) }
}

/// `path` with `params` form-encoded after it.
fn with_query(path: &str, params: &[(&str, String)]) -> String {
    let url = reqwest::Url::parse_with_params(&format!("http://hub{path}"), params);
    match url {
        Ok(url) => match url.query() {
            Some(query) => format!("{}?{query}", url.path()),
            None => url.path().to_owned(),
        },
        Err(_) => path.to_owned(),
    }
}

fn detect_hardware() -> Option<HardwareFields> {
    Some(crate::reports::report::hardware_fields(&crate::hardware::detect()))
}


// ---- Tauri commands: thin, on a worker thread, none runs without a hub address.
// A failure reaches the web view as the JSON of `HubError` ({kind, status?, reason?, nextDay?}). ----

async fn run<T: Send + 'static>(
    hub: std::sync::Arc<Hub>,
    work: impl FnOnce(&Hub) -> Outcome<T> + Send + 'static,
) -> Reply<T> {
    async_runtime::spawn_blocking(move || work(&hub))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| serde_json::to_string(&error).unwrap_or_else(|_| error.to_string()))
}

#[tauri::command]
pub(crate) async fn hub_status(state: State<'_, Launcher>) -> Reply<HubStatus> {
    run(state.hub.clone(), |hub| Ok(hub.status())).await
}

#[tauri::command]
pub(crate) async fn hub_join(state: State<'_, Launcher>) -> Reply<HubStatus> {
    run(state.hub.clone(), Hub::join).await
}

#[tauri::command]
pub(crate) async fn hub_open(state: State<'_, Launcher>) -> Reply<HubStatus> {
    run(state.hub.clone(), Hub::open).await
}

#[tauri::command]
pub(crate) async fn hub_set_sharing(state: State<'_, Launcher>, hardware: bool, playtime: bool, runs: bool) -> Reply<HubStatus> {
    run(state.hub.clone(), move |hub| hub.set_sharing(hardware, playtime, runs)).await
}

#[tauri::command]
pub(crate) async fn hub_profile(state: State<'_, Launcher>, name: String) -> Reply<Value> {
    run(state.hub.clone(), move |hub| hub.profile(&name)).await
}

#[tauri::command]
pub(crate) async fn hub_runs(state: State<'_, Launcher>, query: RunsQuery) -> Reply<Value> {
    run(state.hub.clone(), move |hub| hub.runs(&query)).await
}

#[tauri::command]
pub(crate) async fn hub_post_run(state: State<'_, Launcher>, id: String) -> Reply<Value> {
    run(state.hub.clone(), move |hub| hub.post_run(&id)).await
}

#[tauri::command]
pub(crate) async fn hub_delete_run(state: State<'_, Launcher>, id: i64) -> Reply<()> {
    run(state.hub.clone(), move |hub| hub.delete_run(id)).await
}

#[tauri::command]
pub(crate) async fn hub_leaderboard(state: State<'_, Launcher>, kind: String, group: Option<String>) -> Reply<Value> {
    run(state.hub.clone(), move |hub| hub.leaderboard(&kind, group.as_deref())).await
}

#[tauri::command]
pub(crate) async fn hub_rename(state: State<'_, Launcher>) -> Reply<HubStatus> {
    run(state.hub.clone(), Hub::rename).await
}

#[tauri::command]
pub(crate) async fn hub_delete_account(state: State<'_, Launcher>) -> Reply<()> {
    run(state.hub.clone(), Hub::delete_account).await
}

/// Sends the chat thread's output to the web view: `hub-chat` carries each room frame unchanged, `hub-chat-state` the connection state.
struct WebView(tauri::AppHandle);

impl chat::Sink for WebView {
    fn frame(&self, frame: Value) {
        let _ = self.0.emit("hub-chat", frame);
    }
    fn state(&self, state: Value) {
        let _ = self.0.emit("hub-chat-state", state);
    }
}

#[tauri::command]
pub(crate) async fn hub_chat_open(app: tauri::AppHandle, state: State<'_, Launcher>) -> Reply<()> {
    // The ticket is taken here, in arrival order, before the work waits for a worker thread.
    let ticket = state.hub.chat_ticket();
    run(state.hub.clone(), move |hub| hub.chat_open(ticket, std::sync::Arc::new(WebView(app)))).await
}

#[tauri::command]
pub(crate) async fn hub_chat_close(state: State<'_, Launcher>) -> Reply<()> {
    state.hub.chat_cancel();
    run(state.hub.clone(), Hub::chat_close).await
}

#[tauri::command]
pub(crate) async fn hub_chat_send(state: State<'_, Launcher>, text: String) -> Reply<()> {
    run(state.hub.clone(), move |hub| hub.chat_send(&text)).await
}

#[tauri::command]
pub(crate) async fn hub_chat_report(state: State<'_, Launcher>, id: String) -> Reply<()> {
    run(state.hub.clone(), move |hub| hub.chat_report(&id)).await
}

#[tauri::command]
pub(crate) async fn hub_chat_mod(state: State<'_, Launcher>, frame: Value) -> Reply<()> {
    run(state.hub.clone(), move |hub| hub.chat_mod(frame)).await
}

#[tauri::command]
pub(crate) async fn hub_export_key(state: State<'_, Launcher>, path: String) -> Reply<()> {
    run(state.hub.clone(), move |hub| hub.export_key(Path::new(&path))).await
}

#[tauri::command]
pub(crate) async fn hub_import_key(state: State<'_, Launcher>, path: String) -> Reply<HubStatus> {
    run(state.hub.clone(), move |hub| hub.import_key(Path::new(&path))).await
}

#[tauri::command]
pub(crate) async fn hub_start_over(state: State<'_, Launcher>) -> Reply<HubStatus> {
    run(state.hub.clone(), Hub::start_over).await
}

#[tauri::command]
pub(crate) async fn hub_copy_id(state: State<'_, Launcher>) -> Reply<String> {
    run(state.hub.clone(), Hub::copy_id).await
}

#[tauri::command]
pub(crate) async fn hub_mod_reports(state: State<'_, Launcher>) -> Reply<Value> {
    run(state.hub.clone(), Hub::mod_reports).await
}

#[tauri::command]
pub(crate) async fn hub_mod_close_report(state: State<'_, Launcher>, id: i64) -> Reply<()> {
    run(state.hub.clone(), move |hub| hub.mod_close_report(id)).await
}

#[tauri::command]
pub(crate) async fn hub_mod_hide_run(state: State<'_, Launcher>, id: i64, hidden: bool) -> Reply<()> {
    run(state.hub.clone(), move |hub| hub.mod_hide_run(id, hidden)).await
}

#[tauri::command]
pub(crate) async fn hub_request_name(state: State<'_, Launcher>, name: String) -> Reply<Value> {
    run(state.hub.clone(), move |hub| hub.request_name(&name)).await
}

#[tauri::command]
pub(crate) async fn hub_mod_name_requests(state: State<'_, Launcher>) -> Reply<Value> {
    run(state.hub.clone(), Hub::mod_name_requests).await
}

#[tauri::command]
pub(crate) async fn hub_mod_name_approve(state: State<'_, Launcher>, id: i64, name: String) -> Reply<Value> {
    run(state.hub.clone(), move |hub| hub.mod_name_approve(id, &name)).await
}

#[tauri::command]
pub(crate) async fn hub_mod_name_decline(state: State<'_, Launcher>, id: i64, name: String) -> Reply<Value> {
    run(state.hub.clone(), move |hub| hub.mod_name_decline(id, &name)).await
}

#[tauri::command]
pub(crate) async fn hub_mod_set_name(state: State<'_, Launcher>, key: String, name: String) -> Reply<Value> {
    run(state.hub.clone(), move |hub| hub.mod_set_name(&key, &name)).await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::stub::{Recorded, Stub};
    use super::*;

    fn err<T: std::fmt::Debug>(outcome: Outcome<T>) -> HubError {
        outcome.unwrap_err()
    }

    fn none() -> Option<HardwareFields> {
        None
    }

    fn some_hardware() -> Option<HardwareFields> {
        serde_json::from_value(json!({
            "gpu": "NVIDIA GeForce RTX\u{2122} 5070", "gpuVendor": "nvidia", "vramMb": 12288,
            "cpu": "AMD Ryzen 9 7950X", "logicalCores": 32, "ramGb": 64, "os": "Windows 11 26100",
        }))
        .ok()
    }

    /// A hub that knows everyone.
    fn answer(request: &Recorded, count: usize) -> (u16, String) {
        let body = match request.path.as_str() {
            "/v1/join" => json!({"name": "QuietFalcon-417"}),
            "/v1/challenge" => json!({"challenge": "1.abc"}),
            "/v1/session" => json!({"token": format!("t{count}"), "expires": 1, "name": "QuietFalcon-417", "moderator": false, "banned": false}),
            _ => json!({"ok": true}),
        };
        (200, body.to_string())
    }

    fn hub_at(base: &Path, stub: &Stub) -> Hub {
        Hub::with(base.to_path_buf(), Some(stub.url.clone()), none)
    }

    fn joined(base: &Path, stub: &Stub) -> Hub {
        let hub = hub_at(base, stub);
        hub.join().unwrap();
        hub
    }

    #[test]
    fn only_an_https_address_counts() {
        assert!(!accepts(None));
        assert!(!accepts(Some("")));
        assert!(!accepts(Some("https://")));
        assert!(!accepts(Some("http://hub.example")));
        assert!(accepts(Some("https://hub.example")));
        assert_eq!(available(), accepts(HUB_URL));
    }

    #[test]
    fn not_joined_makes_no_request() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = hub_at(temp.path(), &stub);
        let status = hub.status();
        assert!(status.available);
        assert_eq!(status.joined, Joined::No);
        assert_eq!(err(hub.open()), HubError::NotJoined);
        assert_eq!(err(hub.post_run("run-k3Xq9Z")), HubError::NotJoined);
        assert_eq!(err(hub.delete_run(1)), HubError::NotJoined);
        assert_eq!(err(hub.rename()), HubError::NotJoined);
        assert_eq!(err(hub.delete_account()), HubError::NotJoined);
        assert_eq!(err(hub.mod_reports()), HubError::NotJoined);
        assert_eq!(err(hub.mod_close_report(1)), HubError::NotJoined);
        assert_eq!(err(hub.mod_hide_run(1, true)), HubError::NotJoined);
        assert_eq!(err(hub.copy_id()), HubError::NotJoined);
        assert_eq!(hub.set_sharing(true, true, true).map(|s| s.joined), Ok(Joined::No));
        assert!(stub.requests().is_empty());
        assert!(!temp.path().join(identity::FILE).exists());
    }

    #[test]
    fn public_reads_work_with_no_key_and_send_no_authorization() {
        let missing = tempfile::tempdir().unwrap();
        let unreadable = tempfile::tempdir().unwrap();
        std::fs::write(unreadable.path().join(identity::FILE), "{not json").unwrap();
        for base in [missing.path(), unreadable.path()] {
            let stub = Stub::start(answer);
            let hub = hub_at(base, &stub);
            hub.runs(&RunsQuery { track: Some("atlantic".into()), ..RunsQuery::default() }).unwrap();
            hub.leaderboard("groups", None).unwrap();
            hub.leaderboard("fastest", Some("g")).unwrap();
            // A profile needs sign-in: refused here, nothing sent.
            assert_eq!(err(hub.profile("QuietFalcon-417")), if base == missing.path() { HubError::NotJoined } else { HubError::Unreadable });
            assert_eq!(stub.requests().len(), 3);
            for request in stub.requests() {
                assert_eq!(request.method, "GET");
                assert_eq!(request.authorization, None, "{}", request.path);
            }
        }
        assert!(!missing.path().join(identity::FILE).exists());
        // A build without a hub address still makes no call.
        let stub = Stub::start(answer);
        let none_hub = Hub::with(missing.path().to_path_buf(), None, none);
        assert_eq!(err(none_hub.runs(&RunsQuery::default())), HubError::Unavailable);
        assert_eq!(err(none_hub.leaderboard("groups", None)), HubError::Unavailable);
        assert_eq!(err(none_hub.profile("QuietFalcon-417")), HubError::Unavailable);
        assert!(stub.requests().is_empty());
    }

    #[test]
    fn join_creates_key_then_signs_in() {
        use base64::Engine;
        use ed25519_dalek::{Signature, Verifier, VerifyingKey};
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;

        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = hub_at(temp.path(), &stub);
        let status = hub.join().unwrap();
        assert_eq!(status.joined, Joined::Yes);
        assert_eq!(status.name.as_deref(), Some("QuietFalcon-417"));
        assert_eq!(stub.lines(), ["POST /v1/join", "POST /v1/challenge", "POST /v1/session"]);

        let requests = stub.requests();
        let key = serde_json::from_str::<Value>(&requests[0].body).unwrap()["publicKey"].as_str().unwrap().to_owned();
        assert_eq!(hub.copy_id().unwrap(), key);
        // The session request proves the key by signing the challenge.
        let session: Value = serde_json::from_str(&requests[2].body).unwrap();
        assert_eq!(session["publicKey"], key.as_str());
        let public = VerifyingKey::from_bytes(&b64.decode(&key).unwrap().try_into().unwrap()).unwrap();
        let signature = Signature::from_bytes(&b64.decode(session["signature"].as_str().unwrap()).unwrap().try_into().unwrap());
        public.verify(b"larprtx-hub-signin\n1.abc", &signature).unwrap();
        // The next status needs no network and knows the name.
        assert_eq!(hub.status().name.as_deref(), Some("QuietFalcon-417"));
        let fresh = hub_at(temp.path(), &stub);
        assert_eq!(fresh.status().name.as_deref(), Some("QuietFalcon-417"));
        assert_eq!(stub.requests().len(), 3);
    }

    #[test]
    fn a_double_click_on_join_sends_one_join() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = std::sync::Arc::new(hub_at(temp.path(), &stub));
        let gate = std::sync::Arc::new(std::sync::Barrier::new(2));
        let threads: Vec<_> = (0..2)
            .map(|_| {
                let (hub, gate) = (hub.clone(), gate.clone());
                std::thread::spawn(move || {
                    gate.wait();
                    hub.join()
                })
            })
            .collect();
        for thread in threads {
            assert_eq!(thread.join().unwrap().unwrap().joined, Joined::Yes);
        }
        let joins = stub.lines().iter().filter(|line| *line == "POST /v1/join").count();
        assert_eq!(joins, 1, "{:?}", stub.lines());
    }

    #[test]
    fn a_join_that_fails_leaves_no_key_behind() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(|_, _| (503, json!({"ok": false, "busy": true}).to_string()));
        let hub = hub_at(temp.path(), &stub);
        assert_eq!(hub.join(), Err(HubError::Busy));
        assert_eq!(hub.status().joined, Joined::No);
        assert!(!temp.path().join(identity::FILE).exists());
        assert!(!local::load(temp.path()).join_unconfirmed);
    }

    #[test]
    fn an_offline_join_keeps_the_key_and_the_next_join_asks_again() {
        let temp = tempfile::tempdir().unwrap();
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let dead = format!("http://{}", closed.local_addr().unwrap());
        drop(closed);
        let offline = Hub::with(temp.path().to_path_buf(), Some(dead), none);
        assert_eq!(offline.join(), Err(HubError::Offline));
        assert_eq!(offline.status().joined, Joined::Yes);
        assert!(local::load(temp.path()).join_unconfirmed);
        let key = offline.copy_id().unwrap();

        // The hub did get the first request: it now answers 409 exists.
        let stub = Stub::start(|request, count| {
            if request.path == "/v1/join" {
                return (409, json!({"ok": false, "reason": "exists"}).to_string());
            }
            answer(request, count)
        });
        let hub = hub_at(temp.path(), &stub);
        let status = hub.join().unwrap();
        assert_eq!(status.joined, Joined::Yes);
        assert_eq!(stub.lines(), ["POST /v1/join", "POST /v1/challenge", "POST /v1/session"]);
        assert_eq!(hub.copy_id().unwrap(), key);
        assert!(!local::load(temp.path()).join_unconfirmed);
        // Confirmed: a further join only signs in.
        hub.join().unwrap();
        assert_eq!(stub.requests().iter().filter(|r| r.path == "/v1/join").count(), 1);
    }

    fn unconfirmed_hub(base: &Path, reply: (u16, &'static str)) -> (Stub, Hub) {
        identity::create(base).unwrap();
        local::save(base, &local::Local { join_unconfirmed: true, ..local::Local::default() }).unwrap();
        let stub = Stub::start(move |request, count| {
            if request.path == "/v1/join" {
                return (reply.0, reply.1.to_owned());
            }
            answer(request, count)
        });
        let hub = hub_at(base, &stub);
        (stub, hub)
    }

    #[test]
    fn a_409_with_another_reason_while_unconfirmed_is_a_refusal() {
        let temp = tempfile::tempdir().unwrap();
        let (stub, hub) = unconfirmed_hub(temp.path(), (409, r#"{"ok":false,"reason":"other"}"#));
        assert_eq!(err(hub.join()), HubError::Refused { status: 409, reason: Some("other".into()), next_day: None });
        assert_eq!(stub.lines(), ["POST /v1/join"]);
        // Still unconfirmed, key kept: it was not made by this attempt.
        assert!(local::load(temp.path()).join_unconfirmed);
        assert_eq!(hub.status().joined, Joined::Yes);
    }

    #[test]
    fn a_409_exists_on_a_fresh_key_is_a_refusal_and_leaves_no_key() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(|request, count| {
            if request.path == "/v1/join" {
                return (409, r#"{"ok":false,"reason":"exists"}"#.to_owned());
            }
            answer(request, count)
        });
        let hub = hub_at(temp.path(), &stub);
        assert_eq!(err(hub.join()), HubError::Refused { status: 409, reason: Some("exists".into()), next_day: None });
        assert_eq!(stub.lines(), ["POST /v1/join"]);
        assert!(!temp.path().join(identity::FILE).exists());
        assert!(!local::load(temp.path()).join_unconfirmed);
    }

    #[test]
    fn delete_and_import_clear_the_unconfirmed_flag() {
        let temp = tempfile::tempdir().unwrap();
        let (_stub, hub) = unconfirmed_hub(temp.path(), (200, r#"{"name":"QuietFalcon-417"}"#));
        let backup = temp.path().join("backup.json");
        hub.export_key(&backup).unwrap();
        hub.import_key(&backup).unwrap();
        assert!(!local::load(temp.path()).join_unconfirmed);
        // After an import a 409 is no longer swallowed by a stale flag.
        local::save(temp.path(), &local::Local { join_unconfirmed: true, ..local::Local::default() }).unwrap();
        hub.delete_account().unwrap();
        assert!(!local::load(temp.path()).join_unconfirmed);
        assert!(!temp.path().join(identity::FILE).exists());
    }

    #[test]
    fn an_unreadable_key_is_never_replaced_by_join() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join(identity::FILE), "{not json").unwrap();
        let stub = Stub::start(answer);
        let hub = hub_at(temp.path(), &stub);
        assert_eq!(hub.status().joined, Joined::Unreadable);
        assert_eq!(hub.join(), Err(HubError::Unreadable));
        assert!(stub.requests().is_empty());
        assert_eq!(std::fs::read_to_string(temp.path().join(identity::FILE)).unwrap(), "{not json");
    }

    fn profile_puts(stub: &Stub) -> Vec<Value> {
        stub.requests()
            .iter()
            .filter(|r| r.method == "PUT" && r.path == "/v1/me/profile")
            .map(|r| serde_json::from_str(&r.body).unwrap())
            .collect()
    }

    fn write_playtime(base: &Path, seconds: u64) {
        let record = json!({"version": 1, "totalSeconds": seconds, "lastSessionSeconds": 0});
        std::fs::write(base.join("playtime.json"), record.to_string()).unwrap();
    }

    #[test]
    fn playtime_is_sent_once_a_day_and_only_when_shared() {
        let temp = tempfile::tempdir().unwrap();
        write_playtime(temp.path(), 3 * 3600 + 1800);
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        // (sharing sends it under the real date)
        let today = local::utc_today();

        // Not shared: opening the hub sends no profile at all.
        hub.open_on(&today).unwrap();
        assert!(profile_puts(&stub).is_empty());

        // Sharing it sends it right away, whole hours.
        hub.set_sharing(false, true, false).unwrap();
        let puts = profile_puts(&stub);
        assert_eq!(puts, [json!({"hardware": null, "playtimeHours": 3, "showRuns": false})]);

        // Opening again the same UTC day sends nothing more.
        hub.open_on(&today).unwrap();
        hub.open_on(&today).unwrap();
        assert_eq!(profile_puts(&stub).len(), 1);

        // The next day it is sent once more, then not again.
        write_playtime(temp.path(), 5 * 3600);
        hub.open_on("2999-01-01").unwrap();
        hub.open_on("2999-01-01").unwrap();
        let puts = profile_puts(&stub);
        assert_eq!(puts.len(), 2);
        assert_eq!(puts[1]["playtimeHours"], 5);

        // Turning it off removes it on the server (null) and stops the daily send.
        hub.set_sharing(false, false, false).unwrap();
        assert_eq!(profile_puts(&stub)[2]["playtimeHours"], Value::Null);
        hub.open_on("2999-01-02").unwrap();
        assert_eq!(profile_puts(&stub).len(), 3);
    }

    #[test]
    fn hardware_is_sent_cleaned_and_only_when_shared() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = Hub::with(temp.path().to_path_buf(), Some(stub.url.clone()), some_hardware);
        hub.join().unwrap();
        hub.set_sharing(true, false, true).unwrap();
        hub.set_sharing(false, false, true).unwrap();
        let puts = profile_puts(&stub);
        assert_eq!(puts[0]["hardware"]["gpu"], "NVIDIA GeForce RTX 5070");
        assert_eq!(puts[0]["hardware"]["gpuVendor"], "nvidia");
        assert_eq!(puts[0]["showRuns"], true);
        assert_eq!(puts[1]["hardware"], Value::Null);
    }

    #[test]
    fn a_sharing_change_that_could_not_be_sent_is_sent_on_open() {
        let temp = tempfile::tempdir().unwrap();
        let down = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let flag = down.clone();
        let stub = Stub::start(move |request, count| {
            if request.method == "PUT" && flag.load(std::sync::atomic::Ordering::SeqCst) {
                return (503, json!({"ok": false, "busy": true}).to_string());
            }
            answer(request, count)
        });
        let hub = joined(temp.path(), &stub);
        assert_eq!(hub.set_sharing(false, false, true).map(|_| ()), Err(HubError::Busy));
        assert!(local::load(temp.path()).share_runs);
        down.store(false, std::sync::atomic::Ordering::SeqCst);
        hub.open_on("2026-12-28").unwrap();
        let puts = profile_puts(&stub);
        assert_eq!(puts.len(), 2);
        assert_eq!(puts[1]["showRuns"], true);
        hub.open_on("2026-12-28").unwrap();
        assert_eq!(profile_puts(&stub).len(), 2);
    }

    #[test]
    fn unpostable_run_is_refused_locally() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        let before = stub.requests().len();
        let entry = run_post::tests::saved(temp.path(), |meta| meta["warmed"] = json!(false));
        let error = hub.post_run(&entry.id).unwrap_err();
        assert!(matches!(error, HubError::Local { .. }), "{error:?}");
        assert!(hub.post_run("no-such-run").is_err());
        assert_eq!(stub.requests().len(), before);
    }

    #[test]
    fn a_postable_run_is_posted_and_a_repeat_says_already_posted() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(|request, count| {
            if request.path == "/v1/runs" && request.method == "POST" {
                return if count < 4 { (200, json!({"ok": true}).to_string()) } else { (409, json!({"ok": false, "reason": "posted"}).to_string()) };
            }
            answer(request, count)
        });
        let hub = joined(temp.path(), &stub);
        let entry = run_post::tests::saved(temp.path(), |_| {});
        hub.post_run(&entry.id).unwrap();
        let sent = stub.requests().into_iter().find(|r| r.path == "/v1/runs").unwrap();
        let mut body: Value = serde_json::from_str(&sent.body).unwrap();
        assert_eq!(body, run_post::build(&entry).unwrap());
        assert!(body["settings"].get("vsync").is_none());
        body["x"] = Value::Null;
        let error = hub.post_run(&entry.id).unwrap_err();
        assert_eq!(error, HubError::Refused { status: 409, reason: Some("posted".into()), next_day: None });
        assert_eq!(error.to_string(), "This was already posted.");
    }

    #[test]
    fn rename_delete_and_paths_use_the_workers_routes() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(|request, count| {
            if request.path == "/v1/me/rename" {
                return (200, json!({"name": "BraveOtter-102"}).to_string());
            }
            answer(request, count)
        });
        let hub = joined(temp.path(), &stub);
        assert_eq!(hub.rename().unwrap().name.as_deref(), Some("BraveOtter-102"));
        assert_eq!(hub.status().name.as_deref(), Some("BraveOtter-102"));
        hub.profile("BraveOtter-102").unwrap();
        assert!(hub.profile("../x").is_err());
        hub.runs(&RunsQuery { track: Some("atlantic".into()), gpu: Some("RTX 5070 & co".into()), sort: Some("fps".into()), page: Some(2), ..RunsQuery::default() }).unwrap();
        hub.delete_run(42).unwrap();
        hub.leaderboard("fastest", Some("a|b c")).unwrap();
        assert!(hub.leaderboard("other", None).is_err());
        assert!(hub.leaderboard("fastest", None).is_err());
        hub.mod_reports().unwrap();
        hub.mod_close_report(7).unwrap();
        hub.mod_hide_run(9, true).unwrap();
        let lines = stub.lines();
        for expected in [
            "POST /v1/me/rename",
            "GET /v1/profile/BraveOtter-102",
            "GET /v1/runs?track=atlantic&gpu=RTX+5070+%26+co&sort=fps&page=2",
            "DELETE /v1/runs/42",
            "GET /v1/leaderboards/fastest?group=a%7Cb+c",
            "GET /v1/mod/reports",
            "POST /v1/mod/reports/7/close",
            "POST /v1/mod/runs/9/hide",
        ] {
            assert!(lines.iter().any(|line| line == expected), "{expected} in {lines:?}");
        }
        let hide = stub.requests().into_iter().find(|r| r.path.ends_with("/hide")).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&hide.body).unwrap(), json!({"hidden": true}));
    }

    #[test]
    fn custom_name_commands_use_the_workers_routes() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(|request, count| match request.path.as_str() {
            "/v1/me/name-request" => (200, json!({"nameRequest": {"name": "Lamp", "status": "open", "day": "2026-12-28"}}).to_string()),
            "/v1/mod/names" => (200, json!({"requests": []}).to_string()),
            "/v1/mod/names/5/approve" => (200, json!({"name": "Lamp"}).to_string()),
            "/v1/mod/name" => (200, json!({"name": "Cixx"}).to_string()),
            _ => answer(request, count),
        });
        let hub = joined(temp.path(), &stub);
        assert_eq!(hub.request_name("Lamp").unwrap()["nameRequest"]["status"], "open");
        assert_eq!(hub.mod_name_requests().unwrap(), json!({"requests": []}));
        assert_eq!(hub.mod_name_approve(5, "Lamp").unwrap(), json!({"name": "Lamp"}));
        hub.mod_name_decline(6, "Torch").unwrap();
        assert!(hub.mod_name_approve(-1, "Lamp").is_err());
        // Someone else's name: this launcher's own name stays.
        hub.mod_set_name("someone-else", "Cixx").unwrap();
        assert_eq!(hub.status().name.as_deref(), Some("QuietFalcon-417"));
        // The moderator's own key: the name shown here follows at once.
        let own = hub.copy_id().unwrap();
        assert_eq!(hub.mod_set_name(&own, "Cixx").unwrap(), json!({"name": "Cixx"}));
        assert_eq!(hub.status().name.as_deref(), Some("Cixx"));
        // A custom name with an underscore opens a profile like any other.
        hub.profile("cixx_99").unwrap();

        let lines = stub.lines();
        for expected in [
            "POST /v1/me/name-request",
            "GET /v1/mod/names",
            "POST /v1/mod/names/5/approve",
            "POST /v1/mod/names/6/decline",
            "POST /v1/mod/name",
            "GET /v1/profile/cixx_99",
        ] {
            assert!(lines.iter().any(|line| line == expected), "{expected} in {lines:?}");
        }
        let bodies: Vec<Value> = stub.requests().iter().filter(|r| r.path == "/v1/mod/name" || r.path == "/v1/me/name-request" || r.path.starts_with("/v1/mod/names/"))
            .map(|r| serde_json::from_str(&r.body).unwrap()).collect();
        assert_eq!(bodies, vec![json!({"name": "Lamp"}), json!({"name": "Lamp"}), json!({"name": "Torch"}), json!({"key": "someone-else", "name": "Cixx"}), json!({"key": own, "name": "Cixx"})]);
        assert!(stub.requests().iter().filter(|r| r.path.starts_with("/v1/mod/") || r.path == "/v1/me/name-request").all(|r| r.authorization.is_some()));
    }

    #[test]
    fn custom_name_refusals_keep_the_hubs_reason() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(|request, count| match request.path.as_str() {
            "/v1/me/name-request" if request.body.contains("Taken") => (409, r#"{"ok":false,"reason":"taken"}"#.into()),
            "/v1/me/name-request" => (429, r#"{"ok":false,"reason":"wait","nextDay":"2026-12-29"}"#.into()),
            _ => answer(request, count),
        });
        let hub = joined(temp.path(), &stub);
        let taken = err(hub.request_name("Taken"));
        assert_eq!(taken, HubError::Refused { status: 409, reason: Some("taken".into()), next_day: None });
        assert_eq!(serde_json::to_value(&taken).unwrap(), json!({"kind": "refused", "status": 409, "reason": "taken"}));
        let wait = err(hub.request_name("Later"));
        assert_eq!(serde_json::to_value(&wait).unwrap(), json!({"kind": "refused", "status": 429, "reason": "wait", "nextDay": "2026-12-29"}));
    }

    /// A hub whose account for this key is gone (deleted on another PC, or the database reset) until a join arrives.
    fn forgetful_hub(join_reply: (u16, &'static str)) -> (Stub, std::sync::Arc<std::sync::atomic::AtomicBool>) {
        let rejoined = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = rejoined.clone();
        let stub = Stub::start(move |request, count| match request.path.as_str() {
            "/v1/join" => {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
                (join_reply.0, join_reply.1.to_owned())
            }
            "/v1/session" if !flag.load(std::sync::atomic::Ordering::SeqCst) => (401, json!({"ok": false, "reason": "unknown"}).to_string()),
            _ => answer(request, count),
        });
        (stub, rejoined)
    }

    #[test]
    fn a_key_whose_account_is_gone_joins_again_with_the_same_key() {
        for join_reply in [(200, r#"{"name":"QuietFalcon-417"}"#), (409, r#"{"ok":false,"reason":"exists"}"#)] {
            let temp = tempfile::tempdir().unwrap();
            identity::create(temp.path()).unwrap();
            let (stub, _) = forgetful_hub(join_reply);
            let hub = hub_at(temp.path(), &stub);
            let key = hub.copy_id().unwrap();
            // Opening says gone, not "signed out": there is nothing to sign in to.
            assert_eq!(err(hub.open()), HubError::Gone);
            assert_eq!(hub.status().joined, Joined::Yes);
            // Join again sends the join for the same key, then signs in.
            let status = hub.join().unwrap();
            assert_eq!(status.joined, Joined::Yes);
            assert_eq!(status.name.as_deref(), Some("QuietFalcon-417"));
            assert_eq!(hub.copy_id().unwrap(), key);
            let joins: Vec<_> = stub.requests().into_iter().filter(|r| r.path == "/v1/join").collect();
            assert_eq!(joins.len(), 1, "{:?}", stub.lines());
            assert_eq!(serde_json::from_str::<Value>(&joins[0].body).unwrap(), json!({"publicKey": key}));
            assert!(!local::load(temp.path()).join_unconfirmed);
            hub.open().unwrap();
        }
    }

    #[test]
    fn deleting_an_account_that_is_already_gone_forgets_the_key_here() {
        let temp = tempfile::tempdir().unwrap();
        identity::create(temp.path()).unwrap();
        local::save(temp.path(), &local::Local { share_runs: true, ..local::Local::default() }).unwrap();
        let (stub, _) = forgetful_hub((500, r#"{"ok":false}"#));
        let hub = hub_at(temp.path(), &stub);
        hub.delete_account().unwrap();
        assert!(!temp.path().join(identity::FILE).exists());
        assert!(!temp.path().join(local::FILE).exists());
        assert_eq!(hub.status().joined, Joined::No);
        assert!(!stub.lines().contains(&"POST /v1/join".to_owned()));
    }

    #[test]
    fn opening_still_works_when_the_profile_send_fails_and_says_it_is_pending() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(|request, count| {
            if request.method == "PUT" {
                return (503, json!({"ok": false, "busy": true}).to_string());
            }
            answer(request, count)
        });
        let hub = joined(temp.path(), &stub);
        assert_eq!(hub.set_sharing(false, false, true).map(|_| ()), Err(HubError::Busy));
        let status = hub.open_on("2026-12-28").unwrap();
        assert_eq!(status.name.as_deref(), Some("QuietFalcon-417"));
        assert!(status.sharing_pending);
        assert!(local::load(temp.path()).pending, "the change is sent again next time");
        assert_eq!(serde_json::to_value(&status).unwrap()["sharingPending"], true);
    }

    #[test]
    fn the_profile_never_carries_the_driver_or_the_core_count() {
        fn with_driver() -> Option<HardwareFields> {
            serde_json::from_value(json!({
                "gpu": "NVIDIA GeForce RTX 5070", "gpuVendor": "nvidia", "vramMb": 12288, "driver": "576.80",
                "cpu": "AMD Ryzen 9 7950X", "logicalCores": 32, "ramGb": 64, "os": "Windows 11 26100",
            }))
            .ok()
        }
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = Hub::with(temp.path().to_path_buf(), Some(stub.url.clone()), with_driver);
        hub.join().unwrap();
        hub.set_sharing(true, false, false).unwrap();
        assert_eq!(
            profile_puts(&stub)[0]["hardware"],
            json!({"gpu": "NVIDIA GeForce RTX 5070", "gpuVendor": "nvidia", "vramMb": 12288, "cpu": "AMD Ryzen 9 7950X", "ramGb": 64, "os": "Windows 11 26100"})
        );
    }

    #[test]
    fn known_local_failures_have_their_own_codes() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        let not_a_backup = temp.path().join("notes.json");
        std::fs::write(&not_a_backup, r#"{"hello": 1}"#).unwrap();
        assert_eq!(err(hub.import_key(&not_a_backup)), HubError::Local { reason: "notBackup".into() });
        let entry = run_post::tests::saved(temp.path(), |meta| meta["warmed"] = json!(false));
        assert_eq!(err(hub.post_run(&entry.id)), HubError::Local { reason: "unpostable".into() });
        assert_eq!(err(hub.post_run("run-gone00")), HubError::Local { reason: "unpostable".into() });
    }

    #[test]
    fn deleting_the_account_forgets_the_key_and_local_state() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        hub.set_sharing(false, false, true).unwrap();
        hub.delete_account().unwrap();
        assert!(stub.lines().contains(&"DELETE /v1/me".to_owned()));
        assert!(!temp.path().join(identity::FILE).exists());
        assert!(!temp.path().join(local::FILE).exists());
        assert_eq!(hub.status().joined, Joined::No);
    }

    #[test]
    fn status_carries_the_saved_sharing_and_the_unconfirmed_join() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = hub_at(temp.path(), &stub);
        let fresh = hub.status();
        assert_eq!(fresh.sharing, Sharing::default());
        assert!(!fresh.join_unconfirmed);
        let json = serde_json::to_value(&fresh).unwrap();
        assert_eq!(json["sharing"], json!({"hardware": false, "playtime": false, "runs": false}));
        assert_eq!(json["joinUnconfirmed"], false);
        let hub = joined(temp.path(), &stub);
        let shared = hub.set_sharing(true, false, true).unwrap();
        assert_eq!(shared.sharing, Sharing { hardware: true, playtime: false, runs: true });
        assert_eq!(hub_at(temp.path(), &stub).status().sharing, shared.sharing);
        hub.set_join_unconfirmed(true);
        assert!(hub.status().join_unconfirmed);
    }

    #[test]
    fn start_over_only_replaces_an_unreadable_key() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        assert!(matches!(hub.start_over(), Err(HubError::Local { .. })));
        assert!(temp.path().join(identity::FILE).exists());
        std::fs::write(temp.path().join(identity::FILE), "{not json").unwrap();
        assert_eq!(hub.status().joined, Joined::Unreadable);
        assert_eq!(hub.start_over().map(|s| s.joined), Ok(Joined::No));
        assert!(!temp.path().join(identity::FILE).exists());
        // Moved aside, not deleted: a read error that passes (an antivirus lock) loses nothing.
        let aside = temp.path().join(format!("{}.unreadable-1", identity::FILE));
        assert_eq!(std::fs::read_to_string(&aside).unwrap(), "{not json");
        std::fs::write(temp.path().join(identity::FILE), "{again").unwrap();
        hub.start_over().unwrap();
        assert_eq!(std::fs::read_to_string(&aside).unwrap(), "{not json");
        assert_eq!(std::fs::read_to_string(temp.path().join(format!("{}.unreadable-2", identity::FILE))).unwrap(), "{again");
    }

    #[test]
    fn a_failed_delete_keeps_the_key() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(|request, count| {
            if request.method == "DELETE" {
                return (503, json!({"ok": false, "busy": true}).to_string());
            }
            answer(request, count)
        });
        let hub = joined(temp.path(), &stub);
        assert_eq!(hub.delete_account(), Err(HubError::Busy));
        assert!(temp.path().join(identity::FILE).exists());
        assert_eq!(hub.status().joined, Joined::Yes);
    }

    #[test]
    fn export_then_import_keeps_the_same_account_id() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        let id = hub.copy_id().unwrap();
        let backup = temp.path().join("backup.json");
        hub.export_key(&backup).unwrap();
        hub.delete_account().unwrap();
        let status = hub.import_key(&backup).unwrap();
        assert_eq!(status.joined, Joined::Yes);
        assert_eq!(hub.copy_id().unwrap(), id);
    }

    #[test]
    fn no_command_runs_without_a_hub_address() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hubs = [
            Hub::with(temp.path().to_path_buf(), None, none),
            // The real constructor in a build without LARPRTX_HUB_URL.
            Hub::new(temp.path().to_path_buf()),
        ];
        for hub in hubs.iter().filter(|hub| hub.url.is_none()) {
            assert!(!hub.status().available);
            assert_eq!(hub.status().joined, Joined::No);
            assert_eq!(err(hub.join()), HubError::Unavailable);
            assert_eq!(err(hub.open()), HubError::Unavailable);
            assert_eq!(err(hub.set_sharing(true, true, true)), HubError::Unavailable);
            assert_eq!(err(hub.profile("QuietFalcon-417")), HubError::Unavailable);
            assert_eq!(err(hub.runs(&RunsQuery::default())), HubError::Unavailable);
            assert_eq!(err(hub.post_run("x")), HubError::Unavailable);
            assert_eq!(err(hub.delete_run(1)), HubError::Unavailable);
            assert_eq!(err(hub.leaderboard("groups", None)), HubError::Unavailable);
            assert_eq!(err(hub.rename()), HubError::Unavailable);
            assert_eq!(err(hub.delete_account()), HubError::Unavailable);
            assert_eq!(err(hub.export_key(&temp.path().join("b.json"))), HubError::Unavailable);
            assert_eq!(err(hub.import_key(&temp.path().join("b.json"))), HubError::Unavailable);
            assert_eq!(err(hub.copy_id()), HubError::Unavailable);
            assert_eq!(err(hub.mod_reports()), HubError::Unavailable);
            assert_eq!(err(hub.mod_close_report(1)), HubError::Unavailable);
            assert_eq!(err(hub.request_name("Lamp")), HubError::Unavailable);
            assert_eq!(err(hub.mod_name_requests()), HubError::Unavailable);
            assert_eq!(err(hub.mod_name_approve(1, "Lamp")), HubError::Unavailable);
            assert_eq!(err(hub.mod_name_decline(1, "Lamp")), HubError::Unavailable);
            assert_eq!(err(hub.mod_set_name("k", "Lamp")), HubError::Unavailable);
            assert_eq!(err(hub.mod_hide_run(1, false)), HubError::Unavailable);
        }
        assert!(stub.requests().is_empty());
        assert_eq!(std::fs::read_dir(temp.path()).unwrap().count(), 0);
    }
    #[test]
    fn deleting_the_account_closes_the_chat_socket() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;

        struct Quiet;
        impl chat::Sink for Quiet {
            fn frame(&self, _: Value) {}
            fn state(&self, _: Value) {}
        }
        struct Fixed;
        impl chat::Tokens for Fixed {
            fn token(&self) -> Result<String, HubError> {
                Ok("t".into())
            }
            fn renew(&self, _: &str) -> Result<String, HubError> {
                Ok("t".into())
            }
        }

        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        // A WebSocket server that notes when its client goes away.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let gone = Arc::new(AtomicBool::new(false));
        let flag = gone.clone();
        std::thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept()
                && let Ok(mut socket) = tungstenite::accept(stream)
            {
                while socket.read().is_ok() {}
                flag.store(true, Ordering::SeqCst);
            }
        });
        hub.chat.open(&address, Arc::new(Fixed), Arc::new(Quiet)).unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while hub.chat.send_text("ping").is_err() {
            assert!(std::time::Instant::now() < until, "the chat never opened");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        hub.delete_account().unwrap();
        assert!(!hub.chat.is_running());
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !gone.load(Ordering::SeqCst) {
            assert!(std::time::Instant::now() < until, "the socket stayed open");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    #[test]
    fn restoring_a_key_closes_the_chat_socket_of_the_old_account() {
        struct Quiet;
        impl chat::Sink for Quiet {
            fn frame(&self, _: Value) {}
            fn state(&self, _: Value) {}
        }
        struct Fixed;
        impl chat::Tokens for Fixed {
            fn token(&self) -> Result<String, HubError> {
                Ok("t".into())
            }
            fn renew(&self, _: &str) -> Result<String, HubError> {
                Ok("t".into())
            }
        }
        let temp = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        identity::create(other.path()).unwrap();
        let backup = other.path().join("backup.json");
        identity::export(other.path(), &backup).unwrap();
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept()
                && let Ok(mut socket) = tungstenite::accept(stream)
            {
                while socket.read().is_ok() {}
            }
        });
        hub.chat.open(&address, std::sync::Arc::new(Fixed), std::sync::Arc::new(Quiet)).unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while hub.chat.send_text("ping").is_err() {
            assert!(std::time::Instant::now() < until, "the chat never opened");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        hub.import_key(&backup).unwrap();
        assert!(!hub.chat.is_running(), "the socket would keep posting as the old account");
    }

    #[test]
    fn chat_open_needs_a_key_and_makes_no_request_without_one() {
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = hub_at(temp.path(), &stub);
        struct Quiet;
        impl chat::Sink for Quiet {
            fn frame(&self, _: Value) {}
            fn state(&self, _: Value) {}
        }
        assert_eq!(err(hub.chat_open(hub.chat_ticket(), std::sync::Arc::new(Quiet))), HubError::NotJoined);
        assert!(!hub.chat.is_running());
        assert!(stub.requests().is_empty());
        assert_eq!(hub.chat_send("hi"), Err(HubError::Offline));
    }

    #[test]
    fn a_close_that_arrives_during_the_open_leaves_no_connection() {
        struct Quiet;
        impl chat::Sink for Quiet {
            fn frame(&self, _: Value) {}
            fn state(&self, _: Value) {}
        }
        let temp = tempfile::tempdir().unwrap();
        let stub = Stub::start(answer);
        let hub = joined(temp.path(), &stub);
        let before = stub.requests().len();
        let ticket = hub.chat_ticket(); // the open command arrives...
        hub.chat_cancel(); // ...the close arrives before the open's key read finishes
        hub.chat_open(ticket, std::sync::Arc::new(Quiet)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!hub.chat.is_running());
        assert_eq!(stub.requests().len(), before, "nothing reached the server");
    }
}
