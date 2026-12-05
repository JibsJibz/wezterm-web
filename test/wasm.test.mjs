import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  init,
  Terminal,
  CELL_FLAG_BOLD,
  CELL_FLAG_CUSTOM_UNDERLINE_COLOR,
  CELL_FLAG_GRAPHEME,
  CELL_FLAG_HYPERLINK,
  CELL_FLAG_ITALIC,
  KEY_KIND_CHAR,
  KEY_KIND_UP,
  MOD_CTRL,
  MODE_ALT_SCREEN,
  MODE_APP_CURSOR,
  MODE_BRACKETED_PASTE,
  MODE_KITTY_KEYBOARD,
  MODE_MOUSE_SGR,
  MODE_MOUSE_TRACKING,
  RENDER_CELL_STRIDE,
  RENDER_CLEAN,
  RENDER_DIRTY_FULL,
  RENDER_DIRTY_PARTIAL,
} from '../dist/wezterm-web.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wasmPath = resolve(root, 'dist/wezterm-vt.wasm');
const decoder = new TextDecoder();

test('wezterm-vt.wasm has zero external imports and initializes cleanly', async () => {
  const bytes = await readFile(wasmPath);
  const mod = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(mod), []);

  // Verify default auto-loading (no arguments) resolves dist/wezterm-vt.wasm
  const wasmAuto = await init();
  assert.ok(wasmAuto);

  const wasm = await init(bytes);
  assert.ok(wasm);
});

test('Terminal xterm.js-compatible write, truecolor, attributes, and dirty tracking', async () => {
  await init(await readFile(wasmPath));
  const term = new Terminal({ cols: 80, rows: 24, scrollback: 200 });

  term.write('Hello \x1b[1;3;38;2;243;139;168mWezTerm\x1b[0m');
  assert.equal(term.buffer.active.type, 'normal');
  assert.equal(term.buffer.active.cursorX, 13);
  assert.equal(term.buffer.active.cursorY, 0);
  assert.equal(term.buffer.active.getLine(0)?.translateToString(true), 'Hello WezTerm');

  const snap1 = term.wasmHandle.renderUpdate(0);
  assert.equal(snap1.dirty, RENDER_DIRTY_FULL);

  // Check 'W' at col 6
  const off = 6 * RENDER_CELL_STRIDE;
  assert.equal(snap1.cellsData.getUint32(off, true), 'W'.codePointAt(0));
  assert.equal(snap1.cellsBytes[off + 4], 243);
  assert.equal(snap1.cellsBytes[off + 5], 139);
  assert.equal(snap1.cellsBytes[off + 6], 168);
  const flags = snap1.cellsData.getUint16(off + 12, true);
  assert.notEqual(flags & CELL_FLAG_BOLD, 0);
  assert.notEqual(flags & CELL_FLAG_ITALIC, 0);

  // Unchanged frame should be clean
  const snap2 = term.wasmHandle.renderUpdate(0);
  assert.equal(snap2.dirty, RENDER_CLEAN);

  // Writing one more char triggers partial dirty update
  term.write('!');
  const snap3 = term.wasmHandle.renderUpdate(0);
  assert.equal(snap3.dirty, RENDER_DIRTY_PARTIAL);
  assert.equal(snap3.dirtyRows[0], 1);
  assert.equal(snap3.dirtyRows[1], 0);

  term.dispose();
});

test('Unicode wide characters, ZWJ emoji graphemes, and Devanagari clusters', async () => {
  await init(await readFile(wasmPath));
  const term = new Terminal({ cols: 60, rows: 10 });
  term.write('日本語 👨‍👩‍👧‍👦 नमस्ते');

  const snap = term.wasmHandle.renderUpdate(0);
  // '日' is width 2 at col 0, col 1 is continuation (width 0)
  assert.equal(snap.cellsData.getUint32(0, true), '日'.codePointAt(0));
  assert.equal(snap.cellsBytes[7], 2);
  assert.equal(snap.cellsBytes[RENDER_CELL_STRIDE + 7], 0);

  // ZWJ emoji at col 7 is stored in grapheme pool
  const emojiOff = 7 * RENDER_CELL_STRIDE;
  const emojiFlags = snap.cellsData.getUint16(emojiOff + 12, true);
  assert.notEqual(emojiFlags & CELL_FLAG_GRAPHEME, 0);
  const poolOffset = snap.cellsData.getUint32(emojiOff, true);
  const poolLen = snap.cellsData.getUint16(emojiOff + 14, true);
  const grapheme = decoder.decode(snap.graphemePool.subarray(poolOffset, poolOffset + poolLen));
  assert.equal(grapheme, '👨‍👩‍👧‍👦');

  term.dispose();
});

