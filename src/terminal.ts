/**
 * xterm.js-compatible Terminal class powered by WezTerm's native Rust core
 * compiled to WebAssembly (`wezterm-vt.wasm`).
 */

import {
  encodeMouseToWasm,
  extractModifiers,
  mapDomMouseButton,
  mapKeyboardEvent,
} from './input-handler';
import { CanvasRenderer } from './renderer';
import { SelectionManager } from './selection-manager';
import {
  DEFAULT_THEME,
  EventEmitter,
  type CellMetrics,
  type CursorStyle,
  type IBuffer,
  type IBufferLine,
  type IBufferNamespace,
  type IDisposable,
  type IKeyEvent,
  type IRenderEvent,
  type IResizeEvent,
  type ITerminalAddon,
  type ITerminalLike,
  type ITerminalOptions,
  type ITheme,
} from './types';
import {
  getDefaultWasm,
  MODE_ALT_SCREEN,
  MODE_BRACKETED_PASTE,
  RENDER_CLEAN,
  WezTermHandle,
  WezTermWasm,
} from './wasm';

const DEFAULT_FONT_FAMILY =
  "'JetBrains Mono', 'Fira Code', 'Cascadia Code', Menlo, Monaco, Consolas, monospace";

// Strip ASCII/C1 control characters and Unicode bidi override/isolate controls
const UNSAFE_DISPLAY_CHARS_RE =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function sanitizeDisplayText(text: string, maxLen = 512): string {
  const cleaned = text.replace(UNSAFE_DISPLAY_CHARS_RE, '');
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function parseSafeHyperlink(uri: string | null): string | null {
  if (!uri) return null;
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    // Reject embedded credentials (e.g. https://trusted.com@evil.com) to prevent URL spoofing
    if (parsed.username !== '' || parsed.password !== '') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export class Terminal implements ITerminalLike, IDisposable {
  private readonly handle: WezTermHandle;
  private renderer?: CanvasRenderer;
  private readonly selection = new SelectionManager();
  private readonly addons: ITerminalAddon[] = [];
  private readonly domCleanups: Array<() => void> = [];

  private _options: Required<
    Omit<ITerminalOptions, 'wasm' | 'onLinkClick' | 'onBeforePaste'>
  > & {
    theme: Required<ITheme>;
    onLinkClick?: ITerminalOptions['onLinkClick'];
    onBeforePaste?: ITerminalOptions['onBeforePaste'];
  };
  private _element?: HTMLElement;
  private _textarea?: HTMLTextAreaElement;
  private _focused = false;
  private _disposed = false;
  private _viewportOffset = 0; // lines scrolled UP from bottom (0 = live bottom)
  private _rafId = 0;
  private _forceFullRender = true;
  private _cursorBlinkVisible = true;
  private _blinkTimer: ReturnType<typeof setInterval> | null = null;
  private _lastCursorX = -1;
  private _lastCursorY = -1;
  private _isComposing = false;
  private _mouseButtonsDown = 0;
  private _hoveredLink: string | null = null;
  private _hoveredLinkRow = -1;
  private _hoveredLinkCol = -1;
  private _customKeyHandler?: (event: KeyboardEvent) => boolean;

  // Event emitters (xterm.js-compatible)
  private readonly _onData = new EventEmitter<string>();
  private readonly _onBinary = new EventEmitter<string>();
  private readonly _onKey = new EventEmitter<IKeyEvent>();
  private readonly _onResize = new EventEmitter<IResizeEvent>();
  private readonly _onTitleChange = new EventEmitter<string>();
  private readonly _onBell = new EventEmitter<void>();
  private readonly _onScroll = new EventEmitter<number>();
  private readonly _onSelectionChange = new EventEmitter<void>();
  private readonly _onCursorMove = new EventEmitter<void>();
  private readonly _onRender = new EventEmitter<IRenderEvent>();
  private readonly _onClipboard = new EventEmitter<string>();

  public readonly onData = this._onData.event;
  public readonly onBinary = this._onBinary.event;
  public readonly onKey = this._onKey.event;
  public readonly onResize = this._onResize.event;
  public readonly onTitleChange = this._onTitleChange.event;
  public readonly onBell = this._onBell.event;
  public readonly onScroll = this._onScroll.event;
  public readonly onSelectionChange = this._onSelectionChange.event;
  public readonly onCursorMove = this._onCursorMove.event;
  public readonly onRender = this._onRender.event;
  /** Fires on OSC 52 clipboard write sequences from the terminal application. */
  public readonly onClipboard = this._onClipboard.event;

  public readonly buffer: IBufferNamespace;

  constructor(options: ITerminalOptions = {}) {
    const wasm =
      options.wasm instanceof WezTermWasm ? options.wasm : getDefaultWasm();

    const mergedTheme: Required<ITheme> = {
      ...DEFAULT_THEME,
      ...(options.theme ?? {}),
    };

    this._options = {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
      cursorBlink: options.cursorBlink ?? false,
      cursorStyle: options.cursorStyle ?? 'block',
      fontFamily: options.fontFamily ?? DEFAULT_FONT_FAMILY,
      fontSize: options.fontSize ?? 14,
      lineHeight: options.lineHeight ?? 1.0,
      letterSpacing: options.letterSpacing ?? 0,
      scrollback: options.scrollback ?? 3500,
      theme: mergedTheme,
      convertEol: options.convertEol ?? false,
      disableStdin: options.disableStdin ?? false,
      allowTransparency: options.allowTransparency ?? false,
      scrollSensitivity: options.scrollSensitivity ?? 1,
      allowOsc52: options.allowOsc52 ?? true,
      allowAnswerback: options.allowAnswerback ?? true,
      onLinkClick: options.onLinkClick,
      onBeforePaste: options.onBeforePaste,
    };

    this.handle = wasm.createTerminal(
      this._options.cols,
      this._options.rows,
      this._options.scrollback,
    );
    this.handle.applyTheme(this._options.theme);

    const self = this;
    const activeBuffer: IBuffer = {
      get type(): 'normal' | 'alternate' {
        return self.handle.isAltScreen ? 'alternate' : 'normal';
      },
      get cursorX(): number {
        return self.handle.cursorX;
      },
      get cursorY(): number {
        return self.handle.cursorY;
      },
      get baseY(): number {
        return self.handle.scrollbackLength;
      },
      get viewportY(): number {
        return Math.max(0, self.handle.scrollbackLength - self._viewportOffset);
      },
      get length(): number {
        return self.handle.totalLines;
      },
      getLine(y: number): IBufferLine | undefined {
        if (y < 0 || y >= self.handle.totalLines) return undefined;
        const text = self.handle.getLineText(y);
        const wrapped = self.handle.getLineIsWrapped(y);
        return {
          isWrapped: wrapped,
          length: self.handle.cols,
          translateToString(trimRight = true, startColumn = 0, endColumn?: number): string {
            const chars = Array.from(text);
            const sliced = chars.slice(startColumn, endColumn).join('');
            return trimRight ? sliced.replace(/\s+$/, '') : sliced;
          },
        };
      },
    };
    this.buffer = { active: activeBuffer };
  }

  public get cols(): number {
    return this.handle.cols;
  }

  public get rows(): number {
    return this.handle.rows;
  }

  public get element(): HTMLElement | undefined {
    return this._element;
  }

  public get textarea(): HTMLTextAreaElement | undefined {
    return this._textarea;
  }

  public get options(): ITerminalOptions {
    return this._options;
  }

  public get modes(): number {
    return this.handle.modes;
  }

  public get isAltScreen(): boolean {
    return (this.handle.modes & MODE_ALT_SCREEN) !== 0;
  }

  /** Access the underlying WezTerm WASM handle for advanced operations. */
  public get wasmHandle(): WezTermHandle {
    return this.handle;
  }

  public getCellMetrics(): CellMetrics {
    return this.renderer ? this.renderer.getCellMetrics() : { width: 9, height: 18, baseline: 14 };
  }

  public setTheme(theme: ITheme): void {
    this._options.theme = { ...this._options.theme, ...theme };
    this.handle.applyTheme(this._options.theme);
    this.renderer?.updateOptions({ theme: this._options.theme });
    if (this._element && !this._options.allowTransparency) {
      this._element.style.backgroundColor = this._options.theme.background;
    }
    this.scheduleRender(true);
  }

  public setFontSize(fontSize: number): void {
    this._options.fontSize = Math.max(6, fontSize);
    this.renderer?.updateOptions({ fontSize: this._options.fontSize });
    this.scheduleRender(true);
  }

  public setCursorStyle(style: CursorStyle): void {
    this._options.cursorStyle = style;
    this.renderer?.updateOptions({ cursorStyle: style });
    this.scheduleRender(true);
  }

  public setCursorBlink(blink: boolean): void {
    this._options.cursorBlink = blink;
    this.renderer?.updateOptions({ cursorBlink: blink });
    this.resetBlinkTimer();
    this.scheduleRender(true);
  }

  public open(parent: HTMLElement): void {
    if (this._disposed) {
      throw new Error('Cannot open a disposed Terminal');
    }

    const container = document.createElement('div');
    container.className = 'wezterm-web-terminal';
    container.style.position = 'relative';
    container.style.display = 'inline-block';
    container.style.overflow = 'hidden';
    container.style.userSelect = 'none';
    container.style.webkitUserSelect = 'none';
    if (!this._options.allowTransparency) {
      container.style.backgroundColor = this._options.theme.background;
    }

    const renderer = new CanvasRenderer({
      fontFamily: this._options.fontFamily,
      fontSize: this._options.fontSize,
      lineHeight: this._options.lineHeight,
      letterSpacing: this._options.letterSpacing,
      theme: this._options.theme,
      cursorStyle: this._options.cursorStyle,
      cursorBlink: this._options.cursorBlink,
      allowTransparency: this._options.allowTransparency,
    });
    renderer.resizeCanvas(this.cols, this.rows);

    const textarea = document.createElement('textarea');
    textarea.className = 'wezterm-web-textarea';
    textarea.setAttribute('aria-label', 'Terminal input');
    textarea.setAttribute('autocorrect', 'off');
    textarea.setAttribute('autocapitalize', 'off');
    textarea.setAttribute('autocomplete', 'off');
    textarea.setAttribute('spellcheck', 'false');
    textarea.style.position = 'absolute';
    textarea.style.top = '0';
    textarea.style.left = '0';
    textarea.style.width = '1px';
    textarea.style.height = '1px';
    textarea.style.opacity = '0';
    textarea.style.padding = '0';
    textarea.style.border = '0';
    textarea.style.margin = '0';
    textarea.style.overflow = 'hidden';
    textarea.style.resize = 'none';
    textarea.style.pointerEvents = 'none';

    container.appendChild(renderer.canvas);
    container.appendChild(textarea);
    parent.replaceChildren(container);

    this._element = container;
    this._textarea = textarea;
    this.renderer = renderer;

    const px = renderer.getPixelSize();
    this.handle.resize(this.cols, this.rows, px.width, px.height);

    this.attachDomListeners(container, renderer.canvas, textarea);
    this.resetBlinkTimer();
    this.scheduleRender(true);
  }

  public write(data: string | Uint8Array, callback?: () => void): void {
    if (this._disposed) return;

    let payload: string | Uint8Array = data;
    if (this._options.convertEol && typeof data === 'string') {
      payload = data.replace(/\r?\n/g, '\r\n');
    }

    this.handle.write(payload);
    this.flushTerminalSideEffects();

    // Keep viewport pinned to bottom if user hasn't scrolled up, or clamp if scrollback shrank
    const maxOffset = this.handle.scrollbackLength;
    if (this._viewportOffset > maxOffset) {
      this._viewportOffset = maxOffset;
    }

    this.scheduleRender(false);
    callback?.();
  }

  public writeln(data: string | Uint8Array, callback?: () => void): void {
    if (typeof data === 'string') {
      this.write(`${data}\r\n`, callback);
    } else {
      const combined = new Uint8Array(data.length + 2);
      combined.set(data, 0);
      combined[data.length] = 0x0d;
      combined[data.length + 1] = 0x0a;
      this.write(combined, callback);
    }
  }

  public resize(cols: number, rows: number): void {
    if (this._disposed) return;
    const nextCols = Math.max(1, Math.floor(cols));
    const nextRows = Math.max(1, Math.floor(rows));
    if (nextCols === this.cols && nextRows === this.rows) return;

    let pxW = 0;
    let pxH = 0;
    if (this.renderer) {
      this.renderer.resizeCanvas(nextCols, nextRows);
      const px = this.renderer.getPixelSize();
      pxW = px.width;
      pxH = px.height;
    }

    this.handle.resize(nextCols, nextRows, pxW, pxH);
    this._viewportOffset = Math.min(this._viewportOffset, this.handle.scrollbackLength);
    this._onResize.fire({ cols: nextCols, rows: nextRows });
    this.scheduleRender(true);
  }

  public reset(): void {
    if (this._disposed) return;
    this.handle.reset();
    this._viewportOffset = 0;
    if (this.selection.clear()) {
      this._onSelectionChange.fire();
    }
    this.flushTerminalSideEffects();
    this.scheduleRender(true);
  }

  public clear(): void {
    if (this._disposed) return;
    this.handle.clearScrollback();
    this._viewportOffset = 0;
    this.scheduleRender(true);
  }

  public focus(): void {
    this._textarea?.focus({ preventScroll: true });
  }

  public blur(): void {
    this._textarea?.blur();
  }

  public paste(data: string): void {
    if (this._disposed || this._options.disableStdin) return;
    let payload = data;
    if (this._options.onBeforePaste) {
      const isBracketed = (this.handle.modes & MODE_BRACKETED_PASTE) !== 0;
      const decision = this._options.onBeforePaste(payload, isBracketed);
      if (decision === false || decision === null) {
        return;
      }
      if (typeof decision === 'string') {
        payload = decision;
      }
    }
    this.handle.sendPaste(payload);
    this.flushOutputToData();
  }

  public scrollLines(amount: number): void {
    // Positive = scroll down (closer to bottom), negative = scroll up into scrollback
    const maxOffset = this.handle.scrollbackLength;
    const next = Math.max(0, Math.min(maxOffset, this._viewportOffset - Math.trunc(amount)));
    if (next !== this._viewportOffset) {
      this._viewportOffset = next;
      this._onScroll.fire(Math.max(0, maxOffset - this._viewportOffset));
      this.scheduleRender(true);
    }
  }

  public scrollPages(pageCount: number): void {
    this.scrollLines(pageCount * this.rows);
  }

  public scrollToTop(): void {
    const maxOffset = this.handle.scrollbackLength;
    if (this._viewportOffset !== maxOffset) {
      this._viewportOffset = maxOffset;
      this._onScroll.fire(0);
      this.scheduleRender(true);
    }
  }

  public scrollToBottom(): void {
    if (this._viewportOffset !== 0) {
      this._viewportOffset = 0;
      this._onScroll.fire(this.handle.scrollbackLength);
      this.scheduleRender(true);
    }
  }

  public scrollToLine(line: number): void {
    const maxOffset = this.handle.scrollbackLength;
    const clampedLine = Math.max(0, Math.min(maxOffset, Math.floor(line)));
    const nextOffset = maxOffset - clampedLine;
    if (nextOffset !== this._viewportOffset) {
      this._viewportOffset = nextOffset;
      this._onScroll.fire(clampedLine);
      this.scheduleRender(true);
    }
  }

  public hasSelection(): boolean {
    return this.selection.hasSelection();
  }

  public getSelection(): string {
    return this.selection.getSelectedText(this.handle);
  }

  public clearSelection(): void {
    if (this.selection.clear()) {
      this._onSelectionChange.fire();
      this.scheduleRender(true);
    }
  }

  public select(column: number, row: number, length: number): void {
    if (length <= 0) {
      this.clearSelection();
      return;
    }
    const endCol = Math.min(this.cols - 1, column + length - 1);
    this.selection.select(column, row, endCol, row);
    this._onSelectionChange.fire();
    this.scheduleRender(true);
  }

  public selectAll(): void {
    this.selection.selectAll(this.handle);
    this._onSelectionChange.fire();
    this.scheduleRender(true);
  }

  public selectLines(start: number, end: number): void {
    const lo = Math.max(0, Math.min(start, end));
    const hi = Math.min(this.handle.totalLines - 1, Math.max(start, end));
    this.selection.select(0, lo, Math.max(0, this.cols - 1), hi);
    this._onSelectionChange.fire();
    this.scheduleRender(true);
  }

  public loadAddon(addon: ITerminalAddon): void {
    this.addons.push(addon);
    addon.activate(this);
  }

  public attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
    this._customKeyHandler = handler;
  }

  public dispose(): void {
    if (this._disposed) return;
    this._disposed = true;

    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    if (this._blinkTimer) {
      clearInterval(this._blinkTimer);
      this._blinkTimer = null;
    }
    for (const cleanup of this.domCleanups) {
      cleanup();
    }
    this.domCleanups.length = 0;
    for (const addon of this.addons) {
      addon.dispose();
    }
    this.addons.length = 0;

    this._onData.dispose();
    this._onBinary.dispose();
    this._onKey.dispose();
    this._onResize.dispose();
    this._onTitleChange.dispose();
    this._onBell.dispose();
    this._onScroll.dispose();
    this._onSelectionChange.dispose();
    this._onCursorMove.dispose();
    this._onRender.dispose();
    this._onClipboard.dispose();

    this._element?.remove();
    this._element = undefined;
    this._textarea = undefined;
    this.renderer = undefined;
    this.handle.dispose();
  }

  // ============================================================================
  // Internal rendering & event plumbing
  // ============================================================================

  private flushOutputToData(): void {
    const out = this.handle.drainOutputText();
    if (out.length > 0) {
      this._onData.fire(out);
    }
  }

  private flushTerminalSideEffects(): void {
    // 1. Answerback responses (DSR, DA1/2, XTVERSION, OSC 10/11 queries, etc.)
    if (this._options.allowAnswerback) {
      this.flushOutputToData();
    } else {
      // Drain and discard generated responses in read-only / no-answerback mode
      this.handle.drainOutput();
    }

    // 2. Title changes (OSC 0 / 1 / 2)
    if (this.handle.takeTitleChanged()) {
      this._onTitleChange.fire(sanitizeDisplayText(this.handle.getTitle()));
    }

    // 3. Bell (BEL 0x07)
    const bells = this.handle.takeBellCount();
    for (let i = 0; i < bells; i++) {
      this._onBell.fire();
    }

    // 4. OSC 52 clipboard writes
    const clip = this.handle.takeClipboard();
    if (clip !== null && this._options.allowOsc52) {
      this._onClipboard.fire(clip);
    }
  }

  private scheduleRender(forceFull: boolean): void {
    if (forceFull) this._forceFullRender = true;
    if (this._rafId !== 0 || !this.renderer || typeof requestAnimationFrame === 'undefined') {
      return;
    }
    this._rafId = requestAnimationFrame(() => {
      this._rafId = 0;
      this.renderNow();
    });
  }

  private renderNow(): void {
    if (this._disposed || !this.renderer) return;

    const snapshot = this.handle.renderUpdate(this._viewportOffset);
    const needsDraw = this._forceFullRender || snapshot.dirty !== RENDER_CLEAN;

    if (snapshot.cursorX !== this._lastCursorX || snapshot.cursorY !== this._lastCursorY) {
      this._lastCursorX = snapshot.cursorX;
      this._lastCursorY = snapshot.cursorY;
      this._onCursorMove.fire();
    }

    if (!needsDraw) return;

    const viewportTopLine = Math.max(0, this.handle.scrollbackLength - this._viewportOffset);
    const range = this.renderer.render(snapshot, {
      forceFull: this._forceFullRender,
      focused: this._focused,
      cursorBlinkVisible: this._cursorBlinkVisible,
      selection: this.selection.getNormalized(),
      viewportTopLine,
      hoveredHyperlinkRow: this._hoveredLinkRow,
      hoveredHyperlinkCol: this._hoveredLinkCol,
    });

    this.handle.renderMarkClean();
    this._forceFullRender = false;

    if (range) {
      this._onRender.fire(range);
    }
  }

  private resetBlinkTimer(): void {
    if (this._blinkTimer) {
      clearInterval(this._blinkTimer);
      this._blinkTimer = null;
    }
    this._cursorBlinkVisible = true;
    if (this._options.cursorBlink && typeof setInterval !== 'undefined') {
      this._blinkTimer = setInterval(() => {
        if (this._focused) {
          this._cursorBlinkVisible = !this._cursorBlinkVisible;
          this.scheduleRender(true);
        }
      }, 530);
    }
  }

  private getCellFromMouseEvent(ev: MouseEvent): {
    col: number;
    row: number;
    xPixelOffset: number;
    yPixelOffset: number;
  } {
    const canvas = this.renderer!.canvas;
    const rect = canvas.getBoundingClientRect();
    const metrics = this.renderer!.getCellMetrics();
    const relX = Math.max(0, ev.clientX - rect.left);
    const relY = Math.max(0, ev.clientY - rect.top);
    const col = Math.max(0, Math.min(this.cols - 1, Math.floor(relX / metrics.width)));
    const row = Math.max(0, Math.min(this.rows - 1, Math.floor(relY / metrics.height)));
    return {
      col,
      row,
      xPixelOffset: relX - col * metrics.width,
      yPixelOffset: relY - row * metrics.height,
    };
  }

  private attachDomListeners(
    container: HTMLElement,
    canvas: HTMLCanvasElement,
    textarea: HTMLTextAreaElement,
  ): void {
    const on = <K extends keyof HTMLElementEventMap>(
      el: EventTarget,
      type: K | string,
      fn: EventListener,
      opts?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, fn, opts);
      this.domCleanups.push(() => el.removeEventListener(type, fn, opts));
    };

    // Focus / Blur
    on(textarea, 'focus', () => {
      this._focused = true;
      this.resetBlinkTimer();
      this.handle.focusChanged(true);
      this.flushOutputToData();
      this.scheduleRender(true);
    });

    on(textarea, 'blur', () => {
      this._focused = false;
      this.handle.focusChanged(false);
      this.flushOutputToData();
      this.scheduleRender(true);
    });

    // IME Composition
    on(textarea, 'compositionstart', () => {
      this._isComposing = true;
    });
    on(textarea, 'compositionend', ((ev: CompositionEvent) => {
      this._isComposing = false;
      if (ev.data && !this._options.disableStdin) {
        this._onData.fire(ev.data);
      }
      textarea.value = '';
    }) as EventListener);

    // Keyboard input
    on(textarea, 'keydown', ((ev: KeyboardEvent) => {
      if (this._isComposing || this._options.disableStdin) return;

      if (this._customKeyHandler && !this._customKeyHandler(ev)) {
        return;
      }

      // Copy selection on Ctrl+Shift+C or Cmd+C (when selection exists)
      const isCopy =
        ((ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === 'c') ||
          (ev.metaKey && !ev.ctrlKey && ev.key.toLowerCase() === 'c')) &&
        this.hasSelection();
      if (isCopy) {
        ev.preventDefault();
        const text = this.getSelection();
        if (text && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(text).catch(() => {});
        }
        return;
      }

      // Allow browser native paste shortcut (Ctrl+Shift+V / Cmd+V) to trigger 'paste' event
      if (
        (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === 'v') ||
        (ev.metaKey && !ev.ctrlKey && ev.key.toLowerCase() === 'v')
      ) {
        return;
      }

      // Shift+PageUp / Shift+PageDown local scrollback navigation
      if (ev.shiftKey && !ev.ctrlKey && !ev.altKey && !this.isAltScreen) {
        if (ev.key === 'PageUp') {
          ev.preventDefault();
          this.scrollPages(-1);
          return;
        }
        if (ev.key === 'PageDown') {
          ev.preventDefault();
          this.scrollPages(1);
          return;
        }
      }

      const mapped = mapKeyboardEvent(ev);
      if (!mapped) return;

      ev.preventDefault();
      this.resetBlinkTimer();

      if (this._viewportOffset > 0) {
        this.scrollToBottom();
      }
      if (this.selection.clear()) {
        this._onSelectionChange.fire();
        this.scheduleRender(true);
      }

      const mods = extractModifiers(ev);
      this.handle.keyDown(mapped.kind, mapped.codepoint, mods);
      const encoded = this.handle.drainOutputText();
      if (encoded.length > 0) {
        this._onKey.fire({ key: encoded, domEvent: ev });
        this._onData.fire(encoded);
      }
    }) as EventListener);

    // Fallback for mobile virtual keyboards that emit 'input' without useful keydown
    on(textarea, 'input', ((ev: Event) => {
      if (this._isComposing || this._options.disableStdin) return;
      const val = textarea.value;
      textarea.value = '';
      if (!val) return;
      const inputType = (ev as InputEvent).inputType;
      if (inputType === 'insertFromPaste' || val.includes('\n') || val.includes('\r')) {
        this.paste(val);
      } else {
        this._onData.fire(val);
      }
    }) as EventListener);

    // Clipboard Paste
    on(textarea, 'paste', ((ev: ClipboardEvent) => {
      if (this._options.disableStdin) return;
      const text = ev.clipboardData?.getData('text/plain');
      if (text) {
        ev.preventDefault();
        this.paste(text);
      }
    }) as EventListener);

    // Mouse down: focus + hyperlink click / mouse tracking / selection
    on(canvas, 'mousedown', ((ev: MouseEvent) => {
      this.focus();
      const { col, row, xPixelOffset, yPixelOffset } = this.getCellFromMouseEvent(ev);

      // Ctrl/Cmd-click on OSC 8 hyperlink
      if (ev.button === 0 && (ev.ctrlKey || ev.metaKey)) {
        const rawUri = this.handle.getHyperlinkAt(col, row, this._viewportOffset);
        const safeUri = parseSafeHyperlink(rawUri);
        if (safeUri) {
          ev.preventDefault();
          if (this._options.onLinkClick) {
            this._options.onLinkClick(safeUri, ev);
          } else {
            window.open(safeUri, '_blank', 'noopener,noreferrer');
          }
          return;
        }
      }

      // Forward to WezTerm native mouse tracking unless Shift overrides it
      if (this.handle.isMouseGrabbed && !ev.shiftKey) {
        ev.preventDefault();
        this._mouseButtonsDown |= 1 << ev.button;
        encodeMouseToWasm(
          this.handle,
          'press',
          col,
          row,
          xPixelOffset,
          yPixelOffset,
          mapDomMouseButton(ev.button),
          extractModifiers(ev),
        );
        this.flushOutputToData();
        return;
      }

      if (ev.button === 0) {
        ev.preventDefault();
        const physRow = Math.max(0, this.handle.scrollbackLength - this._viewportOffset) + row;
        this.selection.startSelection(this.handle, col, physRow, ev.detail);
        this._onSelectionChange.fire();
        this.scheduleRender(true);
      }
    }) as EventListener);

    on(window, 'mousemove', ((ev: MouseEvent) => {
      if (this._disposed || !this.renderer) return;

      if (this.selection.isSelecting) {
        const { col, row } = this.getCellFromMouseEvent(ev);
        const physRow = Math.max(0, this.handle.scrollbackLength - this._viewportOffset) + row;
        if (this.selection.updateSelection(this.handle, col, physRow)) {
          this._onSelectionChange.fire();
          this.scheduleRender(true);
        }
        return;
      }

      if (ev.target !== canvas) {
        if (this._hoveredLink !== null) {
          this._hoveredLink = null;
          this._hoveredLinkRow = -1;
          this._hoveredLinkCol = -1;
          canvas.style.cursor = 'text';
          this.scheduleRender(true);
        }
        return;
      }

      const { col, row, xPixelOffset, yPixelOffset } = this.getCellFromMouseEvent(ev);

      if (this.handle.isMouseGrabbed && !ev.shiftKey) {
        const activeBtn =
          this._mouseButtonsDown & 1
            ? 0
            : this._mouseButtonsDown & 2
              ? 1
              : this._mouseButtonsDown & 4
                ? 2
                : 7;
        encodeMouseToWasm(
          this.handle,
          'move',
          col,
          row,
          xPixelOffset,
          yPixelOffset,
          activeBtn,
          extractModifiers(ev),
        );
        this.flushOutputToData();
        return;
      }

      // Check OSC 8 hyperlink hover (only show link UI for safe http/https URLs)
      const uri = parseSafeHyperlink(
        this.handle.getHyperlinkAt(col, row, this._viewportOffset),
      );
      if (uri !== this._hoveredLink || row !== this._hoveredLinkRow) {
        this._hoveredLink = uri;
        this._hoveredLinkRow = uri ? row : -1;
        this._hoveredLinkCol = uri ? col : -1;
        canvas.style.cursor = uri ? 'pointer' : 'text';
        canvas.title = uri
          ? `${sanitizeDisplayText(uri, 256)} (Ctrl/Cmd+Click to open)`
          : '';
        this.scheduleRender(true);
      }
    }) as EventListener);

    on(window, 'mouseup', ((ev: MouseEvent) => {
      if (this._disposed || !this.renderer) return;

      if (this._mouseButtonsDown !== 0 && this.handle.isMouseGrabbed && !ev.shiftKey) {
        this._mouseButtonsDown &= ~(1 << ev.button);
        const { col, row, xPixelOffset, yPixelOffset } = this.getCellFromMouseEvent(ev);
        encodeMouseToWasm(
          this.handle,
          'release',
          col,
          row,
          xPixelOffset,
          yPixelOffset,
          mapDomMouseButton(ev.button),
          extractModifiers(ev),
        );
        this.flushOutputToData();
      }

      if (this.selection.isSelecting) {
        this.selection.endSelection();
        this._onSelectionChange.fire();
      }
    }) as EventListener);

    // Wheel scrolling (mouse tracking OR local scrollback)
    on(
      container,
      'wheel',
      ((ev: WheelEvent) => {
        ev.preventDefault();
        const { col, row, xPixelOffset, yPixelOffset } = this.getCellFromMouseEvent(ev);
        const delta = ev.deltaY;
        if (delta === 0) return;

        if (this.handle.isMouseGrabbed && !ev.shiftKey) {
          encodeMouseToWasm(
            this.handle,
            'wheel',
            col,
            row,
            xPixelOffset,
            yPixelOffset,
            delta < 0 ? -1 : 1,
            extractModifiers(ev),
          );
          this.flushOutputToData();
          return;
        }

        const lines = Math.max(1, Math.round(Math.abs(delta) / 30)) * this._options.scrollSensitivity;
        this.scrollLines(delta < 0 ? -lines : lines);
      }) as EventListener,
      { passive: false },
    );
  }
}
