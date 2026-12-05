/**
 * wezterm-web — WezTerm's native Rust terminal emulator core compiled to WebAssembly
 * with an xterm.js-compatible API and 60fps HTML5 Canvas 2D renderer.
 */

export { init, WezTermWasm, WezTermHandle, parseCssColor } from './wasm';
export type { WasmInitSource, RenderSnapshot, WezTermWasmExports } from './wasm';
export {
  CELL_FLAG_BOLD,
  CELL_FLAG_DIM,
  CELL_FLAG_ITALIC,
  CELL_FLAG_INVERSE,
  CELL_FLAG_INVISIBLE,
  CELL_FLAG_STRIKETHROUGH,
  CELL_FLAG_OVERLINE,
  CELL_FLAG_BLINK,
  CELL_FLAG_GRAPHEME,
  CELL_FLAG_HYPERLINK,
  CELL_FLAG_CUSTOM_UNDERLINE_COLOR,
  CELL_FLAG_DEFAULT_BG,
  MODE_APP_CURSOR,
  MODE_APP_KEYPAD,
  MODE_BRACKETED_PASTE,
  MODE_MOUSE_TRACKING,
  MODE_MOUSE_BUTTON_EVENT,
  MODE_MOUSE_ANY_EVENT,
  MODE_MOUSE_SGR,
  MODE_MOUSE_SGR_PIXELS,
  MODE_FOCUS_TRACKING,
  MODE_ALT_SCREEN,
  MODE_CURSOR_VISIBLE,
  MODE_INSERT_MODE,
  MODE_ORIGIN_MODE,
  MODE_AUTO_WRAP,
  MODE_KITTY_KEYBOARD,
  MODE_REVERSE_VIDEO,
  RENDER_CLEAN,
  RENDER_DIRTY_PARTIAL,
  RENDER_DIRTY_FULL,
  RENDER_CELL_STRIDE,
  KEY_KIND_CHAR,
  KEY_KIND_ENTER,
  KEY_KIND_TAB,
  KEY_KIND_BACKSPACE,
  KEY_KIND_ESCAPE,
  KEY_KIND_UP,
  KEY_KIND_DOWN,
  KEY_KIND_RIGHT,
  KEY_KIND_LEFT,
  KEY_KIND_HOME,
  KEY_KIND_END,
  KEY_KIND_PAGE_UP,
  KEY_KIND_PAGE_DOWN,
  KEY_KIND_INSERT,
  KEY_KIND_DELETE,
  KEY_KIND_FUNCTION,
  MOD_SHIFT,
  MOD_ALT,
  MOD_CTRL,
  MOD_SUPER,
} from './wasm';

export { Terminal } from './terminal';
export { CanvasRenderer } from './renderer';
export { SelectionManager } from './selection-manager';
export { FitAddon } from './addons/fit';
export type { ITerminalDimensions } from './addons/fit';

export { DEFAULT_THEME, EventEmitter } from './types';
export type {
  IDisposable,
  IEvent,
  CursorStyle,
  ITheme,
  ITerminalOptions,
  ITerminalAddon,
  ITerminalLike,
  CellMetrics,
  IBufferLine,
  IBuffer,
  IBufferNamespace,
  IKeyEvent,
  IResizeEvent,
  IRenderEvent,
  SelectionCoords,
} from './types';