test('Curly underline with SGR 58 custom color and OSC 8 hyperlinks', async () => {
  await init(await readFile(wasmPath));
  const term = new Terminal({ cols: 80, rows: 10 });
  term.write('\x1b[4:3;58:2::255:85:170merr\x1b[0m ');
  term.write('\x1b]8;;https://wezterm.org\x1b\\link\x1b]8;;\x1b\\');

  const snap = term.wasmHandle.renderUpdate(0);
  assert.equal(snap.cellsBytes[11], 3); // curly underline
  assert.notEqual(snap.cellsData.getUint16(12, true) & CELL_FLAG_CUSTOM_UNDERLINE_COLOR, 0);
  assert.deepEqual([snap.cellsBytes[16], snap.cellsBytes[17], snap.cellsBytes[18]], [255, 85, 170]);

  const linkOff = 4 * RENDER_CELL_STRIDE;
  assert.notEqual(snap.cellsData.getUint16(linkOff + 12, true) & CELL_FLAG_HYPERLINK, 0);
  assert.equal(term.wasmHandle.getHyperlinkAt(5, 0, 0), 'https://wezterm.org');
  assert.equal(term.wasmHandle.getHyperlinkAt(0, 0, 0), null);

  term.dispose();
});

test('Events: onTitleChange, onBell, onData (DSR/XTVERSION), onClipboard (OSC 52)', async () => {
  await init(await readFile(wasmPath));
  const term = new Terminal({ cols: 80, rows: 24 });

  const titles = [];
  const dataChunks = [];
  const clipboards = [];
  let bells = 0;

  term.onTitleChange((t) => titles.push(t));
  term.onBell(() => bells++);
  term.onData((d) => dataChunks.push(d));
  term.onClipboard((c) => clipboards.push(c));

  term.write('\x1b]2;WezTerm Tab\x07');
  term.write('\x07');
  term.write('hi\x1b[6n\x1b[>q');
  // OSC 52 set clipboard to "hello" (base64 aGVsbG8=)
  term.write('\x1b]52;c;aGVsbG8=\x07');

  assert.deepEqual(titles, ['WezTerm Tab']);
  assert.equal(bells, 1);
  const combinedData = dataChunks.join('');
  assert.ok(combinedData.includes('\x1b[1;3R'), `missing DSR in ${JSON.stringify(combinedData)}`);
  assert.ok(
    combinedData.includes('WezTerm-Web'),
    `missing XTVERSION in ${JSON.stringify(combinedData)}`,
  );
  assert.deepEqual(clipboards, ['hello']);

  term.dispose();
});

test('Modes, alternate screen, scrollback, bracketed paste, and Kitty keyboard protocol', async () => {
  await init(await readFile(wasmPath));
  const term = new Terminal({ cols: 40, rows: 4, scrollback: 100 });

  for (let i = 0; i < 10; i++) {
    term.writeln(`row-${i}`);
  }
  assert.ok(term.buffer.active.baseY >= 6);
  assert.equal(term.buffer.active.getLine(0)?.translateToString(true), 'row-0');

  // Enable alt screen, app cursor, bracketed paste, SGR mouse, Kitty keyboard
  term.write('\x1b[?1049h\x1b[?1h\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[>1u');
  assert.equal(term.buffer.active.type, 'alternate');
  assert.notEqual(term.modes & MODE_ALT_SCREEN, 0);
  assert.notEqual(term.modes & MODE_APP_CURSOR, 0);
  assert.notEqual(term.modes & MODE_BRACKETED_PASTE, 0);
  assert.notEqual(term.modes & MODE_MOUSE_TRACKING, 0);
  assert.notEqual(term.modes & MODE_MOUSE_SGR, 0);
  assert.notEqual(term.modes & MODE_KITTY_KEYBOARD, 0);

  // App cursor UpArrow -> ESC O A
  term.wasmHandle.keyDown(KEY_KIND_UP, 0, 0);
  assert.equal(term.wasmHandle.drainOutputText(), '\x1bOA');

  // Kitty keyboard Ctrl+i -> CSI 105;5u
  term.wasmHandle.keyDown(KEY_KIND_CHAR, 'i'.codePointAt(0), MOD_CTRL);
  assert.equal(term.wasmHandle.drainOutputText(), '\x1b[105;5u');

  // Bracketed paste
  const pasted = [];
  term.onData((d) => pasted.push(d));
  term.paste('hello');
  assert.equal(pasted.join(''), '\x1b[200~hello\x1b[201~');

  // Resize fires onResize
  let resized = null;
  term.onResize((e) => {
    resized = e;
  });
  term.resize(100, 30);
  assert.deepEqual(resized, { cols: 100, rows: 30 });
  assert.equal(term.cols, 100);
  assert.equal(term.rows, 30);

  term.dispose();
});
