/**
 * Low-level WebAssembly loader and typed bridge to `wezterm-vt.wasm`.
 *
 * Uses zero-copy linear memory reads against WezTerm's packed 20-byte RenderCell
 * snapshot buffer for 60fps Canvas rendering.
 */

import type { ITheme } from './types';

// Cell flag bitmasks (must match crates/wezterm-wasm/src/lib.rs)
export const CELL_FLAG_BOLD = 1 << 0;
export const CELL_FLAG_DIM = 1 << 1;
export const CELL_FLAG_ITALIC = 1 << 2;
export const CELL_FLAG_INVERSE = 1 << 3;
export const CELL_FLAG_INVISIBLE = 1 << 4;
export const CELL_FLAG_STRIKETHROUGH = 1 << 5;
export const CELL_FLAG_OVERLINE = 1 << 6;
export const CELL_FLAG_BLINK = 1 << 7;
export const CELL_FLAG_GRAPHEME = 1 << 8;
export const CELL_FLAG_HYPERLINK = 1 << 9;
export const CELL_FLAG_CUSTOM_UNDERLINE_COLOR = 1 << 10;
export const CELL_FLAG_DEFAULT_BG = 1 << 11;

// Terminal mode bitmasks (must match crates/wezterm-wasm/src/lib.rs)
export const MODE_APP_CURSOR = 1 << 0;
export const MODE_APP_KEYPAD = 1 << 1;
export const MODE_BRACKETED_PASTE = 1 << 2;
export const MODE_MOUSE_TRACKING = 1 << 3;
export const MODE_MOUSE_BUTTON_EVENT = 1 << 4;
export const MODE_MOUSE_ANY_EVENT = 1 << 5;
export const MODE_MOUSE_SGR = 1 << 6;
export const MODE_MOUSE_SGR_PIXELS = 1 << 7;
export const MODE_FOCUS_TRACKING = 1 << 8;
export const MODE_ALT_SCREEN = 1 << 9;
export const MODE_CURSOR_VISIBLE = 1 << 10;
export const MODE_INSERT_MODE = 1 << 11;
export const MODE_ORIGIN_MODE = 1 << 12;
export const MODE_AUTO_WRAP = 1 << 13;
export const MODE_KITTY_KEYBOARD = 1 << 14;
export const MODE_REVERSE_VIDEO = 1 << 15;

export const RENDER_CLEAN = 0;
export const RENDER_DIRTY_PARTIAL = 1;
export const RENDER_DIRTY_FULL = 2;

export const RENDER_CELL_STRIDE = 20;

// Key kind tags (must match decode_key_code in crates/wezterm-wasm/src/lib.rs)
export const KEY_KIND_CHAR = 0;
export const KEY_KIND_ENTER = 1;
export const KEY_KIND_TAB = 2;
export const KEY_KIND_BACKSPACE = 3;
export const KEY_KIND_ESCAPE = 4;
export const KEY_KIND_UP = 5;
export const KEY_KIND_DOWN = 6;
export const KEY_KIND_RIGHT = 7;
export const KEY_KIND_LEFT = 8;
export const KEY_KIND_HOME = 9;
export const KEY_KIND_END = 10;
export const KEY_KIND_PAGE_UP = 11;
export const KEY_KIND_PAGE_DOWN = 12;
export const KEY_KIND_INSERT = 13;
export const KEY_KIND_DELETE = 14;
export const KEY_KIND_FUNCTION = 15;

// Modifier bitmasks (must match decode_modifiers in crates/wezterm-wasm/src/lib.rs)
export const MOD_SHIFT = 1 << 0;
export const MOD_ALT = 1 << 1;
export const MOD_CTRL = 1 << 2;
export const MOD_SUPER = 1 << 3;

// Mouse event kind / button tags
export const MOUSE_KIND_PRESS = 0;
export const MOUSE_KIND_RELEASE = 1;
export const MOUSE_KIND_MOVE = 2;

export const MOUSE_BTN_LEFT = 0;
export const MOUSE_BTN_MIDDLE = 1;
export const MOUSE_BTN_RIGHT = 2;
export const MOUSE_BTN_WHEEL_UP = 3;
export const MOUSE_BTN_WHEEL_DOWN = 4;
export const MOUSE_BTN_WHEEL_LEFT = 5;
export const MOUSE_BTN_WHEEL_RIGHT = 6;
export const MOUSE_BTN_NONE = 7;

