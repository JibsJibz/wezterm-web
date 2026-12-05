/**
 * High-DPI 60fps HTML5 Canvas 2D renderer for WezTerm's packed RenderSnapshot.
 */

import { drawCustomGlyph } from './custom-glyphs';
import type { CellMetrics, CursorStyle, ITheme, SelectionCoords } from './types';
import { DEFAULT_THEME } from './types';
import {
  CELL_FLAG_BOLD,
  CELL_FLAG_CUSTOM_UNDERLINE_COLOR,
  CELL_FLAG_DEFAULT_BG,
  CELL_FLAG_DIM,
  CELL_FLAG_GRAPHEME,
  CELL_FLAG_HYPERLINK,
  CELL_FLAG_INVISIBLE,
  CELL_FLAG_ITALIC,
  CELL_FLAG_OVERLINE,
  CELL_FLAG_STRIKETHROUGH,
  RENDER_CELL_STRIDE,
  RENDER_DIRTY_FULL,
  type RenderSnapshot,
} from './wasm';

export interface RendererOptions {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  theme: ITheme;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  allowTransparency: boolean;
}

const textDecoder = new TextDecoder();

function rgbHex(r: number, g: number, b: number): string {
  return `rgb(${r},${g},${b})`;
}

function u32ToRgbCss(rgb: number): string {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return `rgb(${r},${g},${b})`;
}

export class CanvasRenderer {
  public readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private options: RendererOptions;
  private metrics: CellMetrics = { width: 9, height: 18, baseline: 14 };
  private dpr = 1;
  private cols = 80;
  private rows = 24;
  private lastCursorRow = -1;
  private fontCache = new Map<string, string>();

  constructor(options: RendererOptions) {
    this.options = { ...options };
    this.canvas = document.createElement('canvas');
    this.canvas.style.display = 'block';
    this.canvas.style.outline = 'none';
    this.canvas.setAttribute('aria-hidden', 'true');

    const ctx = this.canvas.getContext('2d', {
      alpha: options.allowTransparency,
    });
    if (!ctx) {
      throw new Error('Could not initialize 2D canvas context');
    }
    this.ctx = ctx;
    this.measureFont();
  }

  public getCellMetrics(): CellMetrics {
    return { ...this.metrics };
  }

  public updateOptions(partial: Partial<RendererOptions>): void {
    const fontChanged =
      (partial.fontFamily !== undefined && partial.fontFamily !== this.options.fontFamily) ||
      (partial.fontSize !== undefined && partial.fontSize !== this.options.fontSize) ||
      (partial.lineHeight !== undefined && partial.lineHeight !== this.options.lineHeight) ||
      (partial.letterSpacing !== undefined && partial.letterSpacing !== this.options.letterSpacing);

    this.options = { ...this.options, ...partial };
    if (fontChanged) {
      this.fontCache.clear();
      this.measureFont();
      this.resizeCanvas(this.cols, this.rows);
    }
  }

  public measureFont(): CellMetrics {
    const ctx = this.ctx;
    ctx.font = this.buildFont(false, false);
    const sample = ctx.measureText('MMMMMMMMMM');
    const measuredWidth = sample.width / 10;
    const width = Math.max(1, Math.ceil(measuredWidth + this.options.letterSpacing));

    const ascent =
      sample.fontBoundingBoxAscent || sample.actualBoundingBoxAscent || this.options.fontSize * 0.8;
    const descent =
      sample.fontBoundingBoxDescent ||
      sample.actualBoundingBoxDescent ||
      this.options.fontSize * 0.2;
    const rawHeight = ascent + descent;
    const height = Math.max(
      1,
      Math.ceil(Math.max(rawHeight, this.options.fontSize) * this.options.lineHeight),
    );
    const leading = Math.max(0, height - rawHeight);
    const baseline = Math.round(ascent + leading * 0.5);

    this.metrics = { width, height, baseline };
    return this.metrics;
  }

