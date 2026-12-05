/**
 * Text selection manager supporting click-drag, double-click word,
 * triple-click line selection, and clipboard extraction across scrollback.
 */

import type { SelectionCoords } from './types';
import type { WezTermHandle } from './wasm';

const WORD_SEPARATORS = new Set([
  ' ',
  '\t',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '<',
  '>',
  '"',
  "'",
  '`',
  ',',
  ';',
  ':',
  '|',
  '=',
]);

export class SelectionManager {
  private anchor: { col: number; row: number } | null = null;
  private focus: { col: number; row: number } | null = null;
  private selecting = false;
  private mode: 'char' | 'word' | 'line' = 'char';

  public get isSelecting(): boolean {
    return this.selecting;
  }

  public hasSelection(): boolean {
    return this.anchor !== null && this.focus !== null;
  }

  public clear(): boolean {
    const had = this.hasSelection();
    this.anchor = null;
    this.focus = null;
    this.selecting = false;
    return had;
  }

  public getNormalized(): SelectionCoords | null {
    if (!this.anchor || !this.focus) return null;
    if (
      this.anchor.row < this.focus.row ||
      (this.anchor.row === this.focus.row && this.anchor.col <= this.focus.col)
    ) {
      return {
        startCol: this.anchor.col,
        startRow: this.anchor.row,
        endCol: this.focus.col,
        endRow: this.focus.row,
      };
    }
    return {
      startCol: this.focus.col,
      startRow: this.focus.row,
      endCol: this.anchor.col,
      endRow: this.anchor.row,
    };
  }

  public startSelection(
    handle: WezTermHandle,
    col: number,
    physRow: number,
    clickCount: number,
  ): void {
    this.selecting = true;
    if (clickCount >= 3) {
      this.mode = 'line';
      this.anchor = { col: 0, row: physRow };
      this.focus = { col: Math.max(0, handle.cols - 1), row: physRow };
    } else if (clickCount === 2) {
      this.mode = 'word';
      const [start, end] = this.findWordBounds(handle.getLineText(physRow), col);
      this.anchor = { col: start, row: physRow };
      this.focus = { col: end, row: physRow };
    } else {
      this.mode = 'char';
      this.anchor = { col, row: physRow };
      this.focus = null; // Don't highlight on single click until dragged
    }
  }

  public updateSelection(handle: WezTermHandle, col: number, physRow: number): boolean {
    if (!this.selecting || !this.anchor) return false;
    if (this.mode === 'line') {
      this.focus = { col: Math.max(0, handle.cols - 1), row: physRow };
    } else if (this.mode === 'word') {
      const [start, end] = this.findWordBounds(handle.getLineText(physRow), col);
      if (physRow < this.anchor.row || (physRow === this.anchor.row && start < this.anchor.col)) {
        this.focus = { col: start, row: physRow };
      } else {
        this.focus = { col: end, row: physRow };
      }
    } else {
      this.focus = { col, row: physRow };
    }
    return true;
  }

  public endSelection(): void {
    this.selecting = false;
  }

  public select(startCol: number, startRow: number, endCol: number, endRow: number): void {
    this.anchor = { col: startCol, row: startRow };
    this.focus = { col: endCol, row: endRow };
    this.selecting = false;
  }

  public selectAll(handle: WezTermHandle): void {
    const total = handle.totalLines;
    if (total === 0) return;
    this.anchor = { col: 0, row: 0 };
    this.focus = { col: Math.max(0, handle.cols - 1), row: total - 1 };
    this.selecting = false;
  }

  public getSelectedText(handle: WezTermHandle): string {
    const norm = this.getNormalized();
    if (!norm) return '';

    const total = handle.totalLines;
    const startRow = Math.max(0, Math.min(total - 1, norm.startRow));
    const endRow = Math.max(0, Math.min(total - 1, norm.endRow));
    const parts: string[] = [];

    for (let r = startRow; r <= endRow; r++) {
      const lineText = handle.getLineText(r);
      const chars = Array.from(lineText);
      const from = r === startRow ? Math.min(norm.startCol, chars.length) : 0;
      const to =
        r === endRow ? Math.min(norm.endCol + 1, chars.length) : chars.length;
      let slice = chars.slice(from, to).join('');
      const wrapped = handle.getLineIsWrapped(r);
      if (!wrapped) {
        slice = slice.replace(/\s+$/, '');
      }
      parts.push(slice);
      if (r < endRow && !wrapped) {
        parts.push('\n');
      }
    }

    return parts.join('');
  }

  private findWordBounds(lineText: string, col: number): [number, number] {
    const chars = Array.from(lineText);
    if (chars.length === 0) return [col, col];
    const idx = Math.max(0, Math.min(col, chars.length - 1));
    const isSep = WORD_SEPARATORS.has(chars[idx]);
    let start = idx;
    let end = idx;
    while (start > 0 && WORD_SEPARATORS.has(chars[start - 1]) === isSep) {
      start--;
    }
    while (end + 1 < chars.length && WORD_SEPARATORS.has(chars[end + 1]) === isSep) {
      end++;
    }
    return [start, end];
  }
}
