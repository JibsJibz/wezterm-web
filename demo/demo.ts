import { FitAddon, init, Terminal, type ITerminalOptions } from 'wezterm-web';

const encoder = new TextEncoder();

interface LocalConfigResponse {
  found: boolean;
  colorScheme?: string | null;
  terminalOptions?: ITerminalOptions;
  padding?: { top: number; right: number; bottom: number; left: number };
  fontFaces?: Array<{ family: string; url: string; weight: string; style: string }>;
  wsToken?: string | null;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const SAFE_FONT_URL_RE = /^\/wezterm-font\/[a-z-]+$/;

async function fetchLocalWezTermConfig(): Promise<LocalConfigResponse | null> {
  try {
    const res = await fetch('/wezterm-config.json', { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as LocalConfigResponse;
  } catch {
    return null;
  }
}

async function loadConfiguredFonts(
  faces: Array<{ family: string; url: string; weight: string; style: string }> | undefined,
): Promise<void> {
  if (!faces || faces.length === 0 || typeof FontFace === 'undefined') return;
  await Promise.all(
    faces.map(async (f) => {
      if (!SAFE_FONT_URL_RE.test(f.url)) return;
      try {
        const face = new FontFace(f.family, `url("${f.url}")`, {
          weight: f.weight,
          style: f.style,
        });
        const loaded = await face.load();
        document.fonts.add(loaded);
      } catch {
        // Fall back to system font matching if FontFace load fails
      }
    }),
  );
  await document.fonts.ready;
}

function buildWsUrl(cols: number, rows: number): string {
  const defaultBase = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
  const params = new URLSearchParams(window.location.search);
  const custom = params.get('ws');

  let target = new URL(defaultBase);
  if (custom) {
    try {
      const parsed = new URL(custom, window.location.href);
      const isWsScheme = parsed.protocol === 'ws:' || parsed.protocol === 'wss:';
      const isSameHost = parsed.host === window.location.host;
      const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
      if (isWsScheme && (isSameHost || isLoopback)) {
        target = parsed;
      } else {
        console.warn('[wezterm-web] Ignoring untrusted ?ws= target:', parsed.origin);
      }
    } catch {
      console.warn('[wezterm-web] Ignoring malformed ?ws= parameter');
    }
  }

  target.searchParams.set('cols', String(cols));
  target.searchParams.set('rows', String(rows));
  return target.toString();
}

async function main() {
  const [, localConfig] = await Promise.all([
    init('/wezterm-vt.wasm'),
    fetchLocalWezTermConfig(),
  ]);

  await loadConfiguredFonts(localConfig?.fontFaces);

  const params = new URLSearchParams(window.location.search);
  const allowOsc52 = params.get('osc52') === '1';

  const opts: ITerminalOptions = {
    fontSize: 14,
    cursorBlink: false,
    cursorStyle: 'block',
    scrollback: 5000,
    allowOsc52,
    onBeforePaste: (text, bracketedPasteActive) => {
      if (!bracketedPasteActive && /[\r\n]/.test(text)) {
        const ok = window.confirm(
          'Bracketed paste is inactive. Pasting multi-line text may execute commands immediately. Continue?',
        );
        if (!ok) return false;
      }
      return text;
    },
    ...(localConfig?.terminalOptions ?? {}),
  };

  const container = document.getElementById('terminal')!;
  if (opts.theme?.background) {
    document.documentElement.style.background = opts.theme.background;
    document.body.style.background = opts.theme.background;
  }
  if (localConfig?.padding) {
    const p = localConfig.padding;
    container.style.padding = `${p.top}px ${p.right}px ${p.bottom}px ${p.left}px`;
  }

  const term = new Terminal(opts);
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(container);
  fitAddon.fit();
  fitAddon.observeResize();

  // Ctrl+Shift+= / - / 0 font size zoom (matches WezTerm defaults)
  const baseFontSize = opts.fontSize ?? 14;
  let currentFontSize = baseFontSize;
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.ctrlKey && ev.shiftKey && !ev.altKey) {
      if (ev.key === '+' || ev.key === '=') {
        ev.preventDefault();
        currentFontSize = Math.min(36, Math.round((currentFontSize + 1) * 100) / 100);
        term.setFontSize(currentFontSize);
        fitAddon.fit();
        return false;
      }
      if (ev.key === '-' || ev.key === '_') {
        ev.preventDefault();
        currentFontSize = Math.max(8, Math.round((currentFontSize - 1) * 100) / 100);
        term.setFontSize(currentFontSize);
        fitAddon.fit();
        return false;
      }
      if (ev.key === '0' || ev.key === ')') {
        ev.preventDefault();
        currentFontSize = baseFontSize;
        term.setFontSize(currentFontSize);
        fitAddon.fit();
        return false;
      }
    }
    return true;
  });

  term.onTitleChange((title) => {
    document.title = title ? title.slice(0, 128) : 'wezterm-web';
  });

  if (allowOsc52) {
    term.onClipboard((text) => {
      navigator.clipboard?.writeText(text).catch(() => {});
    });
  }

  let ws: WebSocket | null = null;
  let waitingToReconnect = false;
  const wsToken = localConfig?.wsToken || null;

  const sendResize = (cols: number, rows: number) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const metrics = term.getCellMetrics();
    ws.send(
      JSON.stringify({
        type: 'resize',
        cols,
        rows,
        pixelWidth: Math.round(cols * metrics.width),
        pixelHeight: Math.round(rows * metrics.height),
      }),
    );
  };

  const connect = () => {
    waitingToReconnect = false;
    const url = buildWsUrl(term.cols, term.rows);
    const protocols = wsToken ? [`wezterm-token.${wsToken}`] : [];
    const socket = protocols.length > 0 ? new WebSocket(url, protocols) : new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    ws = socket;

    let opened = false;

    socket.addEventListener('open', () => {
      opened = true;
      sendResize(term.cols, term.rows);
      term.focus();
    });

    socket.addEventListener('message', (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
      } else if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as { type?: string; code?: number };
          if (msg.type === 'exit') {
            term.writeln(
              `\r\n\x1b[2m[process exited with code ${msg.code ?? 0} — press Enter to restart]\x1b[0m`,
            );
            waitingToReconnect = true;
            return;
          }
        } catch {
          // Plain text fallback
        }
        term.write(ev.data);
      }
    });

    socket.addEventListener('close', () => {
      if (ws === socket) {
        ws = null;
      }
      if (!waitingToReconnect) {
        if (!opened) {
          term.writeln('\x1b[31mCould not connect to local PTY WebSocket server.\x1b[0m');
          term.writeln(
            'Start it with \x1b[1;33mnpm run pty\x1b[0m (or \x1b[1;33mnpm run dev\x1b[0m), then press \x1b[1mEnter\x1b[0m to reconnect.',
          );
        } else {
          term.writeln('\r\n\x1b[2m[disconnected — press Enter to reconnect]\x1b[0m');
        }
        waitingToReconnect = true;
      }
    });
  };

  term.onData((data) => {
    if (waitingToReconnect) {
      if (data === '\r' || data === '\n') {
        term.reset();
        connect();
      }
      return;
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(encoder.encode(data));
    }
  });

  term.onResize(({ cols, rows }) => {
    sendResize(cols, rows);
  });

  connect();
  term.focus();
}

main().catch((err) => {
  console.error(err);
});
