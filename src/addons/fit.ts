/**
 * xterm.js-compatible FitAddon for wezterm-web.
 * Dynamically measures the container element and resizes the terminal to fit.
 */

import type { IDisposable, ITerminalAddon, ITerminalLike } from '../types';

export interface ITerminalDimensions {
  cols: number;
  rows: number;
}

export class FitAddon implements ITerminalAddon {
  private terminal?: ITerminalLike;
  private resizeObserver?: ResizeObserver;

  public activate(terminal: ITerminalLike): void {
    this.terminal = terminal;
  }

  public dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    this.terminal = undefined;
  }

  public proposeDimensions(): ITerminalDimensions | undefined {
    const term = this.terminal;
    if (!term || !term.element) return undefined;

    const parent = term.element.parentElement || term.element;
    const style = window.getComputedStyle(parent);
    const padX = parseFloat(style.paddingLeft || '0') + parseFloat(style.paddingRight || '0');
    const padY = parseFloat(style.paddingTop || '0') + parseFloat(style.paddingBottom || '0');

    const availableWidth = Math.max(0, parent.clientWidth - padX);
    const availableHeight = Math.max(0, parent.clientHeight - padY);
    if (availableWidth === 0 || availableHeight === 0) return undefined;

    const metrics = term.getCellMetrics();
    if (metrics.width <= 0 || metrics.height <= 0) return undefined;

    const cols = Math.max(2, Math.floor(availableWidth / metrics.width));
    const rows = Math.max(1, Math.floor(availableHeight / metrics.height));
    return { cols, rows };
  }

  public fit(): void {
    const dims = this.proposeDimensions();
    if (!dims || !this.terminal) return;
    if (dims.cols !== this.terminal.cols || dims.rows !== this.terminal.rows) {
      this.terminal.resize(dims.cols, dims.rows);
    }
  }

  /**
   * Automatically calls `fit()` whenever the terminal container resizes.
   */
  public observeResize(): IDisposable {
    this.resizeObserver?.disconnect();
    const target = this.terminal?.element?.parentElement || this.terminal?.element;
    if (!target || typeof ResizeObserver === 'undefined') {
      return { dispose: () => {} };
    }

    let rafId = 0;
    const observer = new ResizeObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        this.fit();
      });
    });
    observer.observe(target);
    this.resizeObserver = observer;

    return {
      dispose: () => {
        if (rafId) cancelAnimationFrame(rafId);
        observer.disconnect();
        if (this.resizeObserver === observer) {
          this.resizeObserver = undefined;
        }
      },
    };
  }
}
