/**
 * Translates DOM keyboard, IME, paste, focus, and mouse events into
 * WezTerm's native WASM input/mouse encoders.
 */

import {
  KEY_KIND_BACKSPACE,
  KEY_KIND_CHAR,
  KEY_KIND_DELETE,
  KEY_KIND_DOWN,
  KEY_KIND_END,
  KEY_KIND_ENTER,
  KEY_KIND_ESCAPE,
  KEY_KIND_FUNCTION,
  KEY_KIND_HOME,
  KEY_KIND_INSERT,
  KEY_KIND_LEFT,
  KEY_KIND_PAGE_DOWN,
  KEY_KIND_PAGE_UP,
  KEY_KIND_RIGHT,
  KEY_KIND_TAB,
  KEY_KIND_UP,
  MOD_ALT,
  MOD_CTRL,
  MOD_SHIFT,
  MOD_SUPER,
  MOUSE_BTN_LEFT,
  MOUSE_BTN_MIDDLE,
  MOUSE_BTN_NONE,
  MOUSE_BTN_RIGHT,
  MOUSE_BTN_WHEEL_DOWN,
  MOUSE_BTN_WHEEL_UP,
  MOUSE_KIND_MOVE,
  MOUSE_KIND_PRESS,
  MOUSE_KIND_RELEASE,
  type WezTermHandle,
} from './wasm';

export function extractModifiers(ev: KeyboardEvent | MouseEvent): number {
  let mods = 0;
  if (ev.shiftKey) mods |= MOD_SHIFT;
  if (ev.altKey) mods |= MOD_ALT;
  if (ev.ctrlKey) mods |= MOD_CTRL;
  if (ev.metaKey) mods |= MOD_SUPER;
  return mods;
}

/**
 * Maps a DOM KeyboardEvent to WezTerm's `(keyKind, codepoint)` pair.
 * Returns `null` for pure modifier presses or keys that should be handled by IME.
 */
export function mapKeyboardEvent(ev: KeyboardEvent): { kind: number; codepoint: number } | null {
  const key = ev.key;
  switch (key) {
    case 'Shift':
    case 'Control':
    case 'Alt':
    case 'Meta':
    case 'CapsLock':
    case 'NumLock':
    case 'ScrollLock':
    case 'Dead':
    case 'Process':
      return null;
    case 'Enter':
      return { kind: KEY_KIND_ENTER, codepoint: 0 };
    case 'Tab':
      return { kind: KEY_KIND_TAB, codepoint: 0 };
    case 'Backspace':
      return { kind: KEY_KIND_BACKSPACE, codepoint: 0 };
    case 'Escape':
      return { kind: KEY_KIND_ESCAPE, codepoint: 0 };
    case 'ArrowUp':
      return { kind: KEY_KIND_UP, codepoint: 0 };
    case 'ArrowDown':
      return { kind: KEY_KIND_DOWN, codepoint: 0 };
    case 'ArrowRight':
      return { kind: KEY_KIND_RIGHT, codepoint: 0 };
    case 'ArrowLeft':
      return { kind: KEY_KIND_LEFT, codepoint: 0 };
    case 'Home':
      return { kind: KEY_KIND_HOME, codepoint: 0 };
    case 'End':
      return { kind: KEY_KIND_END, codepoint: 0 };
    case 'PageUp':
      return { kind: KEY_KIND_PAGE_UP, codepoint: 0 };
    case 'PageDown':
      return { kind: KEY_KIND_PAGE_DOWN, codepoint: 0 };
    case 'Insert':
      return { kind: KEY_KIND_INSERT, codepoint: 0 };
    case 'Delete':
      return { kind: KEY_KIND_DELETE, codepoint: 0 };
  }

  if (key.length >= 2 && key[0] === 'F') {
    const fnNum = Number(key.slice(1));
    if (Number.isInteger(fnNum) && fnNum >= 1 && fnNum <= 24) {
      return { kind: KEY_KIND_FUNCTION, codepoint: fnNum };
    }
  }

  // Single Unicode scalar character
  const chars = Array.from(key);
  if (chars.length === 1) {
    const cp = chars[0].codePointAt(0);
    if (cp !== undefined) {
      return { kind: KEY_KIND_CHAR, codepoint: cp };
    }
  }

  return null;
}

export function mapDomMouseButton(button: number): number {
  switch (button) {
    case 0:
      return MOUSE_BTN_LEFT;
    case 1:
      return MOUSE_BTN_MIDDLE;
    case 2:
      return MOUSE_BTN_RIGHT;
    default:
      return MOUSE_BTN_NONE;
  }
}

export function encodeMouseToWasm(
  handle: WezTermHandle,
  type: 'press' | 'release' | 'move' | 'wheel',
  col: number,
  row: number,
  xPixelOffset: number,
  yPixelOffset: number,
  button: number,
  modifiers: number,
): boolean {
  let kind: number;
  let btn = button;
  if (type === 'press') {
    kind = MOUSE_KIND_PRESS;
  } else if (type === 'release') {
    kind = MOUSE_KIND_RELEASE;
  } else if (type === 'move') {
    kind = MOUSE_KIND_MOVE;
  } else {
    kind = MOUSE_KIND_PRESS;
    btn = button < 0 ? MOUSE_BTN_WHEEL_UP : MOUSE_BTN_WHEEL_DOWN;
  }

  return handle.mouseEvent(
    kind,
    btn,
    Math.max(0, col),
    Math.max(0, row),
    Math.round(xPixelOffset),
    Math.round(yPixelOffset),
    modifiers,
  );
}
