//! Local WebSocket PTY server powered by WezTerm's `portable-pty`.
//!
//! Protocol:
//! - Connect to `ws://127.0.0.1:7681/?cols=80&rows=24`
//! - Binary frames: raw terminal I/O bytes (client -> PTY stdin, PTY stdout -> client)
//! - Text frames (JSON):
//!   - Client -> Server: `{"type":"resize","cols":120,"rows":40,"pixelWidth":0,"pixelHeight":0}`
//!   - Client -> Server: `{"type":"input","data":"..."}`
//!   - Server -> Client: `{"type":"exit","code":0}`

use std::io::{Read, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::Message;

#[derive(Clone, Debug)]
struct ServerConfig {
    host: String,
    port: u16,
    shell: Option<String>,
    cwd: Option<PathBuf>,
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
                "--help" | "-h" => {
                    println!(
                        "wezterm-pty-server — Local PTY WebSocket bridge using WezTerm's portable-pty\n\
                         \n\
                         OPTIONS:\n\
                           --host <ADDR>     Bind address (default: 127.0.0.1)\n\
                           -p, --port <PORT> Listen port (default: 7681)\n\
                           -s, --shell <CMD> Shell executable (default: $SHELL or /bin/sh)\n\
                           --cwd <DIR>       Initial working directory\n\
                           -h, --help        Print help"
                    );
                    std::process::exit(0);
                }
                other => {
                    anyhow::bail!("unknown argument: {other} (use --help for usage)");
                }
            }
        }

        Ok(Self {
            host,
            port,
            shell,
            cwd,
        })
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

fn parse_query_size(uri: &str) -> (u16, u16) {
    let mut cols = 80u16;
    let mut rows = 24u16;
    if let Some((_, query)) = uri.split_once('?') {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if let Ok(n) = v.parse::<u16>() {
                    if k == "cols" && n > 0 {
                        cols = n.min(500);
                    } else if k == "rows" && n > 0 {
                        rows = n.min(200);
                    }
                }
            }
        }
    }
    (cols, rows)
}

#[tokio::main]
async fn main() -> Result<()> {
    let config = Arc::new(ServerConfig::from_args()?);
    let addr: SocketAddr = format!("{}:{}", config.host, config.port)
        .parse()
        .context("invalid bind address")?;

    let listener = TcpListener::bind(&addr)
        .await
        .with_context(|| format!("failed to bind {addr}"))?;

    eprintln!(
        "[wezterm-pty-server] Listening on ws://{addr} (shell: {})",
        config.resolved_shell()
    );

    loop {
        let (stream, peer) = listener.accept().await?;
        let cfg = Arc::clone(&config);
        tokio::spawn(async move {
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

    let ws_stream = tokio_tungstenite::accept_hdr_async(
        stream,
        move |req: &Request, resp: Response| {
            let (cols, rows) = parse_query_size(&req.uri().to_string());
            if let Ok(mut guard) = size_capture.lock() {
                *guard = (cols, rows);
            }
            Ok(resp)
        },
    )
    .await
    .context("WebSocket handshake failed")?;

    let (cols, rows) = *initial_size.lock().unwrap();
    let shell = config.resolved_shell();
    eprintln!("[wezterm-pty-server] Client {peer} connected ({cols}x{rows}, shell={shell})");

    // Open native PTY via WezTerm's portable-pty
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .context("failed to open PTY")?;

    let mut cmd = CommandBuilder::new(&shell);
    if let Some(ref cwd) = config.cwd {
        cmd.cwd(cwd);
    } else if let Ok(dir) = std::env::current_dir() {
        cmd.cwd(dir);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "wezterm-web");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .with_context(|| format!("failed to spawn shell `{shell}`"))?;
    let mut killer = child.clone_killer();
    drop(pair.slave);

    let mut pty_reader = pair
        .master
        .try_clone_reader()
        .context("failed to clone PTY reader")?;
    let pty_writer = pair
        .master
        .take_writer()
        .context("failed to take PTY writer")?;
    let pty_writer = Arc::new(Mutex::new(pty_writer));
    let pty_master = Arc::new(Mutex::new(pair.master));

    // Channel for sending WebSocket messages (PTY output + exit notice)
    let (tx, mut rx) = mpsc::channel::<Message>(128);

    // Blocking thread: PTY stdout -> WebSocket channel
    let tx_out = tx.clone();
    std::thread::spawn(move || {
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
    let writer_ref = Arc::clone(&pty_writer);
    let master_ref = Arc::clone(&pty_master);
    while let Some(frame) = ws_source.next().await {
        match frame {
            Ok(Message::Binary(data)) => {
                if let Ok(mut w) = writer_ref.lock() {
                    if w.write_all(&data).is_err() {
                        break;
                    }
                    let _ = w.flush();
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
                            if let Ok(m) = master_ref.lock() {
                                let _ = m.resize(PtySize {
                                    rows: rows.max(1),
                                    cols: cols.max(1),
                                    pixel_width,
                                    pixel_height,
                                });
                            }
                        }
                        ClientMessage::Input { data } => {
                            if let Ok(mut w) = writer_ref.lock() {
                                if w.write_all(data.as_bytes()).is_err() {
                                    break;
                                }
                                let _ = w.flush();
                            }
                        }
                    }
                } else if let Ok(mut w) = writer_ref.lock() {
                    // Plain text fallback: forward raw bytes to PTY
                    if w.write_all(text.as_bytes()).is_err() {
                        break;
                    }
                    let _ = w.flush();
                }
            }
            Ok(Message::Ping(payload)) => {
                let _ = tx.send(Message::Pong(payload)).await;
            }
            Ok(Message::Close(_)) | Err(_) => break,
            Ok(_) => {}
        }
    }

    let _ = killer.kill();
    drop(pty_writer);
    drop(pty_master);
    send_task.abort();
    eprintln!("[wezterm-pty-server] Client {peer} disconnected");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_query_size() {
        assert_eq!(parse_query_size("/"), (80, 24));
        assert_eq!(parse_query_size("/?cols=132&rows=43"), (132, 43));
        assert_eq!(parse_query_size("/ws?rows=50&cols=160&foo=bar"), (160, 50));
        assert_eq!(parse_query_size("/?cols=0&rows=9999"), (80, 200));
    }
}
