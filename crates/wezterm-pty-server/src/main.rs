//! Local WebSocket PTY server powered by WezTerm's `portable-pty`.
//!
//! Protocol:
//! - Connect to `ws://127.0.0.1:7681/?cols=80&rows=24`
//! - Authenticate via:
//!   - `Sec-WebSocket-Protocol: wezterm-token.<hex>` (recommended for browsers)
//!   - `Authorization: Bearer <token>` (CLI / reverse proxy)
//!   - `?token=<token>` query parameter (fallback)
//! - Binary frames: raw terminal I/O bytes (client -> PTY stdin, PTY stdout -> client)
//! - Text frames (JSON):
//!   - Client -> Server: `{"type":"resize","cols":120,"rows":40,"pixelWidth":0,"pixelHeight":0}`
//!   - Client -> Server: `{"type":"input","data":"..."}`
//!   - Server -> Client: `{"type":"exit","code":0}`

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Semaphore};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::{header, HeaderValue, StatusCode};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

const MAX_COLS: u16 = 500;
const MAX_ROWS: u16 = 200;
const MAX_PIXEL_DIM: u16 = 16_384;
const DEFAULT_MAX_CONNECTIONS: usize = 16;
const MAX_WS_MESSAGE_SIZE: usize = 256 * 1024;
const MAX_WS_FRAME_SIZE: usize = 64 * 1024;
const MAX_WS_WRITE_BUFFER: usize = 1024 * 1024;
const TOKEN_SUBPROTOCOL_PREFIX: &str = "wezterm-token.";

#[derive(Clone, Debug)]
struct ServerConfig {
    host: String,
    port: u16,
    shell: Option<String>,
    cwd: Option<PathBuf>,
    auth_token: Option<String>,
    allow_remote: bool,
    allowed_origins: Vec<String>,
    max_connections: usize,
    clean_env: bool,
    shell_env: BTreeMap<String, String>,
}

fn generate_random_token() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| anyhow::anyhow!("CSPRNG failed: {e}"))?;
    let mut hex = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

fn default_allowed_origins(host: &str, port: u16) -> Vec<String> {
    let mut origins = vec![
        "http://localhost:5173".to_string(),
        "http://127.0.0.1:5173".to_string(),
        "http://[::1]:5173".to_string(),
        format!("http://localhost:{port}"),
        format!("http://127.0.0.1:{port}"),
        format!("http://[::1]:{port}"),
    ];
    let host_origin = if host.contains(':') {
        format!("http://[{host}]:{port}")
    } else {
        format!("http://{host}:{port}")
    };
    if !origins.iter().any(|o| o.eq_ignore_ascii_case(&host_origin)) {
        origins.push(host_origin);
    }
    origins
}

