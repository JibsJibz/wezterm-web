# wezterm-web

**WezTerm's native Rust terminal emulator core (`wezterm-term`) compiled to WebAssembly**, wrapped in an **xterm.js-compatible TypeScript API** with a 60fps HTML5 Canvas 2D renderer — inspired by [`ghostty-web`](https://github.com/coder/ghostty-web).

## Highlights

- **Real Upstream WezTerm Engine:** Compiles WezTerm's actual Rust crates (`wezterm-term`, `wezterm-escape-parser`, `wezterm-surface`, `wezterm-cell`, `wezterm-bidi`, `termwiz`) directly to `wasm32-unknown-unknown`.
- **Zero-Import Standalone WASM:** `wezterm-vt.wasm` has **0 external JS/WASI imports** (no `wasm-bindgen` runtime glue), so it runs in browsers, Web Workers, Node.js, Bun, and Deno via standard `WebAssembly.instantiate`.
- **xterm.js-Compatible API:** Drop-in `init()`, `Terminal`, `FitAddon`, `ITerminalOptions`, `ITheme`, `buffer.active`, `onData`, `onResize`, `onTitleChange`, `onBell`, `onClipboard`, selection, and scrollback APIs.
- **Packed RenderState Snapshot Bridge:** Single-call `wezterm_render_update` updates a contiguous 20-byte-per-cell buffer in WASM linear memory with per-row dirty tracking (`SequenceNo`) and a UTF-8 grapheme cluster pool.
- **Rich Terminal Fidelity:**
  - TrueColor (24-bit), 256-color, ANSI palette, dynamic OSC 10/11 color queries, DECSCNM reverse video
  - Full Unicode grapheme clusters (ZWJ emoji, skin tones, Devanagari/Arabic combining marks) and CJK wide characters
  - All 5 underline styles (single, double, curly/undercurl, dotted, dashed) + SGR 58 custom underline colors
  - OSC 8 clickable hyperlinks, OSC 52 clipboard writes, alternate screen buffer, scrollback
  - Native WezTerm keyboard encoding (Xterm, CSI-u, Kitty keyboard protocol) and mouse tracking (X10, UTF-8, SGR, SGR-Pixel)

## Quick Start

```ts
import { init, Terminal, FitAddon } from 'wezterm-web';

await init(); // Loads and compiles wezterm-vt.wasm

const term = new Terminal({
  fontSize: 14,
  cursorBlink: true,
  theme: {
    background: '#1e1e2e',
    foreground: '#cdd6f4',
  },
});

const fitAddon = new FitAddon();
term.loadAddon(fitAddon);

term.open(document.getElementById('terminal')!);
fitAddon.fit();
fitAddon.observeResize();

term.onData((data) => {
  // Send encoded keystrokes / mouse events / answerback to your PTY WebSocket
  ws.send(data);
});

term.writeln('Hello from \x1b[1;38;2;137;180;250mWezTerm WASM\x1b[0m!');
```

## Architecture

```
┌────────────────────────────────────────────────────────┐
│               Terminal (Public API)                    │  xterm.js-compatible facade
│               src/terminal.ts                          │
├──────────┬──────────────────┬──────────────────────────┤
│ WezTerm  │  CanvasRenderer  │  Input / Selection / Fit │
│ WASM     │  src/renderer.ts │  src/input-handler.ts    │
│ Bridge   │  High-DPI 60fps  │  src/selection-manager.ts│
│ src/wasm │  Canvas 2D       │  src/addons/fit.ts       │
└────┬─────┴──────────────────┴──────────────────────────┘
     │ Zero-copy RenderCell[cols * rows] + grapheme pool
     ▼
┌────────────────────────────────────────────────────────┐
│          crates/wezterm-wasm (wezterm-vt.wasm)         │  Pure wasm32-unknown-unknown
│          vendor/wezterm/term (upstream wezterm-term)   │  0 external imports
└────────────────────────────────────────────────────────┘
```

## Development

```bash
# 1. Install JS dev dependencies (TypeScript + Vite)
npm install

# 2. Build WASM binary, TypeScript library, demo, and PTY server
npm run build

# 3. Run all Rust + WASM Node.js integration tests
npm test

# 4. Launch the live PTY WebSocket server (WezTerm portable-pty) + Vite dev UI
#    Automatically reads ~/.config/wezterm/wezterm.lua for color scheme, font,
#    font_size, padding, cursor style, scrollback, and default_prog!
npm run dev

# 5. Launch the in-browser Vision & Performance Benchmark (/bench.html)
#    Includes a static visual artifact gallery, 5 animated Canvas 2D stress
#    scenes with live FPS/p50/p95/p99 telemetry, and 8 automated pixel-level
#    visual artifact assertions (TrueColor, cursor ghosting, dirty clears,
#    wide CJK half-overwrites, seams, undercurls, alt screen, selection).
npm run bench
```

### Local PTY WebSocket Server (`crates/wezterm-pty-server`)

The included Rust server uses WezTerm's own [`portable-pty`](vendor/wezterm/pty) crate to spawn your local `$SHELL` over WebSockets (`ws://127.0.0.1:7681` by default, proxied at `/ws` in dev mode):

```bash
# Run standalone with custom options
npm run pty -- --port 7681 --shell /bin/zsh --cwd ~
```

Protocol:
- Connect to `ws://127.0.0.1:7681/?cols=120&rows=40`
- **Binary frames:** raw PTY stdin/stdout bytes
- **Text frames (JSON):** `{"type":"resize","cols":120,"rows":40,"pixelWidth":0,"pixelHeight":0}` (client → server) and `{"type":"exit","code":0}` (server → client)

## Upstream WezTerm Patch

The minimal `cfg(target_arch = "wasm32")` compatibility changes applied to `vendor/wezterm` (disabling Unix/Windows TTY modules in `termwiz`, replacing `std::thread::spawn` in `ThreadedWriter` with a synchronous writer on wasm32, replacing `std::time::Instant::now()` in `LastMouseClick`, and replacing `getrandom`/`std::process::id()` in `wezterm-blob-leases`) are saved in [`patches/wezterm-wasm32.patch`](patches/wezterm-wasm32.patch).

## License

`wezterm-web` is licensed under the [MIT License](LICENSE).

This project compiles and bundles upstream [WezTerm](https://github.com/wezterm/wezterm) Rust crates (`wezterm-term`, `wezterm-surface`, `wezterm-cell`, `wezterm-escape-parser`, `wezterm-bidi`, `termwiz`, and `portable-pty`), which are Copyright (c) 2018-Present Wez Furlong and licensed under the MIT License. See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for details.

*Disclaimer: `wezterm-web` is an independent project and is not affiliated with, endorsed by, or sponsored by WezTerm or Wez Furlong. "WezTerm" is the name of the upstream project by Wez Furlong.*
