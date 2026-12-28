//! The chat socket. One background thread owns it while the Hub page is
//! open and nothing runs otherwise. Server frames reach the web view as they
//! came; this file never logs or changes a token or a message.
//!
//! The thread connects, forwards frames, and sends what the web view asks.
//! A dropped socket is retried after 2, 5, 15, 30, then every 60 seconds,
//! until `close`. A hub that answers 5xx or 429 on the upgrade is busy: the
//! thread stops and says so. A 401 signs in again once, and a second one
//! stops the thread as signed out.

use std::io::ErrorKind;
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tungstenite::client::IntoClientRequest;
use tungstenite::handshake::client::Request;
use tungstenite::protocol::WebSocketConfig;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Error, HandshakeError, Message, WebSocket};

use super::client::{Client, HubError};

/// Where the thread's output goes: the web view in the launcher, a recorder
/// in the tests.
pub(crate) trait Sink: Send + Sync + 'static {
    /// A frame the room sent, as the room sent it.
    fn frame(&self, frame: Value);
    /// `{state: 'connecting' | 'open' | 'retrying' | 'closed' | 'busy', ...}`.
    fn state(&self, state: Value);
}

/// The session token, and a new one after the server refused it.
pub(crate) trait Tokens: Send + Sync + 'static {
    fn token(&self) -> Result<String, HubError>;
    fn renew(&self, stale: &str) -> Result<String, HubError>;
}

impl Tokens for Client {
    fn token(&self) -> Result<String, HubError> {
        Client::token(self)
    }
    fn renew(&self, stale: &str) -> Result<String, HubError> {
        Client::renew(self, stale)
    }
}

/// Seconds to wait after each failed attempt (the last repeats), and how long
/// a second is. Only the tests change the unit.
#[derive(Clone, Copy)]
pub(crate) struct Timing {
    pub(crate) steps: &'static [u64],
    pub(crate) unit: Duration,
    /// How long a read waits before the thread looks at commands and deadlines.
    pub(crate) poll: Duration,
    /// A Ping goes out every this many seconds while open; nothing heard for
    /// twice as long means the socket is half-open and counts as dropped.
    pub(crate) ping_seconds: u32,
}

pub(crate) const BACKOFF: Timing = Timing { steps: &[2, 5, 15, 30, 60], unit: Duration::from_secs(1), poll: POLL, ping_seconds: 30 };

/// How long to wait on the network before looking at commands and the stop flag.
const POLL: Duration = Duration::from_millis(200);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// A connection must last this many seconds to count as working: a hub that
/// accepts and hangs up at once keeps its backoff growing.
const STABLE_SECONDS: u32 = 10;
const MAX_MESSAGE: usize = 256 * 1024;
/// Close reasons the room gives when it will not take this account back.
const FINAL_REASONS: [&str; 2] = ["banned", "deleted"];

enum Msg {
    Frame(Value),
    Stop,
}

struct Running {
    commands: Sender<Msg>,
    stop: Arc<AtomicBool>,
    /// A handle on the live socket, so `close` can break a blocked read.
    socket: Arc<Mutex<Option<TcpStream>>>,
    open: Arc<AtomicBool>,
    thread: JoinHandle<()>,
}

#[derive(Default)]
pub(crate) struct Chat {
    running: Mutex<Option<Running>>,
    /// Counts opens and closes in the order the commands arrived. An open only
    /// starts a socket if no later open or close happened since its ticket.
    generation: AtomicU64,
}

/// `https://host` becomes `wss://host/v1/chat`. Plain `http://` (to `ws://`)
/// only when `allow_plain`, which only tests pass.
fn socket_url(base: &str, allow_plain: bool) -> Option<String> {
    let base = base.trim_end_matches('/');
    let secure = base.strip_prefix("https://").filter(|rest| !rest.is_empty()).map(|rest| format!("wss://{rest}/v1/chat"));
    secure.or_else(|| allow_plain.then(|| base.strip_prefix("http://").filter(|rest| !rest.is_empty()).map(|rest| format!("ws://{rest}/v1/chat"))).flatten())
}

/// The upgrade request: the library's headers plus `Authorization`. It sends
/// no `Origin`, which the Worker refuses.
fn build_request(url: &str, token: &str) -> Result<Request, HubError> {
    let mut request = url.into_client_request().map_err(|_| HubError::Unavailable)?;
    let mut value = tungstenite::http::HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| HubError::Unavailable)?;
    value.set_sensitive(true);
    request.headers_mut().insert(tungstenite::http::header::AUTHORIZATION, value);
    Ok(request)
}

