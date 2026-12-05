/**
 * xterm.js-compatible public TypeScript interfaces for wezterm-web.
 */

export interface IDisposable {
  dispose(): void;
}

export type IEvent<T, U = void> = (listener: (arg1: T, arg2: U) => void) => IDisposable;

export class EventEmitter<T> {
  private listeners = new Set<(arg: T) => void>();

  public readonly event: IEvent<T> = (listener: (arg: T) => void): IDisposable => {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  };

  public fire(arg: T): void {
    for (const listener of [...this.listeners]) {
      listener(arg);
    }
  }

  public dispose(): void {
    this.listeners.clear();
  }
}

export type CursorStyle = 'block' | 'underline' | 'bar';

export interface ITheme {
  foreground?: string;
  background?: string;
  cursor?: string;
  cursorAccent?: string;
  selectionBackground?: string;
  selectionForeground?: string;
  black?: string;
  red?: string;
  green?: string;
  yellow?: string;
  blue?: string;
  magenta?: string;
  cyan?: string;
  white?: string;
  brightBlack?: string;
  brightRed?: string;
  brightGreen?: string;
  brightYellow?: string;
  brightBlue?: string;
  brightMagenta?: string;
  brightCyan?: string;
  brightWhite?: string;
}

export interface ITerminalOptions {
  /** Initial number of columns (default: 80). */
  cols?: number;
  /** Initial number of rows (default: 24). */
  rows?: number;
  /** Whether the cursor blinks (default: false). */
  cursorBlink?: boolean;
  /** Default cursor shape (default: 'block'). */
  cursorStyle?: CursorStyle;
  /** Font family CSS string (default: 'monospace'). */
  fontFamily?: string;
  /** Font size in CSS pixels (default: 14). */
  fontSize?: number;
  /** Line height multiplier (default: 1.0, matching WezTerm and xterm.js). */
  lineHeight?: number;
  /** Extra horizontal letter spacing in pixels (default: 0). */
  letterSpacing?: number;
  /** Number of scrollback lines (default: 3500). */
  scrollback?: number;
  /** Terminal color theme (xterm.js compatible). */
  theme?: ITheme;
  /** Convert lone LF (\n) to CRLF (\r\n) on write() (default: false). */
  convertEol?: boolean;
  /** Disable user keyboard input (default: false). */
  disableStdin?: boolean;
  /** Allow transparent canvas background (default: false). */
  allowTransparency?: boolean;
  /** Scroll sensitivity multiplier for wheel scrolling (default: 1). */
  scrollSensitivity?: number;
  /** Allow OSC 52 clipboard write events to fire `onClipboard` (default: true). */
  allowOsc52?: boolean;
  /** Allow automatic terminal query responses (DSR/DA/XTVERSION/OSC 10-11) to emit on `onData` (default: true). Set false for read-only log viewers. */
  allowAnswerback?: boolean;
  /** Optional custom handler invoked when a user Ctrl/Cmd-clicks a validated OSC 8 hyperlink. */
  onLinkClick?: (uri: string, event: MouseEvent) => void;
  /** Optional hook to inspect, transform, or cancel paste payloads before sending to the PTY. Return `false` or `null` to cancel. */
  onBeforePaste?: (
    text: string,
    bracketedPasteActive: boolean,
  ) => string | false | null | undefined;
  /** Optional custom pre-loaded WezTermWasm instance. */
  wasm?: unknown;
}

export interface ITerminalAddon extends IDisposable {
  activate(terminal: ITerminalLike): void;
}

export interface ITerminalLike {
  cols: number;
  rows: number;
  element: HTMLElement | undefined;
  resize(cols: number, rows: number): void;
  getCellMetrics(): CellMetrics;
}

export interface CellMetrics {
  width: number;
  height: number;
  baseline: number;
}

export interface IBufferLine {
  readonly isWrapped: boolean;
  readonly length: number;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
}

export interface IBuffer {
  readonly type: 'normal' | 'alternate';
  readonly cursorY: number;
  readonly cursorX: number;
  readonly viewportY: number;
  readonly baseY: number;
  readonly length: number;
  getLine(y: number): IBufferLine | undefined;
}

export interface IBufferNamespace {
  readonly active: IBuffer;
}

export interface IKeyEvent {
  key: string;
  domEvent: KeyboardEvent;
}

export interface IResizeEvent {
  cols: number;
  rows: number;
}

export interface IRenderEvent {
  start: number;
  end: number;
}

export interface SelectionCoords {
  startCol: number;
  startRow: number; // absolute physical line index (0 = top of scrollback)
  endCol: number;
  endRow: number;
}

export const DEFAULT_THEME: Required<ITheme> = {
  foreground: '#cdd6f4',
  background: '#1e1e2e',
  cursor: '#f5e0dc',
  cursorAccent: '#1e1e2e',
  selectionBackground: 'rgba(137, 180, 250, 0.35)',
  selectionForeground: '',
  black: '#45475a',
  red: '#f38ba8',
  green: '#a6e3a1',
  yellow: '#f9e2af',
  blue: '#89b4fa',
  magenta: '#f5c2e7',
  cyan: '#94e2d5',
  white: '#bac2de',
  brightBlack: '#585b70',
  brightRed: '#f38ba8',
  brightGreen: '#a6e3a1',
  brightYellow: '#f9e2af',
  brightBlue: '#89b4fa',
  brightMagenta: '#f5c2e7',
  brightCyan: '#94e2d5',
  brightWhite: '#a6adc8',
};