export interface WezTermWasmExports {
  memory: WebAssembly.Memory;
  wezterm_alloc(size: number): number;
  wezterm_free(ptr: number, size: number): void;
  wezterm_new(cols: number, rows: number, scrollback: number): number;
  wezterm_free_terminal(term: number): void;
  wezterm_write(term: number, ptr: number, len: number): void;
  wezterm_resize(term: number, cols: number, rows: number, pixelW: number, pixelH: number): void;
  wezterm_reset(term: number): void;
  wezterm_clear_scrollback(term: number): void;
  wezterm_clear_all(term: number): void;
  wezterm_drain_output(term: number): number;
  wezterm_output_ptr(term: number): number;
  wezterm_key_down(term: number, kind: number, codepoint: number, modifiers: number): number;
  wezterm_send_paste(term: number, ptr: number, len: number): number;
  wezterm_focus_changed(term: number, focused: number): void;
  wezterm_mouse_event(
    term: number,
    kind: number,
    button: number,
    col: number,
    row: number,
    xPixelOffset: number,
    yPixelOffset: number,
    modifiers: number,
  ): number;
  wezterm_get_cols(term: number): number;
  wezterm_get_rows(term: number): number;
  wezterm_get_cursor_x(term: number): number;
  wezterm_get_cursor_y(term: number): number;
  wezterm_get_scrollback_length(term: number): number;
  wezterm_get_total_lines(term: number): number;
  wezterm_get_seqno(term: number): number;
  wezterm_get_modes(term: number): number;
  wezterm_is_alt_screen(term: number): number;
  wezterm_is_mouse_grabbed(term: number): number;
  wezterm_title_ptr(term: number): number;
  wezterm_title_len(term: number): number;
  wezterm_take_title_changed(term: number): number;
  wezterm_take_bell_count(term: number): number;
  wezterm_take_clipboard(term: number): number;
  wezterm_clipboard_ptr(term: number): number;
  wezterm_set_default_colors(
    term: number,
    fgR: number,
    fgG: number,
    fgB: number,
    bgR: number,
    bgG: number,
    bgB: number,
    curBgR: number,
    curBgG: number,
    curBgB: number,
    curFgR: number,
    curFgG: number,
    curFgB: number,
  ): void;
  wezterm_set_palette_color(term: number, index: number, r: number, g: number, b: number): void;
  wezterm_get_bg_rgb(term: number): number;
  wezterm_get_fg_rgb(term: number): number;
  wezterm_render_update(term: number, viewportOffset: number): number;
  wezterm_render_cells_ptr(term: number): number;
  wezterm_render_dirty_rows_ptr(term: number): number;
  wezterm_render_grapheme_pool_ptr(term: number): number;
  wezterm_render_grapheme_pool_len(term: number): number;
  wezterm_render_cursor_x(term: number): number;
  wezterm_render_cursor_y(term: number): number;
  wezterm_render_cursor_visible(term: number): number;
  wezterm_render_cursor_shape(term: number): number;
  wezterm_render_mark_clean(term: number): void;
  wezterm_get_line_text(term: number, lineIndex: number, outPtr: number, maxLen: number): number;
  wezterm_get_line_is_wrapped(term: number, lineIndex: number): number;
  wezterm_get_hyperlink_at(
    term: number,
    col: number,
    row: number,
    viewportOffset: number,
    outPtr: number,
    maxLen: number,
  ): number;
}

export interface RenderSnapshot {
  dirty: number;
  cols: number;
  rows: number;
  cellsData: DataView;
  cellsBytes: Uint8Array;
  dirtyRows: Uint8Array;
  graphemePool: Uint8Array;
  cursorX: number;
  cursorY: number;
  cursorVisible: boolean;
  cursorShape: number;
  bgRgb: number;
  fgRgb: number;
}

export type WasmInitSource =
  | string
  | URL
  | Response
  | BufferSource
  | WebAssembly.Module;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let defaultWasmInstance: WezTermWasm | null = null;
let defaultInitPromise: Promise<WezTermWasm> | null = null;

/**
 * Parse a CSS `#rrggbb`, `#rgb`, or `rgb(r, g, b)` color string into `[r, g, b]`.
 */