fn normalize_origin(origin: &str) -> String {
    origin.trim().trim_end_matches('/').to_ascii_lowercase()
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn parse_env_assignment(s: &str) -> Result<(String, String)> {
    let (k, v) = s
        .split_once('=')
        .with_context(|| format!("expected KEY=VALUE, got `{s}`"))?;
    if k.is_empty() || k.contains('\0') || v.contains('\0') {
        anyhow::bail!("invalid environment variable `{k}`");
    }
    Ok((k.to_string(), v.to_string()))
}

impl ServerConfig {
    fn from_args() -> Result<Self> {
        let mut host = std::env::var("WEZTERM_PTY_HOST").unwrap_or_else(|_| "127.0.0.1".into());
        let mut port: u16 = std::env::var("WEZTERM_PTY_PORT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(7681);
        let mut shell = std::env::var("WEZTERM_PTY_SHELL").ok();
        let mut cwd = std::env::var("WEZTERM_PTY_CWD").ok().map(PathBuf::from);
        let mut token_env = std::env::var("WEZTERM_PTY_TOKEN")
            .ok()
            .filter(|s| !s.is_empty());
        let mut no_auth = false;
        let mut allow_remote = std::env::var("WEZTERM_PTY_ALLOW_REMOTE")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let mut allowed_origins: Vec<String> = std::env::var("WEZTERM_PTY_ALLOWED_ORIGINS")
            .ok()
            .map(|v| {
                v.split(',')
                    .map(normalize_origin)
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let mut max_connections: usize = std::env::var("WEZTERM_PTY_MAX_CONNECTIONS")
            .ok()
            .and_then(|s| s.parse().ok())
            .filter(|&n| n > 0)
            .unwrap_or(DEFAULT_MAX_CONNECTIONS);
        let mut clean_env = std::env::var("WEZTERM_PTY_CLEAN_ENV")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let mut shell_env: BTreeMap<String, String> = std::env::var("WEZTERM_PTY_SHELL_ENV_JSON")
            .ok()
            .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(&raw).ok())
            .unwrap_or_default();

        let mut args = std::env::args().skip(1);
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--host" => {
                    host = args.next().context("missing value for --host")?;
                }
                "--port" | "-p" => {
                    let val = args.next().context("missing value for --port")?;
                    port = val.parse().context("invalid --port value")?;
                }
                "--shell" | "-s" => {
                    shell = Some(args.next().context("missing value for --shell")?);
                }
                "--cwd" => {
                    cwd = Some(PathBuf::from(
                        args.next().context("missing value for --cwd")?,
                    ));
                }
                "--token" => {
                    let val = args.next().context("missing value for --token")?;
                    if val.len() < 16 {
                        anyhow::bail!("--token must be at least 16 characters");
                    }
                    token_env = Some(val);
                }
                "--no-auth" => {
                    no_auth = true;
                }
                "--allow-remote" => {
                    allow_remote = true;
                }
                "--allowed-origin" => {
                    let val = args.next().context("missing value for --allowed-origin")?;
                    let norm = normalize_origin(&val);
                    if !norm.is_empty() {
                        allowed_origins.push(norm);
                    }
                }
                "--max-connections" => {
                    let val = args.next().context("missing value for --max-connections")?;
                    max_connections = val
                        .parse::<usize>()
                        .context("invalid --max-connections value")?
                        .max(1);
                }
                "--clean-env" => {
                    clean_env = true;
                }
                "--shell-env" => {
                    let val = args.next().context("missing value for --shell-env")?;
                    let (k, v) = parse_env_assignment(&val)?;
                    shell_env.insert(k, v);
                }
                "--help" | "-h" => {
                    println!(
                        "wezterm-pty-server — Local PTY WebSocket bridge using WezTerm's portable-pty\n\
                         \n\
                         OPTIONS:\n\
                           --host <ADDR>             Bind address (default: 127.0.0.1)\n\
                           -p, --port <PORT>         Listen port (default: 7681)\n\
                           -s, --shell <CMD>         Shell executable (default: $SHELL or /bin/sh)\n\
                           --cwd <DIR>               Initial working directory\n\
                           --token <SECRET>          Shared auth token (default: random per run, or WEZTERM_PTY_TOKEN)\n\
                           --no-auth                 Disable token auth (loopback only; unsafe for untrusted browsing)\n\
                           --allow-remote            Permit binding non-loopback addresses (requires token auth)\n\
                           --allowed-origin <ORIGIN> Allowlisted Origin header (repeatable)\n\
                           --max-connections <N>     Max concurrent PTY sessions (default: 16)\n\
                           --clean-env               Start shell with a minimal allowlisted environment\n\
                           --shell-env <KEY=VALUE>   Set an environment variable inside the spawned shell\n\
                           -h, --help                Print help"
                    );
                    std::process::exit(0);
                }
                other => {
                    anyhow::bail!("unknown argument: {other} (use --help for usage)");
                }
            }
        }

        if allowed_origins.is_empty() {
            allowed_origins = default_allowed_origins(&host, port);
        }

        let auth_token = if no_auth {
            None
        } else {
            Some(match token_env {
                Some(tok) => tok,
                None => generate_random_token()?,
            })
        };

        Ok(Self {
            host,
            port,
            shell,
            cwd,
            auth_token,
            allow_remote,
            allowed_origins,
            max_connections,
            clean_env,
            shell_env,
        })
    }

    fn validate_bind_addr(&self, addr: &SocketAddr) -> Result<()> {
        if !addr.ip().is_loopback() {
            if !self.allow_remote {
                anyhow::bail!(
                    "refusing to bind non-loopback address {addr} without --allow-remote"
                );
            }
            if self.auth_token.is_none() {
                anyhow::bail!(
                    "refusing to bind non-loopback address {addr} with --no-auth; authentication is required"
                );
            }
        }
        Ok(())
    }

    fn resolved_shell(&self) -> String {
        if let Some(ref s) = self.shell {
            return s.clone();
        }
        #[cfg(windows)]
        {
            std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".to_string())
        }
        #[cfg(not(windows))]
        {
            std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClientMessage {
    Resize {
        cols: u16,
        rows: u16,
        #[serde(default, rename = "pixelWidth")]
        pixel_width: u16,
        #[serde(default, rename = "pixelHeight")]
        pixel_height: u16,
    },
    Input {
        data: String,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ServerMessage {
    Exit { code: u32 },
}

fn clamp_pty_size(cols: u16, rows: u16, pixel_width: u16, pixel_height: u16) -> PtySize {
    PtySize {
        rows: rows.clamp(1, MAX_ROWS),
        cols: cols.clamp(1, MAX_COLS),
        pixel_width: pixel_width.min(MAX_PIXEL_DIM),
        pixel_height: pixel_height.min(MAX_PIXEL_DIM),
    }
}

fn parse_query_size(uri: &str) -> (u16, u16) {
    let mut cols = 80u16;
    let mut rows = 24u16;
    if let Some((_, query)) = uri.split_once('?') {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if let Ok(n) = v.parse::<u16>() {
                    if k == "cols" && n > 0 {
                        cols = n.min(MAX_COLS);
                    } else if k == "rows" && n > 0 {
                        rows = n.min(MAX_ROWS);
                    }
                }
            }
        }
    }
    (cols, rows)
}

fn extract_query_param<'a>(uri: &'a str, key: &str) -> Option<&'a str> {
    let (_, query) = uri.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key && !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

fn extract_subprotocol_token(req: &Request) -> Option<(String, String)> {
    let raw = req.headers().get(header::SEC_WEBSOCKET_PROTOCOL)?.to_str().ok()?;
    for proto in raw.split(',').map(str::trim) {
        if let Some(tok) = proto.strip_prefix(TOKEN_SUBPROTOCOL_PREFIX) {
            if !tok.is_empty() {
                return Some((proto.to_string(), tok.to_string()));
            }
        }
    }
    None
}

fn extract_bearer_token(req: &Request) -> Option<String> {
    let raw = req.headers().get(header::AUTHORIZATION)?.to_str().ok()?;
    let tok = raw.strip_prefix("Bearer ")?.trim();
    if tok.is_empty() {
        None
    } else {
        Some(tok.to_string())
    }
}

fn reject_handshake(status: StatusCode, msg: &'static str) -> ErrorResponse {
    tokio_tungstenite::tungstenite::http::Response::builder()
        .status(status)
        .body(Some(msg.to_string()))
        .unwrap_or_else(|_| ErrorResponse::new(Some(msg.to_string())))
}

/// Validates Origin and optional auth token during the WebSocket HTTP upgrade.
/// Returns the matched `Sec-WebSocket-Protocol` value (if any) to echo back.
fn authorize_handshake(req: &Request, config: &ServerConfig) -> std::result::Result<Option<String>, ErrorResponse> {
    // 1. Validate Origin header when present (defends browsers against CSWSH).
    if let Some(origin_hdr) = req.headers().get(header::ORIGIN) {
        let Ok(origin_str) = origin_hdr.to_str() else {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "Invalid Origin header"));
        };
        let normalized = normalize_origin(origin_str);
        if !config.allowed_origins.iter().any(|allowed| allowed == &normalized) {
            return Err(reject_handshake(StatusCode::FORBIDDEN, "Origin not allowed"));
        }
    }

    // 2. Validate shared authentication token when enabled.
    let mut negotiated_proto = None;
    if let Some(ref expected) = config.auth_token {
        let provided = if let Some((proto, tok)) = extract_subprotocol_token(req) {
            negotiated_proto = Some(proto);
            Some(tok)
        } else if let Some(tok) = extract_bearer_token(req) {
            Some(tok)
        } else {
            extract_query_param(&req.uri().to_string(), "token").map(ToString::to_string)
        };

        let Some(provided_tok) = provided else {
            return Err(reject_handshake(StatusCode::UNAUTHORIZED, "Authentication required"));
        };
        if !constant_time_eq(provided_tok.as_bytes(), expected.as_bytes()) {
            return Err(reject_handshake(StatusCode::UNAUTHORIZED, "Invalid token"));
        }
    }

    Ok(negotiated_proto)
}