  public resizeCanvas(cols: number, rows: number): void {
    this.cols = Math.max(1, cols);
    this.rows = Math.max(1, rows);
    this.dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

    const cssWidth = this.cols * this.metrics.width;
    const cssHeight = this.rows * this.metrics.height;

    this.canvas.style.width = `${cssWidth}px`;
    this.canvas.style.height = `${cssHeight}px`;
    this.canvas.width = Math.max(1, Math.round(cssWidth * this.dpr));
    this.canvas.height = Math.max(1, Math.round(cssHeight * this.dpr));

    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.ctx.textBaseline = 'alphabetic';
  }

  public getPixelSize(): { width: number; height: number } {
    return {
      width: this.cols * this.metrics.width,
      height: this.rows * this.metrics.height,
    };
  }

  private buildFont(bold: boolean, italic: boolean): string {
    const key = `${bold ? 'b' : ''}${italic ? 'i' : ''}`;
    let cached = this.fontCache.get(key);
    if (!cached) {
      const style = italic ? 'italic ' : '';
      const weight = bold ? '700 ' : '400 ';
      cached = `${style}${weight}${this.options.fontSize}px ${this.options.fontFamily}`;
      this.fontCache.set(key, cached);
    }
    return cached;
  }

  public render(
    snapshot: RenderSnapshot,
    options: {
      forceFull?: boolean;
      focused: boolean;
      cursorBlinkVisible: boolean;
      selection: SelectionCoords | null;
      viewportTopLine: number;
      hoveredHyperlinkRow?: number;
      hoveredHyperlinkCol?: number;
    },
  ): { start: number; end: number } | null {
    const { cols, rows, cellsData, cellsBytes, dirtyRows, graphemePool } = snapshot;

    if (cols !== this.cols || rows !== this.rows) {
      this.resizeCanvas(cols, rows);
      options.forceFull = true;
    }

    const currentDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    if (currentDpr !== this.dpr) {
      this.resizeCanvas(cols, rows);
      options.forceFull = true;
    }

    const full = Boolean(options.forceFull) || snapshot.dirty === RENDER_DIRTY_FULL;
    const ctx = this.ctx;
    const dpr = this.dpr;
    const snap = (v: number) => Math.round(v * dpr) / dpr;
    const { width: cellW, height: cellH, baseline } = this.metrics;
    const defaultBgCss = u32ToRgbCss(snapshot.bgRgb);
    const canvasW = this.canvas.width;
    const canvasH = this.canvas.height;

    if (full) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (this.options.allowTransparency) {
        ctx.clearRect(0, 0, canvasW, canvasH);
      } else {
        ctx.fillStyle = defaultBgCss;
        ctx.fillRect(0, 0, canvasW, canvasH);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    let minDirty = rows;
    let maxDirty = -1;

    const sel = options.selection;
    const selBg =
      this.options.theme.selectionBackground || DEFAULT_THEME.selectionBackground;
    const selFg = this.options.theme.selectionForeground || '';

    for (let row = 0; row < rows; row++) {
      const isCursorRow = row === snapshot.cursorY || row === this.lastCursorRow;
      const shouldDraw = full || dirtyRows[row] !== 0 || isCursorRow || sel !== null;
      if (!shouldDraw) continue;

      if (row < minDirty) minDirty = row;
      if (row > maxDirty) maxDirty = row;

      const y = row * cellH;
      const devY0 = Math.round(y * dpr);
      const devY1 = Math.round((y + cellH) * dpr);
      const devH = devY1 - devY0;
      const ry0 = devY0 / dpr;
      const ry1 = devY1 / dpr;
      const rowOffset = row * cols * RENDER_CELL_STRIDE;

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      // Clear row background in exact device pixels
      if (!full) {
        if (this.options.allowTransparency) {
          ctx.clearRect(0, devY0, canvasW, devH);
        } else {
          ctx.fillStyle = defaultBgCss;
          ctx.fillRect(0, devY0, canvasW, devH);
        }
      }

      // Pass 1: Batched non-default cell backgrounds in exact device pixels (no DPR seams)
      let col = 0;
      while (col < cols) {
        const off = rowOffset + col * RENDER_CELL_STRIDE;
        const flags = cellsData.getUint16(off + 12, true);
        if ((flags & CELL_FLAG_DEFAULT_BG) !== 0) {
          col++;
          continue;
        }
        const r = cellsBytes[off + 8];
        const g = cellsBytes[off + 9];
        const b = cellsBytes[off + 10];
        let span = 1;
        while (col + span < cols) {
          const nextOff = rowOffset + (col + span) * RENDER_CELL_STRIDE;
          const nextFlags = cellsData.getUint16(nextOff + 12, true);
          if (
            (nextFlags & CELL_FLAG_DEFAULT_BG) === 0 &&
            cellsBytes[nextOff + 8] === r &&
            cellsBytes[nextOff + 9] === g &&
            cellsBytes[nextOff + 10] === b
          ) {
            span++;
          } else {
            break;
          }
        }
        const devBx0 = Math.round(col * cellW * dpr);
        const devBx1 = Math.round((col + span) * cellW * dpr);
        ctx.fillStyle = rgbHex(r, g, b);
        ctx.fillRect(devBx0, devY0, devBx1 - devBx0, devH);
        col += span;
      }

      // Selection highlight pass (under text) in exact device pixels
      const physRow = options.viewportTopLine + row;
      let selStart = -1;
      let selEnd = -1;
      if (sel && physRow >= sel.startRow && physRow <= sel.endRow) {
        selStart = physRow === sel.startRow ? sel.startCol : 0;
        selEnd = physRow === sel.endRow ? sel.endCol : cols - 1;
        if (selEnd >= selStart) {
          const devSx0 = Math.round(selStart * cellW * dpr);
          const devSx1 = Math.round((selEnd + 1) * cellW * dpr);
          ctx.fillStyle = selBg;
          ctx.fillRect(devSx0, devY0, devSx1 - devSx0, devH);
        }
      }

      // Clip glyphs & decorations to exact device-pixel row bounds so antialiasing
      // halos, tall glyphs, or underlines can never bleed into adjacent rows.
      ctx.beginPath();
      ctx.rect(0, devY0, canvasW, devH);
      ctx.clip();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Pass 2: Glyphs & decorations
      let lastFont = '';
      for (let c = 0; c < cols; c++) {
        const off = rowOffset + c * RENDER_CELL_STRIDE;
        const width = cellsBytes[off + 7];
        if (width === 0) continue; // wide character continuation cell

        const codepoint = cellsData.getUint32(off, true);
        const flags = cellsData.getUint16(off + 12, true);
        const underlineStyle = cellsBytes[off + 11];
        const isGrapheme = (flags & CELL_FLAG_GRAPHEME) !== 0;

        const isSpace = !isGrapheme && (codepoint === 0x20 || codepoint === 0);
        const hasDecorations =
          underlineStyle !== 0 ||
          (flags & (CELL_FLAG_STRIKETHROUGH | CELL_FLAG_OVERLINE | CELL_FLAG_HYPERLINK)) !== 0;

        if (isSpace && !hasDecorations) continue;
        if ((flags & CELL_FLAG_INVISIBLE) !== 0 && !hasDecorations) continue;

        const fgR = cellsBytes[off + 4];
        const fgG = cellsBytes[off + 5];
        const fgB = cellsBytes[off + 6];
        const inSelection = selStart !== -1 && c >= selStart && c <= selEnd;
        const fgCss = inSelection && selFg ? selFg : rgbHex(fgR, fgG, fgB);

        const bold = (flags & CELL_FLAG_BOLD) !== 0;
        const italic = (flags & CELL_FLAG_ITALIC) !== 0;
        const dim = (flags & CELL_FLAG_DIM) !== 0;
        const x = c * cellW;
        const spanW = width * cellW;

        if (!isSpace && (flags & CELL_FLAG_INVISIBLE) === 0) {
          ctx.fillStyle = fgCss;
          if (dim) ctx.globalAlpha = 0.55;

          const renderedCustom =
            !isGrapheme &&
            codepoint >= 0x2500 &&
            codepoint <= 0x259f &&
            drawCustomGlyph(ctx, codepoint, snap(x), ry0, snap(x + spanW), ry1, dpr);

          if (!renderedCustom) {
            const font = this.buildFont(bold, italic);
            if (font !== lastFont) {
              ctx.font = font;
              lastFont = font;
            }

            let text: string;
            if (isGrapheme) {
              const len = cellsData.getUint16(off + 14, true);
              text = textDecoder.decode(graphemePool.subarray(codepoint, codepoint + len));
            } else {
              text = String.fromCodePoint(codepoint);
            }

            ctx.fillText(text, x, y + baseline);
          }

          if (dim) ctx.globalAlpha = 1;
        }

        // Underlines (Single, Double, Curly, Dotted, Dashed + SGR 58 color)
        if (underlineStyle !== 0) {
          const ulCss =
            (flags & CELL_FLAG_CUSTOM_UNDERLINE_COLOR) !== 0
              ? rgbHex(cellsBytes[off + 16], cellsBytes[off + 17], cellsBytes[off + 18])
              : fgCss;
          const ulY = Math.min(y + cellH - 2, y + baseline + 2);
          this.drawUnderline(ctx, underlineStyle, x, ulY, spanW, ulCss);
        } else if (
          (flags & CELL_FLAG_HYPERLINK) !== 0 &&
          options.hoveredHyperlinkRow === row
        ) {
          const ulY = Math.min(y + cellH - 2, y + baseline + 2);
          this.drawUnderline(ctx, 1, x, ulY, spanW, fgCss);
        }

        // Strikethrough
        if ((flags & CELL_FLAG_STRIKETHROUGH) !== 0) {
          ctx.fillStyle = fgCss;
          const linePx = Math.max(1, Math.round(dpr)) / dpr;
          const strikeY = snap(y + baseline - this.options.fontSize * 0.32);
          ctx.fillRect(snap(x), strikeY, snap(x + spanW) - snap(x), linePx);
        }

        // Overline
        if ((flags & CELL_FLAG_OVERLINE) !== 0) {
          ctx.fillStyle = fgCss;
          const linePx = Math.max(1, Math.round(dpr)) / dpr;
          ctx.fillRect(snap(x), snap(ry0 + linePx), snap(x + spanW) - snap(x), linePx);
        }
      }

      ctx.restore();
    }

    // Pass 3: Cursor
    this.lastCursorRow = snapshot.cursorY;
    if (
      snapshot.cursorVisible &&
      snapshot.cursorY >= 0 &&
      snapshot.cursorY < rows &&
      snapshot.cursorX < cols
    ) {
      const shapeCode = snapshot.cursorShape;
      // shapeCode: 0=default/steady block, 1=blinking block, 2=steady ul, 3=blink ul, 4=steady bar, 5=blink bar
      const isBlinking =
        this.options.cursorBlink || shapeCode === 1 || shapeCode === 3 || shapeCode === 5;
      const shouldShowCursor = !isBlinking || options.cursorBlinkVisible || !options.focused;

      if (shouldShowCursor) {
        const cx = snapshot.cursorX * cellW;
        const cy = snapshot.cursorY * cellH;
        const off = (snapshot.cursorY * cols + snapshot.cursorX) * RENDER_CELL_STRIDE;
        const width = Math.max(1, cellsBytes[off + 7]);
        const devCx0 = Math.round(cx * dpr);
        const devCx1 = Math.round((cx + width * cellW) * dpr);
        const devCw = devCx1 - devCx0;
        const devCy0 = Math.round(cy * dpr);
        const devCy1 = Math.round((cy + cellH) * dpr);
        const devCh = devCy1 - devCy0;

        const cursorColor = this.options.theme.cursor || DEFAULT_THEME.cursor;
        const cursorAccent =
          this.options.theme.cursorAccent ||
          this.options.theme.background ||
          DEFAULT_THEME.cursorAccent;

        let effectiveStyle: CursorStyle = this.options.cursorStyle;
        if (shapeCode === 2 || shapeCode === 3) effectiveStyle = 'underline';
        else if (shapeCode === 4 || shapeCode === 5) effectiveStyle = 'bar';
        else if (shapeCode === 1) effectiveStyle = 'block';

        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);

        if (!options.focused) {
          // Hollow rectangle when unfocused (matches WezTerm & xterm.js), snapped to device pixels
          const border = Math.max(1, Math.round(dpr));
          ctx.fillStyle = cursorColor;
          ctx.fillRect(devCx0, devCy0, devCw, border);
          ctx.fillRect(devCx0, devCy1 - border, devCw, border);
          ctx.fillRect(devCx0, devCy0 + border, border, Math.max(0, devCh - border * 2));
          ctx.fillRect(devCx1 - border, devCy0 + border, border, Math.max(0, devCh - border * 2));
        } else if (effectiveStyle === 'bar') {
          ctx.fillStyle = cursorColor;
          const barW = Math.min(devCw, Math.max(2, Math.round(Math.max(2, cellW * 0.15) * dpr)));
          ctx.fillRect(devCx0, devCy0, barW, devCh);
        } else if (effectiveStyle === 'underline') {
          ctx.fillStyle = cursorColor;
          const ulH = Math.min(devCh, Math.max(2, Math.round(Math.max(2, cellH * 0.12) * dpr)));
          ctx.fillRect(devCx0, devCy1 - ulH, devCw, ulH);
        } else {
          // Solid block cursor with inverted glyph underneath, snapped to exact device pixels
          ctx.fillStyle = cursorColor;
          ctx.fillRect(devCx0, devCy0, devCw, devCh);

          const codepoint = cellsData.getUint32(off, true);
          const flags = cellsData.getUint16(off + 12, true);
          const isGrapheme = (flags & CELL_FLAG_GRAPHEME) !== 0;
          if ((isGrapheme || (codepoint !== 0 && codepoint !== 0x20)) && (flags & CELL_FLAG_INVISIBLE) === 0) {
            ctx.beginPath();
            ctx.rect(devCx0, devCy0, devCw, devCh);
            ctx.clip();
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            ctx.fillStyle = cursorAccent;
            const renderedCustom =
              !isGrapheme &&
              codepoint >= 0x2500 &&
              codepoint <= 0x259f &&
              drawCustomGlyph(
                ctx,
                codepoint,
                devCx0 / dpr,
                devCy0 / dpr,
                devCx1 / dpr,
                devCy1 / dpr,
                dpr,
              );
            if (!renderedCustom) {
              const bold = (flags & CELL_FLAG_BOLD) !== 0;
              const italic = (flags & CELL_FLAG_ITALIC) !== 0;
              ctx.font = this.buildFont(bold, italic);
              const text = isGrapheme
                ? textDecoder.decode(
                    graphemePool.subarray(
                      codepoint,
                      codepoint + cellsData.getUint16(off + 14, true),
                    ),
                  )
                : String.fromCodePoint(codepoint);
              ctx.fillText(text, cx, cy + baseline);
            }
          }
        }

        ctx.restore();
      }
    }

    if (maxDirty < minDirty) return null;
    return { start: minDirty, end: maxDirty };
  }

  private drawUnderline(
    ctx: CanvasRenderingContext2D,
    style: number,
    x: number,
    y: number,
    width: number,
    color: string,
  ): void {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;

    switch (style) {
      case 1: // Single
        ctx.fillRect(x, Math.round(y), width, 1);
        break;
      case 2: // Double
        ctx.fillRect(x, Math.round(y) - 1, width, 1);
        ctx.fillRect(x, Math.round(y) + 1, width, 1);
        break;
      case 3: {
        // Curly / undercurl (sine wave)
        const amp = 1.6;
        const period = Math.max(4, Math.min(8, width));
        ctx.beginPath();
        for (let px = 0; px <= width; px += 1) {
          const wy = y + Math.sin((px / period) * Math.PI * 2) * amp;
          if (px === 0) ctx.moveTo(x + px, wy);
          else ctx.lineTo(x + px, wy);
        }
        ctx.stroke();
        break;
      }
      case 4: // Dotted
        for (let px = 0; px < width; px += 2) {
          ctx.fillRect(x + px, Math.round(y), 1, 1);
        }
        break;
      case 5: // Dashed
        ctx.fillRect(x, Math.round(y), Math.max(1, Math.floor(width * 0.65)), 1);
        break;
    }
  }
}