export function parseCssColor(color: string | undefined): [number, number, number] | null {
  if (!color) return null;
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return [r, g, b];
    }
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed);
  if (rgbMatch) {
    return [
      Math.min(255, Number(rgbMatch[1])),
      Math.min(255, Number(rgbMatch[2])),
      Math.min(255, Number(rgbMatch[3])),
    ];
  }
  return null;
}

const MAX_SCRATCH_BYTES = 16 * 1024 * 1024; // 16 MiB upper bound per FFI transfer
const SHRINK_SCRATCH_THRESHOLD = 256 * 1024; // Reclaim scratch buffers > 256 KiB after use

/**
 * Instantiated WezTerm WebAssembly module.
 */
export class WezTermWasm {
  public readonly exports: WezTermWasmExports;
  private scratchPtr = 0;
  private scratchSize = 0;

  constructor(instance: WebAssembly.Instance) {
    this.exports = instance.exports as unknown as WezTermWasmExports;
  }

  public static async load(source?: WasmInitSource): Promise<WezTermWasm> {
    let instance: WebAssembly.Instance;

    if (source instanceof WebAssembly.Module) {
      instance = await WebAssembly.instantiate(source, {});
    } else if (
      source instanceof ArrayBuffer ||
      ArrayBuffer.isView(source)
    ) {
      const result = await WebAssembly.instantiate(source, {});
      instance = result.instance;
    } else if (typeof Response !== 'undefined' && source instanceof Response) {
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        const result = await WebAssembly.instantiateStreaming(source, {});
        instance = result.instance;
      } else {
        const bytes = await source.arrayBuffer();
        const result = await WebAssembly.instantiate(bytes, {});
        instance = result.instance;
      }
    } else {
      const url =
        source instanceof URL
          ? source
          : typeof source === 'string'
            ? source
            : new URL(/* @vite-ignore */ './wezterm-vt.wasm', import.meta.url);

      if (typeof fetch === 'function' && !(url instanceof URL && url.protocol === 'file:')) {
        const resp = await fetch(url);
        if (!resp.ok) {
          throw new Error(`Failed to fetch WezTerm WASM from ${url}: ${resp.status} ${resp.statusText}`);
        }
        const contentType = resp.headers.get('content-type') || '';
        if (
          typeof WebAssembly.instantiateStreaming === 'function' &&
          contentType.includes('application/wasm')
        ) {
          const result = await WebAssembly.instantiateStreaming(resp, {});
          instance = result.instance;
        } else {
          const bytes = await resp.arrayBuffer();
          const result = await WebAssembly.instantiate(bytes, {});
          instance = result.instance;
        }
      } else {
        // Node.js / file:// fallback without requiring @types/node or bundler resolution
        const fsModuleName = 'node:fs/promises';
        const fs = (await import(/* @vite-ignore */ fsModuleName)) as {
          readFile(path: string | URL): Promise<BufferSource>;
        };
        const bytes = await fs.readFile(url);
        const result = await WebAssembly.instantiate(bytes, {});
        instance = result.instance;
      }
    }

    return new WezTermWasm(instance);
  }

  public ensureScratch(size: number): number {
    if (!Number.isFinite(size) || size <= 0 || size > MAX_SCRATCH_BYTES) {
      throw new RangeError(`Invalid WASM scratch allocation size: ${size}`);
    }
    if (size <= this.scratchSize && this.scratchPtr !== 0) {
      return this.scratchPtr;
    }
    if (this.scratchPtr !== 0) {
      const oldPtr = this.scratchPtr;
      const oldSize = this.scratchSize;
      this.scratchPtr = 0;
      this.scratchSize = 0;
      this.exports.wezterm_free(oldPtr, oldSize);
    }
    const allocSize = Math.max(4096, Math.ceil(size));
    const ptr = this.exports.wezterm_alloc(allocSize);
    if (ptr === 0) {
      throw new Error(`WASM out of memory allocating ${allocSize} byte scratch buffer`);
    }
    this.scratchPtr = ptr;
    this.scratchSize = allocSize;
    return this.scratchPtr;
  }

  public releaseLargeScratch(): void {
    if (this.scratchPtr !== 0 && this.scratchSize > SHRINK_SCRATCH_THRESHOLD) {
      const oldPtr = this.scratchPtr;
      const oldSize = this.scratchSize;
      this.scratchPtr = 0;
      this.scratchSize = 0;
      this.exports.wezterm_free(oldPtr, oldSize);
    }
  }

  public dispose(): void {
    if (this.scratchPtr !== 0) {
      const oldPtr = this.scratchPtr;
      const oldSize = this.scratchSize;
      this.scratchPtr = 0;
      this.scratchSize = 0;
      this.exports.wezterm_free(oldPtr, oldSize);
    }
  }

  public createTerminal(cols = 80, rows = 24, scrollback = 3500): WezTermHandle {
    const ptr = this.exports.wezterm_new(cols, rows, scrollback);
    if (ptr === 0) {
      throw new Error('Failed to allocate WezTerm instance in WASM');
    }
    return new WezTermHandle(this, ptr);
  }
}