fn delay(steps: &[u64], attempt: usize) -> u64 {
    steps[attempt.min(steps.len() - 1)]
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Chat {
    #[cfg(test)]
    pub(crate) fn open(&self, base: &str, tokens: Arc<dyn Tokens>, sink: Arc<dyn Sink>) -> Result<(), HubError> {
        self.open_with(base, tokens, sink, BACKOFF, cfg!(test))
    }

    /// Takes a place in line for an open. Called as the command arrives,
    /// before any slow work, so a close that arrives later cancels it.
    pub(crate) fn ticket(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// An open that holds `ticket`: starts the thread only if nothing newer happened.
    pub(crate) fn open_ticketed(&self, ticket: u64, base: &str, tokens: Arc<dyn Tokens>, sink: Arc<dyn Sink>) -> Result<(), HubError> {
        self.launch(Some(ticket), base, tokens, sink, BACKOFF, cfg!(test))
    }

    /// Starts the thread, replacing any earlier one. It returns at once; the
    /// outcome comes as states.
    #[cfg(test)]
    pub(crate) fn open_with(&self, base: &str, tokens: Arc<dyn Tokens>, sink: Arc<dyn Sink>, timing: Timing, allow_plain: bool) -> Result<(), HubError> {
        self.launch(None, base, tokens, sink, timing, allow_plain)
    }

    fn launch(&self, ticket: Option<u64>, base: &str, tokens: Arc<dyn Tokens>, sink: Arc<dyn Sink>, timing: Timing, allow_plain: bool) -> Result<(), HubError> {
        let url = socket_url(base, allow_plain).ok_or(HubError::Unavailable)?;
        let mut running = lock(&self.running);
        // Checked under the lock, right before the thread starts: a close that
        // came after this open was asked for wins.
        match ticket {
            Some(ticket) if self.generation.load(Ordering::SeqCst) != ticket => return Ok(()),
            Some(_) => {}
            None => {
                self.generation.fetch_add(1, Ordering::SeqCst);
            }
        }
        if let Some(old) = running.take() {
            old.stop();
        }
        let (commands, inbox) = mpsc::channel();
        let (stop, socket, open) = (Arc::new(AtomicBool::new(false)), Arc::new(Mutex::new(None)), Arc::new(AtomicBool::new(false)));
        let worker = Worker { url, tokens, sink, timing, stop: stop.clone(), socket: socket.clone(), open: open.clone(), inbox };
        let thread = std::thread::Builder::new()
            .name("hub-chat".into())
            .spawn(move || worker.run())
            .map_err(|_| HubError::Local { reason: "Could not start the chat.".into() })?;
        *running = Some(Running { commands, stop, socket, open, thread });
        Ok(())
    }

    /// Stops the thread and waits for it. Harmless when nothing runs.
    pub(crate) fn close(&self) {
        self.cancel();
        if let Some(running) = lock(&self.running).take() {
            running.stop();
        }
    }

    /// Cancels opens that are still on their way, without waiting for anything.
    pub(crate) fn cancel(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(crate) fn is_running(&self) -> bool {
        lock(&self.running).as_ref().is_some_and(|running| !running.thread.is_finished())
    }

    fn send_frame(&self, frame: Value) -> Result<(), HubError> {
        let running = lock(&self.running);
        let running = running.as_ref().filter(|running| running.open.load(Ordering::SeqCst)).ok_or(HubError::Offline)?;
        running.commands.send(Msg::Frame(frame)).map_err(|_| HubError::Offline)
    }

    pub(crate) fn send_text(&self, text: &str) -> Result<(), HubError> {
        self.send_frame(json!({ "type": "send", "text": text }))
    }

    pub(crate) fn send_report(&self, id: &str) -> Result<(), HubError> {
        self.send_frame(json!({ "type": "report", "id": id }))
    }

    /// A moderator frame, sent as it is. Anything that is not `{type: 'mod'}` is refused here.
    pub(crate) fn send_mod(&self, frame: Value) -> Result<(), HubError> {
        if frame["type"] != "mod" {
            return Err(HubError::Local { reason: "Not a moderator frame.".into() });
        }
        self.send_frame(frame)
    }
}

impl Running {
    fn stop(self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = self.commands.send(Msg::Stop);
        if let Some(socket) = lock(&self.socket).as_ref() {
            let _ = socket.shutdown(std::net::Shutdown::Both);
        }
        let _ = self.thread.join();
    }
}

/// Why one attempt to connect did not give a socket.
enum Fail {
    Retry,
    Busy,
    Closed(HubError),
    Stopped,
}

enum Dial {
    Status(u16),
    Io,
    Stopped,
}

/// How a connected socket ended.
enum Ended {
    Stopped,
    Dropped,
    /// The room closed it and will not take this account back (`banned`, `deleted`).
    Final(String),
}

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

struct Worker {
    url: String,
    tokens: Arc<dyn Tokens>,
    sink: Arc<dyn Sink>,
    timing: Timing,
    stop: Arc<AtomicBool>,
    socket: Arc<Mutex<Option<TcpStream>>>,
    open: Arc<AtomicBool>,
    inbox: mpsc::Receiver<Msg>,
}

impl Worker {
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    /// Nothing is said once `close` was called.
    fn say(&self, state: Value) {
        if !self.stopped() {
            self.sink.state(state);
        }
    }

    fn run(self) {
        let mut attempt = 0;
        loop {
            if self.stopped() {
                return;
            }
            self.say(json!({ "state": "connecting" }));
            match self.connect() {
                Ok(mut socket) => {
                    self.say(json!({ "state": "open" }));
                    let since = Instant::now();
                    self.open.store(true, Ordering::SeqCst);
                    let ended = self.pump(&mut socket);
                    self.open.store(false, Ordering::SeqCst);
                    match ended {
                        Ended::Stopped => return,
                        Ended::Final(reason) => return self.say(json!({ "state": "closed", "reason": reason })),
                        Ended::Dropped => {
                            if since.elapsed() >= self.timing.unit * STABLE_SECONDS {
                                attempt = 0;
                            }
                        }
                    }
                }
                Err(Fail::Stopped) => return,
                Err(Fail::Busy) => return self.say(json!({ "state": "busy" })),
                Err(Fail::Closed(error)) => return self.say(json!({ "state": "closed", "error": error })),
                Err(Fail::Retry) => {}
            }
            let seconds = delay(self.timing.steps, attempt);
            attempt += 1;
            self.say(json!({ "state": "retrying", "retryIn": seconds }));
            if !self.wait(self.timing.unit * seconds as u32) {
                return;
            }
        }
    }

    /// Sleeps for `time`; false when `close` came first. Frames asked for
    /// while there is no socket are dropped.
    fn wait(&self, time: Duration) -> bool {
        let until = Instant::now() + time;
        loop {
            match self.inbox.recv_timeout(until.saturating_duration_since(Instant::now())) {
                Ok(Msg::Stop) | Err(RecvTimeoutError::Disconnected) => return false,
                Ok(Msg::Frame(_)) => {}
                Err(RecvTimeoutError::Timeout) => return !self.stopped(),
            }
        }
    }

    /// A token, then the upgrade. A 401 renews the token and tries once more.
    fn connect(&self) -> Result<Socket, Fail> {
        let token = self.tokens.token().map_err(Self::token_failure)?;
        match self.dial(&token) {
            Err(Dial::Status(401)) => {
                let token = self.tokens.renew(&token).map_err(Self::token_failure)?;
                self.dial(&token).map_err(Self::dial_failure)
            }
            other => other.map_err(Self::dial_failure),
        }
    }

    fn token_failure(error: HubError) -> Fail {
        match error {
            HubError::Offline => Fail::Retry,
            HubError::Busy => Fail::Busy,
            other => Fail::Closed(other),
        }
    }

    fn dial_failure(failure: Dial) -> Fail {
        match failure {
            Dial::Io => Fail::Retry,
            Dial::Stopped => Fail::Stopped,
            Dial::Status(status) if status >= 500 || status == 429 => Fail::Busy,
            Dial::Status(status) => Fail::Closed(HubError::Refused { status, reason: None, next_day: None }),
        }
    }

    fn dial(&self, token: &str) -> Result<Socket, Dial> {
        let request = build_request(&self.url, token).map_err(|_| Dial::Io)?;
        let uri = request.uri().clone();
        let port = uri.port_u16().unwrap_or(if uri.scheme_str() == Some("wss") { 443 } else { 80 });
        let host = uri.host().ok_or(Dial::Io)?;
        let stream = (host, port)
            .to_socket_addrs()
            .map_err(|_| Dial::Io)?
            .find_map(|address| TcpStream::connect_timeout(&address, CONNECT_TIMEOUT).ok())
            .ok_or(Dial::Io)?;
        let _ = stream.set_nodelay(true);
        let _ = stream.set_read_timeout(Some(CONNECT_TIMEOUT));
        let _ = stream.set_write_timeout(Some(CONNECT_TIMEOUT));
        *lock(&self.socket) = Some(stream.try_clone().map_err(|_| Dial::Io)?);
        if self.stopped() {
            return Err(Dial::Stopped);
        }
        let config = WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE));
        match tungstenite::client_tls_with_config(request, stream, Some(config), None) {
            Ok((mut socket, _)) => {
                // Set on the socket itself: a cloned handle does not carry the timeout on Windows.
                let _ = match socket.get_mut() {
                    MaybeTlsStream::Plain(stream) => stream.set_read_timeout(Some(self.timing.poll)),
                    MaybeTlsStream::Rustls(stream) => stream.get_ref().set_read_timeout(Some(self.timing.poll)),
                    _ => Ok(()),
                };
                Ok(socket)
            }
            Err(_) if self.stopped() => Err(Dial::Stopped),
            Err(HandshakeError::Failure(Error::Http(reply))) => Err(Dial::Status(reply.status().as_u16())),
            Err(_) => Err(Dial::Io),
        }
    }

    /// Forwards frames in, sends commands out, until the socket ends.
    fn pump(&self, socket: &mut Socket) -> Ended {
        let every = self.timing.unit * self.timing.ping_seconds;
        let (mut heard, mut next_ping) = (Instant::now(), Instant::now() + every);
        loop {
            // A socket can die without a word (sleep, a Wi-Fi change): ping, and give up when nothing comes back.
            if Instant::now() >= next_ping {
                if socket.send(Message::Ping(Vec::new().into())).is_err() {
                    return self.ended();
                }
                next_ping += every;
            }
            if heard.elapsed() > every * 2 {
                return self.ended();
            }
            loop {
                match self.inbox.try_recv() {
                    Ok(Msg::Frame(frame)) => {
                        if socket.send(Message::text(frame.to_string())).is_err() {
                            return self.ended();
                        }
                    }
                    Ok(Msg::Stop) | Err(TryRecvError::Disconnected) => {
                        let _ = socket.close(None);
                        let _ = socket.flush();
                        return Ended::Stopped;
                    }
                    Err(TryRecvError::Empty) => break,
                }
            }
            let read = socket.read();
            if read.is_ok() {
                heard = Instant::now();
            }
            match read {
                Ok(Message::Text(text)) => {
                    if let Ok(frame) = serde_json::from_str::<Value>(text.as_str()) {
                        self.sink.frame(frame);
                    }
                }
                Ok(Message::Close(frame)) => {
                    let _ = socket.flush();
                    let reason = frame.map(|frame| frame.reason.to_string()).unwrap_or_default();
                    return if FINAL_REASONS.contains(&reason.as_str()) { Ended::Final(reason) } else { self.ended() };
                }
                Ok(_) => {}
                Err(Error::Io(error)) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                Err(_) => return self.ended(),
            }
        }
    }

    fn ended(&self) -> Ended {
        if self.stopped() { Ended::Stopped } else { Ended::Dropped }
    }
}

#[cfg(test)]
mod tests {
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    use serde_json::{Value, json};
    use tungstenite::handshake::server::{ErrorResponse, Request, Response};
    use tungstenite::http::StatusCode;
    use tungstenite::{Message, WebSocket};

    use super::*;

    #[derive(Default)]
    struct Events {
        frames: Mutex<Vec<Value>>,
        states: Mutex<Vec<Value>>,
    }

    impl Sink for Events {
        fn frame(&self, frame: Value) {
            self.frames.lock().unwrap().push(frame);
        }
        fn state(&self, state: Value) {
            self.states.lock().unwrap().push(state);
        }
    }

    impl Events {
        fn states(&self) -> Vec<Value> {
            self.states.lock().unwrap().clone()
        }
        fn names(&self) -> Vec<String> {
            self.states().iter().map(|s| s["state"].as_str().unwrap().to_owned()).collect()
        }
        fn wait(&self, what: &str, ready: impl Fn(&Events) -> bool) {
            let until = Instant::now() + Duration::from_secs(5);
            while !ready(self) {
                assert!(Instant::now() < until, "timed out waiting for {what}; states: {:?}", self.states());
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        fn wait_state(&self, name: &str) {
            self.wait(name, |e| e.names().iter().any(|n| n == name));
        }
    }

    struct FakeTokens {
        renewals: AtomicUsize,
        failure: Option<HubError>,
    }

    impl FakeTokens {
        fn new() -> Arc<Self> {
            Arc::new(Self { renewals: AtomicUsize::new(0), failure: None })
        }
    }

    impl Tokens for FakeTokens {
        fn token(&self) -> Result<String, HubError> {
            match &self.failure {
                Some(error) => Err(error.clone()),
                None => Ok(format!("t{}", self.renewals.load(Ordering::SeqCst))),
            }
        }
        fn renew(&self, _stale: &str) -> Result<String, HubError> {
            let n = self.renewals.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(format!("t{n}"))
        }
    }

    #[derive(Clone, Debug)]
    struct Upgrade {
        path: String,
        authorization: Option<String>,
        origin: Option<String>,
    }

    /// A WebSocket server on 127.0.0.1. `refuse` answers the upgrade with a
    /// plain status instead; `serve` gets each accepted socket.
    struct Server {
        url: String,
        seen: Arc<Mutex<Vec<Upgrade>>>,
        stop: Arc<AtomicBool>,
    }

    impl Server {
        fn start(
            refuse: impl Fn(&Upgrade, usize) -> Option<u16> + Send + 'static,
            serve: impl Fn(usize, &mut WebSocket<TcpStream>) + Send + 'static,
        ) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let seen: Arc<Mutex<Vec<Upgrade>>> = Arc::default();
            let stop = Arc::new(AtomicBool::new(false));
            let (log, done) = (seen.clone(), stop.clone());
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    if done.load(Ordering::SeqCst) {
                        return;
                    }
                    let Ok(stream) = stream else { continue };
                    let n = log.lock().unwrap().len();
                    let log = log.clone();
                    let refuse = &refuse;
                    let callback = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
                        let header = |name: &str| request.headers().get(name).map(|v| v.to_str().unwrap().to_owned());
                        let upgrade = Upgrade { path: request.uri().path().to_owned(), authorization: header("authorization"), origin: header("origin") };
                        let verdict = refuse(&upgrade, n);
                        log.lock().unwrap().push(upgrade);
                        match verdict {
                            Some(status) => {
                                let mut error = ErrorResponse::new(Some(r#"{"ok":false}"#.to_owned()));
                                *error.status_mut() = StatusCode::from_u16(status).unwrap();
                                Err(error)
                            }
                            None => Ok(response),
                        }
                    };
                    if let Ok(mut socket) = tungstenite::accept_hdr(stream, callback) {
                        serve(n, &mut socket);
                    }
                }
            });
            Self { url, seen, stop }
        }

        fn upgrades(&self) -> Vec<Upgrade> {
            self.seen.lock().unwrap().clone()
        }
    }

    impl Drop for Server {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            let _ = TcpStream::connect(self.url.trim_start_matches("http://"));
        }
    }

    /// Reads frames until the client goes away; every text frame is recorded.
    fn listen(socket: &mut WebSocket<TcpStream>, got: &Mutex<Vec<Value>>) {
        while let Ok(message) = socket.read() {
            if let Message::Text(text) = message {
                got.lock().unwrap().push(serde_json::from_str(text.as_str()).unwrap());
            }
        }
    }

    const FAST: Timing = Timing { steps: &[2, 5], unit: Duration::from_millis(5), poll: Duration::from_millis(5), ping_seconds: 1000 };
    /// Pings every 10 ms, gives up after 20 ms of silence.
    const HALF_OPEN: Timing = Timing { steps: &[2], unit: Duration::from_millis(5), poll: Duration::from_millis(5), ping_seconds: 2 };

    #[test]
    fn open_sends_authorization_and_emits_frames() {
        let server = Server::start(
            |_, _| None,
            |_, socket| {
                for frame in [
                    json!({"type": "history", "messages": [], "slow": 0, "locked": false, "you": {"name": "QuietFalcon-417", "mod": false}}),
                    json!({"type": "message", "message": {"id": "a1", "name": "X", "minute": "2026-12-28T10:00", "text": "<b>hi</b>"}}),
                    json!({"type": "state", "slow": 5, "locked": true}),
                    json!({"type": "error", "code": "rate"}),
                    json!({"type": "reported", "id": "a1"}),
                    json!({"type": "deleted", "id": "a1"}),
                    json!({"type": "renamed", "from": "k", "name": "NewName-123"}),
                ] {
                    socket.send(Message::text(frame.to_string())).unwrap();
                }
                listen(socket, &Mutex::default());
            },
        );
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open(&server.url, FakeTokens::new(), events.clone()).unwrap();
        events.wait("seven frames", |e| e.frames.lock().unwrap().len() == 7);
        let frames = events.frames.lock().unwrap().clone();
        let types: Vec<_> = frames.iter().map(|f| f["type"].as_str().unwrap()).collect();
        assert_eq!(types, ["history", "message", "state", "error", "reported", "deleted", "renamed"]);
        // Forwarded as the room sent them: the text is not touched.
        assert_eq!(frames[1]["message"]["text"], "<b>hi</b>");
        assert_eq!(frames[3], json!({"type": "error", "code": "rate"}));
        assert_eq!(events.names(), ["connecting", "open"]);

        let upgrades = server.upgrades();
        assert_eq!(upgrades.len(), 1);
        assert_eq!(upgrades[0].path, "/v1/chat");
        assert_eq!(upgrades[0].authorization.as_deref(), Some("Bearer t0"));
        assert_eq!(upgrades[0].origin, None);
        chat.close();
    }

    #[test]
    fn the_handshake_request_has_authorization_and_no_origin() {
        let request = build_request("wss://hub.example/v1/chat", "secret-token").unwrap();
        assert_eq!(request.headers().get("authorization").unwrap(), "Bearer secret-token");
        assert!(request.headers().get("authorization").unwrap().is_sensitive());
        assert!(request.headers().get("origin").is_none());
        assert_eq!(request.uri().path(), "/v1/chat");
        assert!(request.headers().get("sec-websocket-key").is_some());
    }

    #[test]
    fn only_a_wss_address_in_production() {
        assert_eq!(socket_url("https://hub.example", false).as_deref(), Some("wss://hub.example/v1/chat"));
        assert_eq!(socket_url("http://hub.example", false), None);
        assert_eq!(socket_url("", false), None);
        assert_eq!(socket_url("http://127.0.0.1:9", true).as_deref(), Some("ws://127.0.0.1:9/v1/chat"));
    }

    #[test]
    fn frames_go_out_in_the_rooms_shape() {
        let got: Arc<Mutex<Vec<Value>>> = Arc::default();
        let sent = got.clone();
        let server = Server::start(|_, _| None, move |_, socket| listen(socket, &sent));
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        assert_eq!(chat.send_text("hi"), Err(HubError::Offline), "nothing is sent while closed");
        chat.open(&server.url, FakeTokens::new(), events.clone()).unwrap();
        events.wait_state("open");
        chat.send_text("hello <there>").unwrap();
        chat.send_report("a1").unwrap();
        chat.send_mod(json!({"type": "mod", "action": "mute", "key": "k", "minutes": 10})).unwrap();
        assert!(chat.send_mod(json!({"type": "send", "text": "x"})).is_err(), "only mod frames pass the mod command");
        assert!(chat.send_mod(json!("mod")).is_err());
        let until = Instant::now() + Duration::from_secs(5);
        while got.lock().unwrap().len() < 3 {
            assert!(Instant::now() < until, "got {:?} states {:?}", got.lock().unwrap(), events.states());
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            *got.lock().unwrap(),
            [
                json!({"type": "send", "text": "hello <there>"}),
                json!({"type": "report", "id": "a1"}),
                json!({"type": "mod", "action": "mute", "key": "k", "minutes": 10}),
            ]
        );
        chat.close();
    }

    #[test]
    fn reconnects_with_backoff_only_while_open() {
        let server = Server::start(|_, _| None, |_, _| {});
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open(&server.url, FakeTokens::new(), events.clone()).unwrap();
        events.wait_state("retrying");
        let retry = events.states().into_iter().find(|s| s["state"] == "retrying").unwrap();
        assert_eq!(retry, json!({"state": "retrying", "retryIn": 2}));
        let started = Instant::now();
        chat.close();
        assert!(started.elapsed() < Duration::from_secs(1), "close does not wait out the backoff");
        let attempts = server.upgrades().len();
        std::thread::sleep(Duration::from_secs(3));
        assert_eq!(server.upgrades().len(), attempts, "no connect attempt after close");
        assert!(!chat.is_running());
    }

    #[test]
    fn the_backoff_steps_up_stays_and_resets() {
        let server = Server::start(|_, _| None, |n, socket| {
            if n >= 3 {
                listen(socket, &Mutex::default());
            }
        });
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open_with(&server.url, FakeTokens::new(), events.clone(), FAST, true).unwrap();
        events.wait("a connection that stays", |e| e.names().iter().filter(|n| *n == "open").count() == 4);
        let waits: Vec<_> = events.states().iter().filter(|s| s["state"] == "retrying").map(|s| s["retryIn"].as_u64().unwrap()).collect();
        assert_eq!(waits, [2, 5, 5]);
        assert_eq!(delay(&[2, 5, 15, 30, 60], 9), 60);
        assert_eq!(delay(&[2, 5, 15, 30, 60], 0), 2);
        chat.close();
    }

    #[test]
    fn close_stops_the_thread() {
        let ended = Arc::new(AtomicBool::new(false));
        let flag = ended.clone();
        let server = Server::start(|_, _| None, move |_, socket| {
            listen(socket, &Mutex::default());
            flag.store(true, Ordering::SeqCst);
        });
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open(&server.url, FakeTokens::new(), events.clone()).unwrap();
        events.wait_state("open");
        assert!(chat.is_running());
        chat.close();
        assert!(!chat.is_running());
        let until = Instant::now() + Duration::from_secs(5);
        while !ended.load(Ordering::SeqCst) {
            assert!(Instant::now() < until, "the server never saw the socket close");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(chat.send_text("late"), Err(HubError::Offline));
        // Closing again, or never having opened, is harmless.
        chat.close();
        Chat::default().close();
    }

    #[test]
    fn opening_again_replaces_the_old_connection() {
        let server = Server::start(|_, _| None, |_, socket| listen(socket, &Mutex::default()));
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open(&server.url, FakeTokens::new(), events.clone()).unwrap();
        events.wait_state("open");
        chat.open(&server.url, FakeTokens::new(), events.clone()).unwrap();
        events.wait("a second open", |e| e.names().iter().filter(|n| *n == "open").count() == 2);
        chat.close();
        assert_eq!(server.upgrades().len(), 2);
    }

    #[test]
    fn an_expired_token_signs_in_again_once() {
        let server = Server::start(|upgrade, _| (upgrade.authorization.as_deref() == Some("Bearer t0")).then_some(401), |_, socket| {
            listen(socket, &Mutex::default());
        });
        let tokens = FakeTokens::new();
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open(&server.url, tokens.clone(), events.clone()).unwrap();
        events.wait_state("open");
        assert_eq!(tokens.renewals.load(Ordering::SeqCst), 1);
        let auth: Vec<_> = server.upgrades().into_iter().map(|u| u.authorization.unwrap()).collect();
        assert_eq!(auth, ["Bearer t0", "Bearer t1"]);
        assert_eq!(events.names(), ["connecting", "open"]);
        chat.close();
    }

    #[test]
    fn a_second_401_is_signed_out_and_not_retried() {
        let server = Server::start(|_, _| Some(401), |_, _| {});
        let tokens = FakeTokens::new();
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open_with(&server.url, tokens.clone(), events.clone(), FAST, true).unwrap();
        events.wait_state("closed");
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(server.upgrades().len(), 2);
        assert_eq!(tokens.renewals.load(Ordering::SeqCst), 1);
        let last = events.states().pop().unwrap();
        assert_eq!(last, json!({"state": "closed", "error": {"kind": "refused", "status": 401}}));
        chat.close();
    }

    #[test]
    fn a_5xx_on_the_upgrade_is_hub_busy_and_stays_stopped() {
        let server = Server::start(|_, _| Some(503), |_, _| {});
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open_with(&server.url, FakeTokens::new(), events.clone(), FAST, true).unwrap();
        events.wait_state("busy");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(server.upgrades().len(), 1);
        assert_eq!(events.states().last().unwrap(), &json!({"state": "busy"}));
        chat.close();
    }

    #[test]
    fn token_failures_map_to_states() {
        let server = Server::start(|_, _| None, |_, _| {});
        for (failure, last) in [
            (HubError::Busy, json!({"state": "busy"})),
            (HubError::NotJoined, json!({"state": "closed", "error": {"kind": "notJoined"}})),
        ] {
            let tokens = Arc::new(FakeTokens { renewals: AtomicUsize::new(0), failure: Some(failure) });
            let (chat, events) = (Chat::default(), Arc::new(Events::default()));
            chat.open_with(&server.url, tokens, events.clone(), FAST, true).unwrap();
            events.wait("a final state", |e| e.states().last().is_some_and(|s| s["state"] == last["state"]));
            assert_eq!(events.states().last().unwrap(), &last);
            chat.close();
        }
        assert!(server.upgrades().is_empty(), "no socket without a token");
    }

    #[test]
    fn a_ban_or_delete_close_is_not_retried() {
        let server = Server::start(|_, _| None, |_, socket| {
            let _ = socket.close(Some(tungstenite::protocol::CloseFrame { code: 1000.into(), reason: "banned".into() }));
            let _ = socket.flush();
        });
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open_with(&server.url, FakeTokens::new(), events.clone(), FAST, true).unwrap();
        events.wait_state("closed");
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(server.upgrades().len(), 1);
        assert_eq!(events.states().last().unwrap(), &json!({"state": "closed", "reason": "banned"}));
        chat.close();
    }

    #[test]
    fn a_wss_address_builds_its_tls_setup_without_panicking() {
        // Something that accepts and hangs up: the TLS handshake fails, which is a retry, never a panic.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("https://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                drop(stream);
            }
        });
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open(&url, FakeTokens::new(), events.clone()).unwrap();
        events.wait_state("retrying");
        chat.close();
    }

    #[test]
    fn a_non_wss_address_is_refused_up_front() {
        let chat = Chat::default();
        for url in ["http://hub.example", "ftp://hub.example", ""] {
            assert_eq!(chat.open_with(url, FakeTokens::new(), Arc::new(Events::default()), FAST, false), Err(HubError::Unavailable));
        }
        assert!(!chat.is_running());
    }

    #[test]
    fn a_silent_half_open_socket_is_dropped_and_retried() {
        // The server holds the connection open and never reads or answers.
        let server = Server::start(|_, _| None, |_, _| std::thread::sleep(Duration::from_secs(2)));
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open_with(&server.url, FakeTokens::new(), events.clone(), HALF_OPEN, true).unwrap();
        events.wait_state("retrying");
        assert_eq!(&events.names()[..3], ["connecting", "open", "retrying"]);
        chat.close();
    }

    #[test]
    fn a_server_that_answers_pings_keeps_the_socket_open() {
        let server = Server::start(|_, _| None, |_, socket| listen(socket, &Mutex::default()));
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        chat.open_with(&server.url, FakeTokens::new(), events.clone(), HALF_OPEN, true).unwrap();
        events.wait_state("open");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(events.names(), ["connecting", "open"], "pongs keep it alive well past the 20 ms deadline");
        chat.close();
    }

    #[test]
    fn a_close_that_overtakes_an_open_leaves_no_socket() {
        let server = Server::start(|_, _| None, |_, socket| listen(socket, &Mutex::default()));
        let (chat, events) = (Chat::default(), Arc::new(Events::default()));
        let ticket = chat.ticket();
        chat.close(); // arrives while the open is still reading the key file
        chat.open_ticketed(ticket, &server.url, FakeTokens::new(), events.clone()).unwrap();
        assert!(!chat.is_running());
        std::thread::sleep(Duration::from_millis(200));
        assert!(server.upgrades().is_empty());
        assert!(events.states().is_empty());
        // A newer open wins over an older one, and a current ticket starts.
        let (old, new) = (chat.ticket(), chat.ticket());
        chat.open_ticketed(old, &server.url, FakeTokens::new(), events.clone()).unwrap();
        assert!(!chat.is_running());
        chat.open_ticketed(new, &server.url, FakeTokens::new(), events.clone()).unwrap();
        events.wait_state("open");
        chat.close();
    }
}