fn ws_config() -> WebSocketConfig {
    let mut cfg = WebSocketConfig::default();
    cfg.max_message_size = Some(MAX_WS_MESSAGE_SIZE);
    cfg.max_frame_size = Some(MAX_WS_FRAME_SIZE);
    cfg.max_write_buffer_size = MAX_WS_WRITE_BUFFER;
    cfg
}

fn build_shell_command(config: &ServerConfig, shell: &str) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(shell);
    if config.clean_env {
        cmd.env_clear();
        for key in [
            "HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "TMPDIR", "SYSTEMROOT",
            "USERPROFILE", "COMSPEC",
        ] {
            if let Ok(val) = std::env::var(key) {
                cmd.env(key, val);
            }
        }
        for (k, v) in std::env::vars() {
            if k.starts_with("LC_") {
                cmd.env(k, v);
            }
        }
    }
    if let Some(ref cwd) = config.cwd {
        cmd.cwd(cwd);
    } else if let Ok(dir) = std::env::current_dir() {
        cmd.cwd(dir);
    }
    for (k, v) in &config.shell_env {
        cmd.env(k, v);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "wezterm-web");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    cmd
}

#[tokio::main]
async fn main() -> Result<()> {
    let config = Arc::new(ServerConfig::from_args()?);
    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .context("invalid bind address")?;
    config.validate_bind_addr(&addr)?;

    let listener = TcpListener::bind(&addr)
        .await
        .with_context(|| format!("failed to bind {addr}"))?;

    eprintln!(
        "[wezterm-pty-server] Listening on ws://{addr} (shell: {}, max_connections: {})",
        config.resolved_shell(),
        config.max_connections
    );
    if !addr.ip().is_loopback() {
        eprintln!(
            "[wezterm-pty-server] WARNING: Non-loopback bind enabled. Terminate TLS (wss://) via a reverse proxy!"
        );
    }
    if let Some(ref token) = config.auth_token {
        if std::env::var("WEZTERM_PTY_TOKEN").is_err() {
            eprintln!("[wezterm-pty-server] Session auth token: {token}");
        }
    } else {
        eprintln!(
            "[wezterm-pty-server] WARNING: Running with --no-auth (loopback only). Do not browse untrusted sites while running."
        );
    }

    let conn_limiter = Arc::new(Semaphore::new(config.max_connections));

    loop {
        let (stream, peer) = listener.accept().await?;
        let Ok(permit) = Arc::clone(&conn_limiter).try_acquire_owned() else {
            eprintln!(
                "[wezterm-pty-server] Rejecting connection from {peer}: max concurrent sessions ({}) reached",
                config.max_connections
            );
            drop(stream);
            continue;
        };
        let cfg = Arc::clone(&config);
        tokio::spawn(async move {
            let _permit = permit;
            if let Err(err) = handle_connection(stream, peer, cfg).await {
                eprintln!("[wezterm-pty-server] Connection {peer} ended: {err:#}");
            }
        });
    }
}