/**
 * Typed handle wrapping a single `WezTermInstance` allocated in WASM memory.
 */
export class WezTermHandle {
  private ptr: number;
  private readonly wasm: WezTermWasm;

  constructor(wasm: WezTermWasm, ptr: number) {
    this.wasm = wasm;
    this.ptr = ptr;
  }

  public get isDisposed(): boolean {
    return this.ptr === 0;
  }

  private assertAlive(): number {
    if (this.ptr === 0) {
      throw new Error('WezTermHandle has been disposed');
    }
    return this.ptr;
  }

  public write(data: string | Uint8Array): void {
    const ptr = this.assertAlive();
    const bytes = typeof data === 'string' ? textEncoder.encode(data) : data;
    if (bytes.length === 0) return;

    const ex = this.wasm.exports;
    // Chunk writes above MAX_SCRATCH_BYTES so large streams never blow up linear memory
    for (let offset = 0; offset < bytes.length; offset += MAX_SCRATCH_BYTES) {
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + MAX_SCRATCH_BYTES));
      const bufPtr = this.wasm.ensureScratch(chunk.length);
      new Uint8Array(ex.memory.buffer, bufPtr, chunk.length).set(chunk);
      ex.wezterm_write(ptr, bufPtr, chunk.length);
    }
    this.wasm.releaseLargeScratch();
  }

  public resize(cols: number, rows: number, pixelWidth = 0, pixelHeight = 0): void {
    const ptr = this.assertAlive();
    this.wasm.exports.wezterm_resize(
      ptr,
      Math.max(1, Math.floor(cols)),
      Math.max(1, Math.floor(rows)),
      Math.max(0, Math.floor(pixelWidth)),
      Math.max(0, Math.floor(pixelHeight)),
    );
  }

  public reset(): void {
    this.wasm.exports.wezterm_reset(this.assertAlive());
  }

  public clearScrollback(): void {
    this.wasm.exports.wezterm_clear_scrollback(this.assertAlive());
  }

  public clearAll(): void {
    this.wasm.exports.wezterm_clear_all(this.assertAlive());
  }

  /**
   * Drains any bytes generated by WezTerm for the PTY (answerback responses,
   * encoded keystrokes, mouse reports, focus events, pastes).
   */
  public drainOutput(): Uint8Array {
    const ptr = this.assertAlive();
    const ex = this.wasm.exports;
    const len = ex.wezterm_drain_output(ptr);
    if (len === 0) return new Uint8Array(0);
    const outPtr = ex.wezterm_output_ptr(ptr);
    return new Uint8Array(ex.memory.buffer, outPtr, len).slice();
  }

  public drainOutputText(): string {
    const bytes = this.drainOutput();
    return bytes.length > 0 ? textDecoder.decode(bytes) : '';
  }

  public keyDown(kind: number, codepoint: number, modifiers: number): boolean {
    return this.wasm.exports.wezterm_key_down(this.assertAlive(), kind, codepoint, modifiers) !== 0;
  }

  public sendPaste(text: string): boolean {
    const ptr = this.assertAlive();
    const bytes = textEncoder.encode(text);
    const ex = this.wasm.exports;
    if (bytes.length > MAX_SCRATCH_BYTES) {
      throw new RangeError(`Paste payload exceeds ${MAX_SCRATCH_BYTES} bytes`);
    }
    const bufPtr = this.wasm.ensureScratch(Math.max(1, bytes.length));
    if (bytes.length > 0) {
      new Uint8Array(ex.memory.buffer, bufPtr, bytes.length).set(bytes);
    }
    try {
      return ex.wezterm_send_paste(ptr, bufPtr, bytes.length) !== 0;
    } finally {
      this.wasm.releaseLargeScratch();
    }
  }

  public focusChanged(focused: boolean): void {
    this.wasm.exports.wezterm_focus_changed(this.assertAlive(), focused ? 1 : 0);
  }

  public mouseEvent(
    kind: number,
    button: number,
    col: number,
    row: number,
    xPixelOffset: number,
    yPixelOffset: number,
    modifiers: number,
  ): boolean {
    return (
      this.wasm.exports.wezterm_mouse_event(
        this.assertAlive(),
        kind,
        button,
        col,
        row,
        xPixelOffset,
        yPixelOffset,
        modifiers,
      ) !== 0
    );
  }

  public get cols(): number {
    return this.wasm.exports.wezterm_get_cols(this.assertAlive());
  }

  public get rows(): number {
    return this.wasm.exports.wezterm_get_rows(this.assertAlive());
  }

  public get cursorX(): number {
    return this.wasm.exports.wezterm_get_cursor_x(this.assertAlive());
  }

  public get cursorY(): number {
    return this.wasm.exports.wezterm_get_cursor_y(this.assertAlive());
  }

  public get scrollbackLength(): number {
    return this.wasm.exports.wezterm_get_scrollback_length(this.assertAlive());
  }

  public get totalLines(): number {
    return this.wasm.exports.wezterm_get_total_lines(this.assertAlive());
  }

  public get seqno(): number {
    return this.wasm.exports.wezterm_get_seqno(this.assertAlive());
  }

  public get modes(): number {
    return this.wasm.exports.wezterm_get_modes(this.assertAlive());
  }

  public get isAltScreen(): boolean {
    return this.wasm.exports.wezterm_is_alt_screen(this.assertAlive()) !== 0;
  }

  public get isMouseGrabbed(): boolean {
    return this.wasm.exports.wezterm_is_mouse_grabbed(this.assertAlive()) !== 0;
  }

  public getTitle(): string {
    const ptr = this.assertAlive();
    const ex = this.wasm.exports;
    const len = ex.wezterm_title_len(ptr);
    if (len === 0) return '';
    const titlePtr = ex.wezterm_title_ptr(ptr);
    return textDecoder.decode(new Uint8Array(ex.memory.buffer, titlePtr, len));
  }

  public takeTitleChanged(): boolean {
    return this.wasm.exports.wezterm_take_title_changed(this.assertAlive()) !== 0;
  }

  public takeBellCount(): number {
    return this.wasm.exports.wezterm_take_bell_count(this.assertAlive());
  }

  public takeClipboard(): string | null {
    const ptr = this.assertAlive();
    const ex = this.wasm.exports;
    const len = ex.wezterm_take_clipboard(ptr);
    if (len === 0) return null;
    const clipPtr = ex.wezterm_clipboard_ptr(ptr);
    return textDecoder.decode(new Uint8Array(ex.memory.buffer, clipPtr, len));
  }

  public applyTheme(theme: ITheme): void {
    const ptr = this.assertAlive();
    const ex = this.wasm.exports;
    const fg = parseCssColor(theme.foreground) ?? [205, 214, 244];
    const bg = parseCssColor(theme.background) ?? [30, 30, 46];
    const curBg = parseCssColor(theme.cursor) ?? [245, 224, 220];
    const curFg = parseCssColor(theme.cursorAccent) ?? bg;

    ex.wezterm_set_default_colors(
      ptr,
      fg[0],
      fg[1],
      fg[2],
      bg[0],
      bg[1],
      bg[2],
      curBg[0],
      curBg[1],
      curBg[2],
      curFg[0],
      curFg[1],
      curFg[2],
    );

    const ansiKeys: (keyof ITheme)[] = [
      'black',
      'red',
      'green',
      'yellow',
      'blue',
      'magenta',
      'cyan',
      'white',
      'brightBlack',
      'brightRed',
      'brightGreen',
      'brightYellow',
      'brightBlue',
      'brightMagenta',
      'brightCyan',
      'brightWhite',
    ];
    for (let i = 0; i < ansiKeys.length; i++) {
      const rgb = parseCssColor(theme[ansiKeys[i]]);
      if (rgb) {
        ex.wezterm_set_palette_color(ptr, i, rgb[0], rgb[1], rgb[2]);
      }
    }
  }

  /**
   * Computes/updates the packed RenderState snapshot in WASM linear memory
   * and returns direct zero-copy typed array views over it.
   */
  public renderUpdate(viewportOffset = 0): RenderSnapshot {
    const ptr = this.assertAlive();
    const ex = this.wasm.exports;
    const dirty = ex.wezterm_render_update(ptr, Math.max(0, Math.floor(viewportOffset)));
    const cols = ex.wezterm_get_cols(ptr);
    const rows = ex.wezterm_get_rows(ptr);
    const cellsPtr = ex.wezterm_render_cells_ptr(ptr);
    const dirtyPtr = ex.wezterm_render_dirty_rows_ptr(ptr);
    const poolPtr = ex.wezterm_render_grapheme_pool_ptr(ptr);
    const poolLen = ex.wezterm_render_grapheme_pool_len(ptr);

    const buf = ex.memory.buffer;
    const cellsByteLen = cols * rows * RENDER_CELL_STRIDE;

    return {
      dirty,
      cols,
      rows,
      cellsData: new DataView(buf, cellsPtr, cellsByteLen),
      cellsBytes: new Uint8Array(buf, cellsPtr, cellsByteLen),
      dirtyRows: new Uint8Array(buf, dirtyPtr, rows),
      graphemePool: poolLen > 0 ? new Uint8Array(buf, poolPtr, poolLen) : new Uint8Array(0),
      cursorX: ex.wezterm_render_cursor_x(ptr),
      cursorY: ex.wezterm_render_cursor_y(ptr),
      cursorVisible: ex.wezterm_render_cursor_visible(ptr) !== 0,
      cursorShape: ex.wezterm_render_cursor_shape(ptr),
      bgRgb: ex.wezterm_get_bg_rgb(ptr),
      fgRgb: ex.wezterm_get_fg_rgb(ptr),
    };
  }

  public renderMarkClean(): void {
    this.wasm.exports.wezterm_render_mark_clean(this.assertAlive());
  }

  public getLineText(physLineIndex: number): string {
    const ptr = this.assertAlive();
    const ex = this.wasm.exports;
    const maxLen = Math.max(4096, this.cols * 16);
    const bufPtr = this.wasm.ensureScratch(maxLen);
    const len = ex.wezterm_get_line_text(ptr, physLineIndex, bufPtr, maxLen);
    if (len === 0) return '';
    return textDecoder.decode(new Uint8Array(ex.memory.buffer, bufPtr, len));
  }

  public getLineIsWrapped(physLineIndex: number): boolean {
    return this.wasm.exports.wezterm_get_line_is_wrapped(this.assertAlive(), physLineIndex) !== 0;
  }

  public getHyperlinkAt(col: number, row: number, viewportOffset = 0): string | null {
    const ptr = this.assertAlive();
    const ex = this.wasm.exports;
    const maxLen = 4096;
    const bufPtr = this.wasm.ensureScratch(maxLen);
    const len = ex.wezterm_get_hyperlink_at(ptr, col, row, viewportOffset, bufPtr, maxLen);
    if (len === 0) return null;
    return textDecoder.decode(new Uint8Array(ex.memory.buffer, bufPtr, len));
  }

  public dispose(): void {
    if (this.ptr !== 0) {
      this.wasm.exports.wezterm_free_terminal(this.ptr);
      this.ptr = 0;
    }
  }
}

/**
 * Initialize and cache the global `wezterm-vt.wasm` module.
 * Call `await init()` once before instantiating `new Terminal(...)`.
 */
export async function init(source?: WasmInitSource): Promise<WezTermWasm> {
  if (source !== undefined) {
    defaultWasmInstance = await WezTermWasm.load(source);
    defaultInitPromise = Promise.resolve(defaultWasmInstance);
    return defaultWasmInstance;
  }
  if (defaultWasmInstance) {
    return defaultWasmInstance;
  }
  if (!defaultInitPromise) {
    defaultInitPromise = WezTermWasm.load().then((wasm) => {
      defaultWasmInstance = wasm;
      return wasm;
    });
  }
  return defaultInitPromise;
}

export function getDefaultWasm(): WezTermWasm {
  if (!defaultWasmInstance) {
    throw new Error(
      'WezTerm WASM is not initialized. Call `await init()` before creating a Terminal.',
    );
  }
  return defaultWasmInstance;
}