async fn handle_connection(
    stream: TcpStream,
    peer: SocketAddr,
    config: Arc<ServerConfig>,
) -> Result<()> {
    let initial_size = Arc::new(Mutex::new((80u16, 24u16)));
    let size_capture = Arc::clone(&initial_size);
    let auth_cfg = Arc::clone(&config);

    let ws_stream = tokio_tungstenite::accept_hdr_async_with_config(
        stream,
        move |req: &Request, mut resp: Response| {
            let negotiated_proto = authorize_handshake(req, &auth_cfg)?;
            if let Some(proto) = negotiated_proto {
                if let Ok(val) = HeaderValue::from_str(&proto) {
                    resp.headers_mut()
                        .insert(header::SEC_WEBSOCKET_PROTOCOL, val);
                }
            }
            let (cols, rows) = parse_query_size(&req.uri().to_string());
            if let Ok(mut guard) = size_capture.lock() {
                *guard = (cols, rows);
            }
            Ok(resp)
        },
        Some(ws_config()),
    )
    .await
    .context("WebSocket handshake failed")?;

    let (cols, rows) = *initial_size.lock().unwrap();
    let shell = config.resolved_shell();
    eprintln!("[wezterm-pty-server] Client {peer} connected ({cols}x{rows}, shell={shell})");

    // Open native PTY via WezTerm's portable-pty
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(clamp_pty_size(cols, rows, 0, 0))
        .context("failed to open PTY")?;

    let cmd = build_shell_command(&config, &shell);

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .with_context(|| format!("failed to spawn shell `{shell}`"))?;
    let child_pid = child.process_id();
    let mut killer = child.clone_killer();
    drop(pair.slave);

    let mut pty_reader = pair
        .master
        .try_clone_reader()
        .context("failed to clone PTY reader")?;
    let mut pty_writer = pair
        .master
        .take_writer()
        .context("failed to take PTY writer")?;
    let pty_master = Arc::new(Mutex::new(pair.master));

    // Channel for sending WebSocket messages (PTY output + exit notice)
    let (tx, mut rx) = mpsc::channel::<Message>(128);
    // Bounded channel for offloading blocking PTY stdin writes off Tokio worker threads
    let (in_tx, mut in_rx) = mpsc::channel::<Vec<u8>>(128);

    // Dedicated blocking task for PTY stdin writes
    let write_task = tokio::task::spawn_blocking(move || {
        while let Some(bytes) = in_rx.blocking_recv() {
            if pty_writer.write_all(&bytes).is_err() {
                break;
            }
            let _ = pty_writer.flush();
        }
    });

    // Dedicated blocking task: PTY stdout -> WebSocket channel
    let tx_out = tx.clone();
    tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match pty_reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if tx_out
                        .blocking_send(Message::Binary(buf[..n].to_vec().into()))
                        .is_err()
                    {
                        break;
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        let code = child
            .wait()
            .map(|status| status.exit_code())
            .unwrap_or(0);
        if let Ok(json) = serde_json::to_string(&ServerMessage::Exit { code }) {
            let _ = tx_out.blocking_send(Message::Text(json.into()));
        }
        let _ = tx_out.blocking_send(Message::Close(None));
    });

    let (mut ws_sink, mut ws_source) = ws_stream.split();

    // Forward outgoing PTY bytes to WebSocket
    let send_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if ws_sink.send(msg).await.is_err() {
                break;
            }
        }
    });

    // Forward incoming WebSocket frames to PTY stdin / resize
    let master_ref = Arc::clone(&pty_master);
    while let Some(frame) = ws_source.next().await {
        match frame {
            Ok(Message::Binary(data)) => {
                if in_tx.send(data.to_vec()).await.is_err() {
                    break;
                }
            }
            Ok(Message::Text(text)) => {
                if let Ok(ctrl) = serde_json::from_str::<ClientMessage>(&text) {
                    match ctrl {
                        ClientMessage::Resize {
                            cols,
                            rows,
                            pixel_width,
                            pixel_height,
                        } => {
                            let size = clamp_pty_size(cols, rows, pixel_width, pixel_height);
                            if let Ok(m) = master_ref.lock() {
                                let _ = m.resize(size);
                            }
                        }
                        ClientMessage::Input { data } => {
                            if in_tx.send(data.into_bytes()).await.is_err() {
                                break;
                            }
                        }
                    }
                } else if in_tx.send(text.as_bytes().to_vec()).await.is_err() {
                    // Plain text fallback: forward raw bytes to PTY
                    break;
                }
            }
            Ok(Message::Ping(payload)) => {
                let _ = tx.send(Message::Pong(payload)).await;
            }
            Ok(Message::Close(_)) | Err(_) => break,
            Ok(_) => {}
        }
    }

    drop(in_tx);
    let _ = killer.kill();
    #[cfg(unix)]
    if let Some(pid) = child_pid {
        if pid > 1 && pid <= i32::MAX as u32 {
            // Best-effort cleanup of the spawned shell's process group so orphaned children
            // holding the slave PTY FD don't leak the reader task.
            unsafe {
                libc::kill(-(pid as i32), libc::SIGHUP);
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
        }
    }
    #[cfg(not(unix))]
    let _ = child_pid;

    drop(pty_master);
    send_task.abort();
    write_task.abort();
    eprintln!("[wezterm-pty-server] Client {peer} disconnected");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config(token: Option<&str>) -> ServerConfig {
        ServerConfig {
            host: "127.0.0.1".into(),
            port: 7681,
            shell: None,
            cwd: None,
            auth_token: token.map(ToString::to_string),
            allow_remote: false,
            allowed_origins: default_allowed_origins("127.0.0.1", 7681),
            max_connections: 4,
            clean_env: false,
            shell_env: BTreeMap::new(),
        }
    }

    fn make_request(uri: &str, origin: Option<&str>, proto: Option<&str>, auth: Option<&str>) -> Request {
        let mut builder = Request::builder().uri(uri);
        if let Some(o) = origin {
            builder = builder.header(header::ORIGIN, o);
        }
        if let Some(p) = proto {
            builder = builder.header(header::SEC_WEBSOCKET_PROTOCOL, p);
        }
        if let Some(a) = auth {
            builder = builder.header(header::AUTHORIZATION, a);
        }
        builder.body(()).unwrap()
    }

    #[test]
    fn test_parse_query_size() {
        assert_eq!(parse_query_size("/"), (80, 24));
        assert_eq!(parse_query_size("/?cols=132&rows=43"), (132, 43));
        assert_eq!(parse_query_size("/ws?rows=50&cols=160&foo=bar"), (160, 50));
        assert_eq!(parse_query_size("/?cols=0&rows=9999"), (80, 200));
    }

    #[test]
    fn test_clamp_pty_size() {
        let sz = clamp_pty_size(0, 65535, 65535, 65535);
        assert_eq!(sz.cols, 1);
        assert_eq!(sz.rows, MAX_ROWS);
        assert_eq!(sz.pixel_width, MAX_PIXEL_DIM);
        assert_eq!(sz.pixel_height, MAX_PIXEL_DIM);
    }

    #[test]
    fn test_constant_time_eq() {
        assert!(constant_time_eq(b"secret123", b"secret123"));
        assert!(!constant_time_eq(b"secret123", b"secret124"));
        assert!(!constant_time_eq(b"secret", b"secret123"));
    }

    #[test]
    fn test_authorize_handshake_rejects_cross_origin_and_missing_token() {
        let cfg = test_config(Some("0123456789abcdef0123456789abcdef"));

        // Evil origin with valid token must still be rejected (403)
        let evil_req = make_request(
            "/?cols=80&rows=24",
            Some("https://evil.example"),
            Some("wezterm-token.0123456789abcdef0123456789abcdef"),
            None,
        );
        assert_eq!(
            authorize_handshake(&evil_req, &cfg).unwrap_err().status(),
            StatusCode::FORBIDDEN
        );

        // Allowed origin with missing token must be rejected (401)
        let no_tok_req = make_request("/?cols=80&rows=24", Some("http://localhost:5173"), None, None);
        assert_eq!(
            authorize_handshake(&no_tok_req, &cfg).unwrap_err().status(),
            StatusCode::UNAUTHORIZED
        );

        // Allowed origin with wrong token must be rejected (401)
        let bad_tok_req = make_request(
            "/?cols=80&rows=24",
            Some("http://localhost:5173"),
            Some("wezterm-token.wrong"),
            None,
        );
        assert_eq!(
            authorize_handshake(&bad_tok_req, &cfg).unwrap_err().status(),
            StatusCode::UNAUTHORIZED
        );

        // Allowed origin with valid subprotocol token succeeds and echoes subprotocol
        let good_req = make_request(
            "/?cols=80&rows=24",
            Some("http://localhost:5173"),
            Some("wezterm-token.0123456789abcdef0123456789abcdef"),
            None,
        );
        assert_eq!(
            authorize_handshake(&good_req, &cfg).unwrap(),
            Some("wezterm-token.0123456789abcdef0123456789abcdef".to_string())
        );

        // Bearer header without Origin (CLI) succeeds
        let cli_req = make_request(
            "/?cols=80&rows=24",
            None,
            None,
            Some("Bearer 0123456789abcdef0123456789abcdef"),
        );
        assert_eq!(authorize_handshake(&cli_req, &cfg).unwrap(), None);
    }

    #[test]
    fn test_validate_bind_addr_blocks_remote_without_flags() {
        let mut cfg = test_config(Some("0123456789abcdef0123456789abcdef"));
        let loopback: SocketAddr = "127.0.0.1:7681".parse().unwrap();
        let remote: SocketAddr = "0.0.0.0:7681".parse().unwrap();

        assert!(cfg.validate_bind_addr(&loopback).is_ok());
        assert!(cfg.validate_bind_addr(&remote).is_err());

        cfg.allow_remote = true;
        assert!(cfg.validate_bind_addr(&remote).is_ok());

        cfg.auth_token = None;
        assert!(cfg.validate_bind_addr(&remote).is_err());
    }
}
