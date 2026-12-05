import type { Terminal } from 'wezterm-web';

export type SceneId =
  | 'gallery'
  | 'plasma'
  | 'scroll'
  | 'dirty'
  | 'unicode'
  | 'decorations';

export interface BenchScene {
  id: SceneId;
  name: string;
  shortName: string;
  animated: boolean;
  description: string;
  whatToCheck: string[];
  setup(term: Terminal): number;
  step?(term: Terminal, frame: number, elapsedMs: number): number;
}

export interface VisualCheckResult {
  id: string;
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

const encoder = new TextEncoder();

function byteLen(s: string): number {
  return encoder.encode(s).length;
}

function rgbFg(r: number, g: number, b: number): string {
  return `\x1b[38;2;${r};${g};${b}m`;
}

function rgbBg(r: number, g: number, b: number): string {
  return `\x1b[48;2;${r};${g};${b}m`;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) [r1, g1, b1] = [c, x, 0];
  else if (hp < 2) [r1, g1, b1] = [x, c, 0];
  else if (hp < 3) [r1, g1, b1] = [0, c, x];
  else if (hp < 4) [r1, g1, b1] = [0, x, c];
  else if (hp < 5) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  const m = l - c / 2;
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

// ============================================================================
// Scene 1: Static Visual Artifact Gallery (Vision Verification Sheet)
// ============================================================================

function buildGalleryPayload(cols: number, rows: number): string {
  const w = Math.max(60, Math.min(cols, 120));
  const inner = w - 2;
  const lines: string[] = [];

  // Reset + home + hide cursor? Keep cursor visible at bottom right for inspection
  lines.push('\x1b[0m\x1b[2J\x1b[H\x1b[?25h');

  // 1. Column alignment ruler
  let tens = '';
  let ones = '';
  for (let i = 0; i < w; i++) {
    tens += i % 10 === 0 ? String(Math.floor(i / 10) % 10) : '·';
    ones += String(i % 10);
  }
  lines.push(`\x1b[2m${tens}\x1b[0m\r\n`);
  lines.push(`\x1b[2m${ones}\x1b[0m\r\n`);

  // 2. Box-Drawing & Block Elements Alignment Frame
  const title = ' 1. BOX-DRAWING, BLOCKS & GRID ALIGNMENT ';
  const padRight = Math.max(0, inner - title.length - 1);
  lines.push(`┌─\x1b[1;38;2;137;180;250m${title}\x1b[0m${'─'.repeat(padRight)}┐\r\n`);
  lines.push(
    `│ Light: ┌─┬─┐ │ Double: ╔═╦═╗ │ Heavy: ┏━┳━┓ │ Round: ╭───╮ │ Blocks: ░▒▓█▀▄▌▐   │\x1b[${w}G│\r\n`,
  );
  lines.push(
    `│        ├─┼─┤ │         ╠═╬═╣ │        ┣━╋━┫ │        │OK!│ │ Quads:  ▖▗▘▙▚▛▜▝▞▟ │\x1b[${w}G│\r\n`,
  );
  lines.push(
    `│        └─┴─┘ │         ╚═╩═╝ │        ┗━┻━┛ │        ╰───╯ │ Check:  `,
  );
  // Alternating 1-cell background checkerboard (tests span batching boundaries)
  for (let i = 0; i < 10; i++) {
    const bg = i % 2 === 0 ? rgbBg(243, 139, 168) : rgbBg(137, 180, 250);
    lines.push(`${bg} `);
  }
  lines.push(`\x1b[0m │\x1b[${w}G│\r\n`);
  lines.push(`└${'─'.repeat(inner)}┘\r\n`);

  // 3. Color Fidelity: ANSI 16 + 24-bit TrueColor Rainbow + Grayscale
  const cTitle = ' 2. ANSI 16, 256-COLOR & 24-BIT TRUECOLOR GRADIENTS ';
  lines.push(`╔═\x1b[1;38;2;166;227;161m${cTitle}\x1b[0m${'═'.repeat(Math.max(0, inner - cTitle.length - 1))}╗\r\n`);

  let ansiLine = '║ ANSI 0-7:  ';
  for (let c = 0; c < 8; c++) ansiLine += `\x1b[4${c}m   \x1b[0m`;
  ansiLine += '  ANSI 8-15: ';
  for (let c = 0; c < 8; c++) ansiLine += `\x1b[10${c}m   \x1b[0m`;
  lines.push(`${ansiLine}\x1b[${w}G║\r\n`);

  const rampWidth = Math.max(24, inner - 14);
  let rainbow = '║ TrueColor: ';
  for (let i = 0; i < rampWidth; i++) {
    const [r, g, b] = hslToRgb((i / rampWidth) * 360, 0.9, 0.55);
    const [r2, g2, b2] = hslToRgb(((i + 0.5) / rampWidth) * 360, 0.9, 0.35);
    rainbow += `${rgbFg(r, g, b)}${rgbBg(r2, g2, b2)}▀`;
  }
  lines.push(`${rainbow}\x1b[0m\x1b[${w}G║\r\n`);

  let gray = '║ Grayscale: ';
  for (let i = 0; i < rampWidth; i++) {
    const v = Math.round((i / Math.max(1, rampWidth - 1)) * 255);
    gray += `${rgbBg(v, v, v)} `;
  }
  lines.push(`${gray}\x1b[0m\x1b[${w}G║\r\n`);
  lines.push(`╚${'═'.repeat(inner)}╝\r\n`);

  // 4. Text Attributes, 5 Underline Styles + SGR 58 Custom Colors + Hyperlinks
  const aTitle = ' 3. TEXT ATTRIBUTES, 5 UNDERLINE STYLES (SGR 4:x + 58) & OSC 8 ';
  lines.push(`┏━\x1b[1;38;2;249;226;175m${aTitle}\x1b[0m${'━'.repeat(Math.max(0, inner - aTitle.length - 1))}┓\r\n`);
  lines.push(
    `┃ Regular  \x1b[1mBold\x1b[0m  \x1b[3mItalic\x1b[0m  \x1b[1;3mBoldItalic\x1b[0m  \x1b[2mDim55%\x1b[0m  \x1b[7mInverse\x1b[0m  \x1b[9mStrike\x1b[0m  \x1b[53mOverline\x1b[0m  [\x1b[8mHIDDEN\x1b[0m]\x1b[${w}G┃\r\n`,
  );
  lines.push(
    `┃ \x1b[4:1mSingle(4:1)\x1b[0m  \x1b[4:2;58:2::137:180:250mDouble(4:2)\x1b[0m  \x1b[4:3;58:2::243:139:168mCurly/Undercurl(4:3)\x1b[0m  \x1b[4:4;58:2::166:227:161mDotted(4:4)\x1b[0m  \x1b[4:5;58:2::249:226:175mDashed(4:5)\x1b[0m\x1b[${w}G┃\r\n`,
  );
  lines.push(
    `┃ Hyperlink (hover to underline, Ctrl+Click): \x1b[38;2;137;180;250m\x1b]8;;https://wezterm.org\x1b\\https://wezterm.org\x1b]8;;\x1b\\\x1b[0m  │  \x1b[4:3;58:2::255:85:170merror_span(x, y)\x1b[0m\x1b[${w}G┃\r\n`,
  );
  lines.push(`┗${'━'.repeat(inner)}┛\r\n`);

  // 5. Unicode Wide Characters, Emoji ZWJ Graphemes & Combining Marks (Strict Column Alignment)
  const uTitle = ' 4. UNICODE WIDE CJK, ZWJ EMOJI GRAPHEMES & COMBINING ALIGNMENT ';
  lines.push(`╭─\x1b[1;38;2;245;194;231m${uTitle}\x1b[0m${'─'.repeat(Math.max(0, inner - uTitle.length - 1))}╮\r\n`);
  lines.push(
    `│ ASCII 16 cols : |0123456789ABCDEF|  <-- All vertical pipes must align! \x1b[${w}G│\r\n`,
  );
  lines.push(
    `│ CJK Wide (8×2): |日本語テスト漢字|  <-- 8 wide chars = 16 columns     \x1b[${w}G│\r\n`,
  );
  lines.push(
    `│ Mixed CJK/ASC : |A漢B字C日D本E語F |  <-- Alternating 1+2 cell widths   \x1b[${w}G│\r\n`,
  );
  lines.push(
    `│ Korean/Chinese: |한글테스中文测试|  <-- 8 wide chars = 16 columns     \x1b[${w}G│\r\n`,
  );
  lines.push(
    `│ Emoji & ZWJ   : |👨‍👩‍👧‍👦 👩‍💻 🏳️‍🌈 👍🏽 🚀  |  <-- Grapheme pool clusters        \x1b[${w}G│\r\n`,
  );
  lines.push(
    `│ Combining/NFD : |caf\x65\u0301 na\x69\u0308ve नमस्ते  |  <-- Combining accents & Indic     \x1b[${w}G│\r\n`,
  );
  lines.push(`╰${'─'.repeat(inner)}╯\r\n`);

  // 6. Footer status / cursor landing pad if vertical space permits
  if (rows >= 26) {
    lines.push(
      `\x1b[2mVisual Check: verify straight right borders (│║┃), seamless ▀ half-blocks, crisp undercurls, and clean cursor:\x1b[0m `,
    );
  }

  return lines.join('');
}

// ============================================================================
// Scene 2: 24-bit TrueColor Plasma (Full-screen Half-Block Stress)
// ============================================================================

function buildPlasmaFrame(cols: number, rows: number, t: number): string {
  const parts: string[] = ['\x1b[?25l\x1b[H'];
  const hudRow = rows - 1;

  for (let y = 0; y < hudRow; y++) {
    const yTop = y * 2;
    const yBot = y * 2 + 1;
    let lastFg = '';
    let lastBg = '';

    for (let x = 0; x < cols; x++) {
      const nx = x / Math.max(1, cols);
      const ny1 = yTop / Math.max(1, hudRow * 2);
      const ny2 = yBot / Math.max(1, hudRow * 2);

      const v1 =
        Math.sin(nx * 8 + t * 2.1) +
        Math.sin(ny1 * 7 - t * 1.7) +
        Math.sin((nx + ny1) * 6 + t * 1.3) +
        Math.sin(Math.hypot(nx - 0.5, ny1 - 0.5) * 12 - t * 2.6);
      const v2 =
        Math.sin(nx * 8 + t * 2.1) +
        Math.sin(ny2 * 7 - t * 1.7) +
        Math.sin((nx + ny2) * 6 + t * 1.3) +
        Math.sin(Math.hypot(nx - 0.5, ny2 - 0.5) * 12 - t * 2.6);

      const r1 = Math.round(127.5 + 127.5 * Math.sin(v1 * 1.4));
      const g1 = Math.round(127.5 + 127.5 * Math.sin(v1 * 1.4 + 2.094));
      const b1 = Math.round(127.5 + 127.5 * Math.sin(v1 * 1.4 + 4.188));

      const r2 = Math.round(127.5 + 127.5 * Math.sin(v2 * 1.4));
      const g2 = Math.round(127.5 + 127.5 * Math.sin(v2 * 1.4 + 2.094));
      const b2 = Math.round(127.5 + 127.5 * Math.sin(v2 * 1.4 + 4.188));

      const fg = `${r1};${g1};${b1}`;
      const bg = `${r2};${g2};${b2}`;
      if (fg !== lastFg && bg !== lastBg) {
        parts.push(`\x1b[38;2;${fg};48;2;${bg}m`);
        lastFg = fg;
        lastBg = bg;
      } else if (fg !== lastFg) {
        parts.push(`\x1b[38;2;${fg}m`);
        lastFg = fg;
      } else if (bg !== lastBg) {
        parts.push(`\x1b[48;2;${bg}m`);
        lastBg = bg;
      }
      parts.push('▀');
    }
    parts.push('\x1b[0m\r\n');
  }

  parts.push(
    `\x1b[48;2;24;24;37;38;2;205;214;244m PLASMA 24-bit Half-Block (${cols}×${rows} = ${cols * rows} cells/frame) — Check for horizontal row seams or tearing\x1b[K\x1b[0m`,
  );
  return parts.join('');
}

// ============================================================================
// Scene 3: Scroll Flood (High-Throughput ANSI Log Stream)
// ============================================================================

const LOG_LEVELS = [
  '\x1b[1;38;2;166;227;161mINFO \x1b[0m',
  '\x1b[1;38;2;137;180;250mDEBUG\x1b[0m',
  '\x1b[1;38;2;249;226;175mWARN \x1b[0m',
  '\x1b[1;38;2;243;139;168mERROR\x1b[0m',
  '\x1b[1;38;2;203;166;247mTRACE\x1b[0m',
];

const LOG_MODULES = [
  'wezterm::vtparse',
  'wezterm::surface',
  'canvas::renderer',
  'wasm::snapshot  ',
  'pty::websocket  ',
];

let scrollLineCounter = 0;

function buildScrollFloodChunk(cols: number, linesPerFrame: number): string {
  const parts: string[] = [];
  const barLen = Math.max(8, Math.min(24, cols - 72));
  for (let i = 0; i < linesPerFrame; i++) {
    const n = ++scrollLineCounter;
    const lvl = LOG_LEVELS[n % LOG_LEVELS.length];
    const mod = LOG_MODULES[(n * 3) % LOG_MODULES.length];
    const hue = (n * 7) % 360;
    const [r, g, b] = hslToRgb(hue, 0.85, 0.65);
    const fill = (n % barLen) + 1;
    const meter = `${rgbFg(r, g, b)}${'█'.repeat(fill)}\x1b[2m${'░'.repeat(barLen - fill)}\x1b[0m`;
    parts.push(
      `\x1b[2m${String(n).padStart(7, '0')}\x1b[0m ${lvl} \x1b[38;2;148;226;213m${mod}\x1b[0m │ [${meter}] frame_seq=${(n * 17) & 0xffff} crc=0x${((n * 2654435761) >>> 0).toString(16).padStart(8, '0')}\r\n`,
    );
  }
  return parts.join('');
}

// ============================================================================
// Scene 4: Dirty-Row & Cursor Ghosting Stress
// ============================================================================

interface Sprite {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  r: number;
  g: number;
  b: number;
  label: string;
}

let dirtySprites: Sprite[] = [];
let prevSpriteRects: Array<{ x: number; y: number; w: number; h: number }> = [];
let dirtyPrevSweepRow = -1;

function bgCellFor(x: number, y: number): string {
  // Subtle grid background so any un-restored ghost pixels stand out starkly
  const isGrid = x % 10 === 0 || y % 5 === 0;
  if (isGrid) {
    return `\x1b[48;2;30;30;46;38;2;69;71;90m${x % 10 === 0 && y % 5 === 0 ? '┼' : x % 10 === 0 ? '│' : '─'}`;
  }
  const checker = (x + y) % 2 === 0;
  return checker ? '\x1b[48;2;24;24;37;38;2;49;50;68m·' : '\x1b[48;2;30;30;46;38;2;49;50;68m ';
}

function buildDirtyBackground(cols: number, rows: number): string {
  const parts: string[] = ['\x1b[0m\x1b[2J\x1b[H\x1b[?25h'];
  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < cols; x++) {
      parts.push(bgCellFor(x, y));
    }
    parts.push('\x1b[0m\r\n');
  }
  parts.push(
    `\x1b[48;2;24;24;37;38;2;205;214;244m DIRTY-ROW & CURSOR GHOSTING TEST — Sprites & cursor teleport across grid; watch for ghost trails!\x1b[K\x1b[0m`,
  );
  return parts.join('');
}

function initDirtySprites(cols: number, rows: number): void {
  const maxY = Math.max(4, rows - 2);
  dirtySprites = [
    { x: 2, y: 2, vx: 2, vy: 1, w: 12, h: 3, r: 243, g: 139, b: 168, label: 'SPRITE A' },
    {
      x: Math.max(2, Math.floor(cols * 0.5)),
      y: Math.max(2, Math.floor(maxY * 0.3)),
      vx: -1,
      vy: 1,
      w: 12,
      h: 3,
      r: 137,
      g: 180,
      b: 250,
      label: 'SPRITE B',
    },
    {
      x: Math.max(2, Math.floor(cols * 0.3)),
      y: Math.max(2, Math.floor(maxY * 0.6)),
      vx: 1,
      vy: -1,
      w: 12,
      h: 3,
      r: 166,
      g: 227,
      b: 161,
      label: 'SPRITE C',
    },
  ];
  prevSpriteRects = [];
  dirtyPrevSweepRow = -1;
}

function stepDirtyStress(cols: number, rows: number, frame: number): string {
  const usableRows = Math.max(4, rows - 1);
  const parts: string[] = [];

  // 1. Restore previous sweep row
  if (dirtyPrevSweepRow >= 0 && dirtyPrevSweepRow < usableRows) {
    parts.push(`\x1b[${dirtyPrevSweepRow + 1};1H`);
    for (let x = 0; x < cols; x++) parts.push(bgCellFor(x, dirtyPrevSweepRow));
  }

  // 2. Restore previous sprite footprints
  for (const rect of prevSpriteRects) {
    for (let dy = 0; dy < rect.h; dy++) {
      const py = rect.y + dy;
      if (py < 0 || py >= usableRows) continue;
      const sx = Math.max(0, rect.x);
      const ex = Math.min(cols, rect.x + rect.w);
      if (ex <= sx) continue;
      parts.push(`\x1b[${py + 1};${sx + 1}H`);
      for (let px = sx; px < ex; px++) {
        parts.push(bgCellFor(px, py));
      }
    }
  }
  prevSpriteRects = [];

  // 3. Single sweeping dirty row
  const sweepRow = frame % usableRows;
  parts.push(
    `\x1b[${sweepRow + 1};1H\x1b[48;2;49;50;68;38;2;249;226;175m▸ SWEEP ROW ${String(sweepRow).padStart(2, '0')} │ frame=${String(frame).padStart(5, '0')} │ partial-dirty single-row update check\x1b[K\x1b[0m`,
  );
  dirtyPrevSweepRow = sweepRow;

  // 4. Advance & draw sprites
  for (const sp of dirtySprites) {
    sp.x += sp.vx;
    sp.y += sp.vy;
    if (sp.x <= 0) {
      sp.x = 0;
      sp.vx = Math.abs(sp.vx);
    } else if (sp.x + sp.w >= cols) {
      sp.x = Math.max(0, cols - sp.w);
      sp.vx = -Math.abs(sp.vx);
    }
    if (sp.y <= 0) {
      sp.y = 0;
      sp.vy = Math.abs(sp.vy);
    } else if (sp.y + sp.h >= usableRows) {
      sp.y = Math.max(0, usableRows - sp.h);
      sp.vy = -Math.abs(sp.vy);
    }

    prevSpriteRects.push({ x: sp.x, y: sp.y, w: sp.w, h: sp.h });
    const bg = rgbBg(sp.r, sp.g, sp.b);
    const fg = rgbFg(17, 17, 27);
    const top = `┌${'─'.repeat(sp.w - 2)}┐`;
    const mid = `│ ${sp.label.padEnd(sp.w - 4).slice(0, sp.w - 4)} │`;
    const bot = `└${'─'.repeat(sp.w - 2)}┘`;
    const boxLines = [top, mid, bot];
    for (let dy = 0; dy < sp.h; dy++) {
      if (sp.y + dy >= usableRows) break;
      parts.push(`\x1b[${sp.y + dy + 1};${sp.x + 1}H${bg}${fg}${boxLines[dy]}\x1b[0m`);
    }
  }

  // 5. Teleport real cursor rapidly across the grid (tests lastCursorRow cleanup!)
  const cx = ((frame * 19 + 7) % Math.max(1, cols - 2)) + 1;
  const cy = ((frame * 7 + 3) % Math.max(1, usableRows - 1)) + 1;
  parts.push(`\x1b[?25h\x1b[${cy};${cx}H`);

  return parts.join('');
}

// ============================================================================
// Scene 5: Unicode, Wide CJK & Grapheme Half-Overwrite Storm
// ============================================================================

const CJK_POOL = ['日', '本', '語', '漢', '字', '中', '文', '한', '글', '龍', '電', '脳'];
const EMOJI_POOL = ['👨‍👩‍👧‍👦', '👩‍💻', '🏳️‍🌈', '👍🏽', '🚀', '🔥', '🦀', '⚡', '🎯', '🧪'];
const COMBINING_POOL = ['e\u0301', 'a\u0308', 'n\u0303', 'o\u0302', 'नम'];

function buildUnicodeFrame(cols: number, rows: number, frame: number): string {
  const usableRows = Math.max(5, rows - 1);
  const innerW = Math.max(20, cols - 4);
  const parts: string[] = ['\x1b[?25l\x1b[H'];

  // Top border
  parts.push(`┌${'─'.repeat(Math.max(1, cols - 2))}┐\r\n`);

  for (let r = 1; r < usableRows - 1; r++) {
    // Draw left border
    parts.push('│ ');
    let colUsed = 0;
    const mode = (r + Math.floor(frame / 20)) % 4;
    let idx = frame + r * 7;

    while (colUsed < innerW) {
      const rem = innerW - colUsed;
      if (mode === 0 && rem >= 2) {
        const ch = CJK_POOL[idx % CJK_POOL.length];
        const [cr, cg, cb] = hslToRgb(((idx * 23) % 360), 0.75, 0.72);
        parts.push(`${rgbFg(cr, cg, cb)}${ch}`);
        colUsed += 2;
      } else if (mode === 1 && rem >= 2) {
        const em = EMOJI_POOL[idx % EMOJI_POOL.length];
        parts.push(`\x1b[0m${em}`);
        colUsed += 2;
      } else if (mode === 2 && rem >= 3) {
        // Interleaved ASCII + CJK
        const ch = CJK_POOL[idx % CJK_POOL.length];
        const asc = String.fromCharCode(65 + (idx % 26));
        parts.push(`\x1b[38;2;137;180;250m${asc}\x1b[38;2;249;226;175m${ch}`);
        colUsed += 3;
      } else {
        const comb = COMBINING_POOL[idx % COMBINING_POOL.length];
        if (comb === 'नम' && rem >= 2) {
          parts.push(`\x1b[38;2;245;194;231m${comb}`);
          colUsed += 2;
        } else {
          parts.push(`\x1b[38;2;166;227;161m${comb === 'नम' ? 'x' : comb}`);
          colUsed += 1;
        }
      }
      idx++;
    }

    parts.push(`\x1b[0m\x1b[${cols}G│\r\n`);
  }

  parts.push(`└${'─'.repeat(Math.max(1, cols - 2))}┘\r\n`);

  // Deliberately overwrite odd columns (splitting wide chars in half!) with a bright marker
  const splitRow = 2 + (frame % Math.max(1, usableRows - 3));
  const splitCol = 3 + ((frame * 3) % Math.max(1, innerW - 4));
  parts.push(
    `\x1b[${splitRow};${splitCol}H\x1b[48;2;243;139;168;38;2;17;17;27mX\x1b[0m`,
  );

  parts.push(
    `\x1b[${rows};1H\x1b[48;2;24;24;37;38;2;205;214;244m UNICODE / GRAPHEME STORM — Right border │ must stay perfectly straight; red X splits wide chars cleanly\x1b[K\x1b[0m`,
  );

  return parts.join('');
}

// ============================================================================
// Scene 6: Decorations & Undercurl Matrix
// ============================================================================

const CODE_TOKENS = [
  { text: 'fn ', sgr: '1;38;2;203;166;247' },
  { text: 'render_cell', sgr: '4:3;58:2::243:139:168;38;2;137;180;250' },
  { text: '(ctx: ', sgr: '0;38;2;205;214;244' },
  { text: '&mut Canvas2D', sgr: '3;4:2;58:2::166:227:161;38;2;249;226;175' },
  { text: ', ', sgr: '0' },
  { text: 'deprecated', sgr: '9;2;38;2;166;173;200' },
  { text: ', ', sgr: '0' },
  { text: 'overlined', sgr: '53;4:4;58:2::148:226:213;38;2;148;226;213' },
  { text: ', ', sgr: '0' },
  { text: 'dashed_arg', sgr: '1;3;4:5;58:2::250:179:135;38;2;250:179:135' },
  { text: ') -> ', sgr: '0' },
  { text: 'Result<()>', sgr: '4:1;58:2::137:220:235;38;2;166;227;161' },
  { text: ' // ', sgr: '2;3;38;2;108;112;134' },
  { text: 'TODO: check curl bleed', sgr: '3;4:3;58:2::255:85:170;38;2;245;194;231' },
];

function buildDecorationsFrame(cols: number, rows: number, frame: number): string {
  const usableRows = Math.max(4, rows - 1);
  const parts: string[] = ['\x1b[?25l\x1b[H'];

  for (let r = 0; r < usableRows; r++) {
    const lineNo = r + frame;
    const [hr, hg, hb] = hslToRgb(((lineNo * 11) % 360), 0.8, 0.65);
    parts.push(`\x1b[2m${String(lineNo).padStart(4, ' ')} │ \x1b[0m`);
    let col = 7;
    let tokIdx = (r + frame) % CODE_TOKENS.length;
    while (col < cols - 1) {
      const tok = CODE_TOKENS[tokIdx % CODE_TOKENS.length];
      const rem = cols - 1 - col;
      const slice = tok.text.length <= rem ? tok.text : tok.text.slice(0, rem);
      const dynamicCurl =
        tokIdx % 3 === 1 ? `4:3;58:2::${hr}:${hg}:${hb};` : '';
      parts.push(`\x1b[${dynamicCurl}${tok.sgr}m${slice}\x1b[0m`);
      col += slice.length;
      tokIdx++;
    }
    parts.push('\x1b[K\r\n');
  }

  parts.push(
    `\x1b[48;2;24;24;37;38;2;205;214;244m DECORATIONS & UNDERCURL MATRIX — Stressing all 5 underline styles, SGR 58 colors, bold/italic, strike & overline\x1b[K\x1b[0m`,
  );
  return parts.join('');
}

// ============================================================================
// Exported Scenes Registry
// ============================================================================

export const BENCH_SCENES: BenchScene[] = [
  {
    id: 'gallery',
    name: 'Visual Artifact Gallery',
    shortName: '1. Visual Gallery',
    animated: false,
    description:
      'Static reference sheet covering box-drawing, block elements, 16/256/24-bit colors, all 5 underline styles + SGR 58, CJK wide chars, ZWJ emoji, combining marks, and OSC 8 hyperlinks.',
    whatToCheck: [
      'Right-hand vertical box borders (│ ║ ┃) align in a dead-straight column across all sections including CJK/emoji rows',
      'Half-block TrueColor rainbow (▀) has smooth gradients with no thin dark horizontal gaps between rows',
      'Curly underlines (4:3) connect smoothly without clipping at the bottom of the cell or bleeding into the next row',
      '1-cell alternating checkerboard shows crisp boundaries with zero color bleed',
    ],
    setup(term) {
      term.reset();
      const payload = buildGalleryPayload(term.cols, term.rows);
      term.write(payload);
      return byteLen(payload);
    },
  },
  {
    id: 'plasma',
    name: '24-bit TrueColor Plasma',
    shortName: '2. TrueColor Plasma',
    animated: true,
    description:
      'Updates every cell every frame with independent 24-bit foreground & background half-blocks (▀). Benchmarks full-frame Canvas 2D draw cost and exposes seam/banding artifacts.',
    whatToCheck: [
      'Smooth fluid animation at high FPS with zero horizontal seams between half-block rows',
      'No flickering or dropped bottom rows during full-screen redraws',
    ],
    setup(term) {
      term.reset();
      const payload = buildPlasmaFrame(term.cols, term.rows, 0);
      term.write(payload);
      return byteLen(payload);
    },
    step(term, _frame, elapsedMs) {
      const payload = buildPlasmaFrame(term.cols, term.rows, elapsedMs / 1000);
      term.write(payload);
      return byteLen(payload);
    },
  },
  {
    id: 'scroll',
    name: 'High-Speed Scroll Flood',
    shortName: '3. Scroll Flood',
    animated: true,
    description:
      'Streams dense ANSI + TrueColor log lines continuously (40 lines/frame) to stress WASM VT parsing, scrollback ring buffer, and full-viewport scrolling throughput (MB/s).',
    whatToCheck: [
      'Consistent high throughput (MB/s) and steady frame times without periodic GC stalls',
      'No torn/half-drawn lines or leftover characters from previous scroll positions',
    ],
    setup(term) {
      term.reset();
      scrollLineCounter = 0;
      const payload = '\x1b[?25l' + buildScrollFloodChunk(term.cols, Math.max(24, term.rows));
      term.write(payload);
      return byteLen(payload);
    },
    step(term) {
      const payload = buildScrollFloodChunk(term.cols, 40);
      term.write(payload);
      return byteLen(payload);
    },
  },
  {
    id: 'dirty',
    name: 'Dirty-Row & Ghosting Stress',
    shortName: '4. Dirty & Ghosting',
    animated: true,
    description:
      'Bounces 3 colored sprites, sweeps a single row, and teleports the real cursor over a fine grid/checkerboard background to catch partial-dirty misses and ghost cursors.',
    whatToCheck: [
      'Zero ghost cursor rectangles left behind as the cursor teleports every frame',
      'Background grid (┼ │ ─ ·) is restored cleanly behind moving sprites and the sweeping row',
      'Much lower Canvas render time than full-screen plasma thanks to per-row dirty tracking',
    ],
    setup(term) {
      term.reset();
      initDirtySprites(term.cols, term.rows);
      const payload = buildDirtyBackground(term.cols, term.rows);
      term.write(payload);
      return byteLen(payload);
    },
    step(term, frame) {
      const payload = stepDirtyStress(term.cols, term.rows, frame);
      term.write(payload);
      return byteLen(payload);
    },
  },
  {
    id: 'unicode',
    name: 'Unicode & Wide-Char Storm',
    shortName: '5. Unicode Storm',
    animated: true,
    description:
      'Rapidly animates CJK wide characters, ZWJ emoji grapheme clusters, and combining marks while deliberately overwriting odd columns to split wide characters in half.',
    whatToCheck: [
      'Right border │ remains completely straight even while wide chars & emoji shift every frame',
      'Red marker X cleanly overwrites half of a wide character without leaving corrupted glyph halves',
      'ZWJ emoji render as single combined clusters rather than broken codepoint sequences',
    ],
    setup(term) {
      term.reset();
      const payload = buildUnicodeFrame(term.cols, term.rows, 0);
      term.write(payload);
      return byteLen(payload);
    },
    step(term, frame) {
      const payload = buildUnicodeFrame(term.cols, term.rows, frame);
      term.write(payload);
      return byteLen(payload);
    },
  },
  {
    id: 'decorations',
    name: 'Decorations & Undercurl Matrix',
    shortName: '6. Undercurl Matrix',
    animated: true,
    description:
      'Fills every row with bold, italic, dim, strikethrough, overline, and all 5 underline styles (including dynamic RGB curly undercurls) to benchmark decoration draw overhead.',
    whatToCheck: [
      'Curly underlines remain crisp and legible across rows without vertical overlap or clipping',
      'Bold/italic font switches do not cause horizontal jitter or cell width drift',
    ],
    setup(term) {
      term.reset();
      const payload = buildDecorationsFrame(term.cols, term.rows, 0);
      term.write(payload);
      return byteLen(payload);
    },
    step(term, frame) {
      const payload = buildDecorationsFrame(term.cols, term.rows, frame);
      term.write(payload);
      return byteLen(payload);
    },
  },
];

// ============================================================================
// Automated Pixel-Level Visual Artifact Verifier
// ============================================================================

function nextPaintedFrame(): Promise<void> {
  return new Promise((resolve) => {
    // Terminal.write() already scheduled its render rAF earlier in this turn,
    // so a rAF registered now runs right after Terminal.renderNow() completes.
    // The outer 16ms timer also keeps headless virtual-time runners advancing.
    let rafDone = false;
    let timerDone = false;
    const maybeResolve = () => {
      if (rafDone && timerDone) resolve();
    };
    requestAnimationFrame(() => {
      rafDone = true;
      maybeResolve();
    });
    setTimeout(() => {
      timerDone = true;
      maybeResolve();
    }, 16);
  });
}

function getCanvasAndCtx(term: Terminal): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  dpr: number;
  cellW: number;
  cellH: number;
} {
  const canvas = term.element?.querySelector('canvas');
  if (!canvas) throw new Error('Terminal canvas not mounted');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not get 2D context');
  const metrics = term.getCellMetrics();
  const dpr = canvas.width / Math.max(1, term.cols * metrics.width);
  return { canvas, ctx, dpr, cellW: metrics.width, cellH: metrics.height };
}

function readCellPixels(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  cellW: number,
  cellH: number,
  col: number,
  row: number,
  widthCells = 1,
): ImageData {
  const x0 = Math.max(0, Math.round(col * cellW * dpr));
  const y0 = Math.max(0, Math.round(row * cellH * dpr));
  const x1 = Math.max(x0 + 1, Math.round((col + widthCells) * cellW * dpr));
  const y1 = Math.max(y0 + 1, Math.round((row + 1) * cellH * dpr));
  return ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
}

function sampleCenterRgb(img: ImageData): [number, number, number] {
  const cx = Math.floor(img.width / 2);
  const cy = Math.floor(img.height / 2);
  const idx = (cy * img.width + cx) * 4;
  return [img.data[idx], img.data[idx + 1], img.data[idx + 2]];
}

function rgbDiff(a: [number, number, number], b: [number, number, number]): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

function countNonMatchingPixels(
  img: ImageData,
  target: [number, number, number],
  tolerance = 6,
): number {
  let count = 0;
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (
      Math.abs(d[i] - target[0]) > tolerance ||
      Math.abs(d[i + 1] - target[1]) > tolerance ||
      Math.abs(d[i + 2] - target[2]) > tolerance
    ) {
      count++;
    }
  }
  return count;
}

function countMatchingPixels(
  img: ImageData,
  target: [number, number, number],
  tolerance = 28,
): number {
  let count = 0;
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (
      Math.abs(d[i] - target[0]) <= tolerance &&
      Math.abs(d[i + 1] - target[1]) <= tolerance &&
      Math.abs(d[i + 2] - target[2]) <= tolerance
    ) {
      count++;
    }
  }
  return count;
}

function imageDataDiffPixels(a: ImageData, b: ImageData, tolerance = 4): number {
  const len = Math.min(a.data.length, b.data.length);
  let diff = 0;
  for (let i = 0; i < len; i += 4) {
    if (
      Math.abs(a.data[i] - b.data[i]) > tolerance ||
      Math.abs(a.data[i + 1] - b.data[i + 1]) > tolerance ||
      Math.abs(a.data[i + 2] - b.data[i + 2]) > tolerance
    ) {
      diff++;
    }
  }
  return diff;
}

export async function runVisualArtifactChecks(
  term: Terminal,
  onProgress?: (result: VisualCheckResult) => void,
): Promise<VisualCheckResult[]> {
  const results: VisualCheckResult[] = [];
  const { ctx, dpr, cellW, cellH } = getCanvasAndCtx(term);

  const runCheck = async (
    id: string,
    name: string,
    fn: () => Promise<{ passed: boolean; detail: string }>,
  ) => {
    const t0 = performance.now();
    let passed = false;
    let detail = '';
    try {
      const res = await fn();
      passed = res.passed;
      detail = res.detail;
    } catch (err) {
      passed = false;
      detail = `Exception: ${err instanceof Error ? err.message : String(err)}`;
    }
    const result: VisualCheckResult = {
      id,
      name,
      passed,
      detail,
      durationMs: performance.now() - t0,
    };
    results.push(result);
    onProgress?.(result);
  };

  // Helper to determine current default background RGB directly from an empty cell
  term.reset();
  term.write('\x1b[?25l');
  await nextPaintedFrame();
  const bgRgb = sampleCenterRgb(readCellPixels(ctx, dpr, cellW, cellH, 0, 0));

  // Check 1: 24-bit TrueColor RGB accuracy
  await runCheck('truecolor', '24-bit TrueColor RGB Accuracy', async () => {
    term.reset();
    const swatches: Array<[number, number, number]> = [
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [137, 180, 250],
      [243, 139, 168],
      [166, 227, 161],
    ];
    let s = '\x1b[?25l\x1b[1;1H';
    for (const [r, g, b] of swatches) {
      s += `${rgbBg(r, g, b)}  `;
    }
    term.write(s + '\x1b[0m');
    await nextPaintedFrame();

    let maxErr = 0;
    const mismatches: string[] = [];
    for (let i = 0; i < swatches.length; i++) {
      const expected = swatches[i];
      const actual = sampleCenterRgb(readCellPixels(ctx, dpr, cellW, cellH, i * 2, 0, 2));
      const err = rgbDiff(expected, actual);
      if (err > maxErr) maxErr = err;
      if (err > 4) {
        mismatches.push(`#${i} exp(${expected}) got(${actual})`);
      }
    }
    return {
      passed: mismatches.length === 0,
      detail:
        mismatches.length === 0
          ? `All ${swatches.length} RGB swatches matched (max channel Δ = ${maxErr})`
          : mismatches.join('; '),
    };
  });

  // Check 2: No Ghost Cursor Artifacts
  await runCheck('cursor-ghost', 'Cursor Movement Ghosting Cleanup', async () => {
    term.reset();
    term.focus();
    // Show block cursor at (col 4, row 2)
    term.write('\x1b[?25h\x1b[3;5H');
    await nextPaintedFrame();
    const beforeMove = readCellPixels(ctx, dpr, cellW, cellH, 4, 2);
    const cursorPixelsBefore = countNonMatchingPixels(beforeMove, bgRgb, 8);

    // Teleport cursor to (col 18, row 8)
    term.write('\x1b[9;19H');
    await nextPaintedFrame();
    const afterMoveOldCell = readCellPixels(ctx, dpr, cellW, cellH, 4, 2);
    const leftoverPixels = countNonMatchingPixels(afterMoveOldCell, bgRgb, 6);
    const newCursorCell = readCellPixels(ctx, dpr, cellW, cellH, 18, 8);
    const cursorPixelsAfter = countNonMatchingPixels(newCursorCell, bgRgb, 8);

    const passed = cursorPixelsBefore > 0 && cursorPixelsAfter > 0 && leftoverPixels === 0;
    return {
      passed,
      detail: passed
        ? `Cursor drawn (${cursorPixelsBefore}px -> ${cursorPixelsAfter}px); 0 ghost pixels left at old cell`
        : `before=${cursorPixelsBefore}px, after=${cursorPixelsAfter}px, ghostLeftover=${leftoverPixels}px`,
    };
  });

  // Check 3: Partial Dirty-Row Clear (No Stale Glyph Remnants)
  await runCheck('dirty-clear', 'Partial Dirty-Row Clear Integrity', async () => {
    term.reset();
    term.write('\x1b[?25l\x1b[4;1H\x1b[1;38;2;255;255;255;48;2;243;139;168m████████████████████████\x1b[0m');
    await nextPaintedFrame();
    const filled = countNonMatchingPixels(readCellPixels(ctx, dpr, cellW, cellH, 0, 3, 24), bgRgb, 8);

    // Clear just that single line with EL2 (partial dirty update)
    term.write('\x1b[4;1H\x1b[2K');
    await nextPaintedFrame();
    const cleared = countNonMatchingPixels(readCellPixels(ctx, dpr, cellW, cellH, 0, 3, 24), bgRgb, 6);

    const passed = filled > 50 && cleared === 0;
    return {
      passed,
      detail: passed
        ? `Cleared ${filled} bright pixels cleanly back to default bg (0 remnants)`
        : `filled=${filled}px, remnantsAfterClear=${cleared}px`,
    };
  });

  // Check 4: Wide CJK Character Render & Half-Overwrite Cleanup
  await runCheck('wide-char', 'Wide CJK Render & Half-Overwrite Cleanup', async () => {
    term.reset();
    term.write('\x1b[?25l\x1b[2;1H\x1b[38;2;255;255;255m日本語テスト\x1b[0m');
    await nextPaintedFrame();
    const wideBefore = countNonMatchingPixels(readCellPixels(ctx, dpr, cellW, cellH, 0, 1, 2), bgRgb, 12);

    // Overwrite the RIGHT half (col 2, 1-indexed) of '日' with a space
    term.write('\x1b[2;2H ');
    await nextPaintedFrame();
    const afterSplit = countNonMatchingPixels(readCellPixels(ctx, dpr, cellW, cellH, 0, 1, 2), bgRgb, 6);

    const passed = wideBefore > 10 && afterSplit === 0;
    return {
      passed,
      detail: passed
        ? `Wide glyph rendered (${wideBefore}px); overwriting right half cleanly erased both cells (0px)`
        : `wideBefore=${wideBefore}px, remnantsAfterHalfOverwrite=${afterSplit}px`,
    };
  });

  // Check 5: Background Span Batching & Checkerboard Seams
  await runCheck('bg-seams', 'Background Span Batching & Zero Seams', async () => {
    term.reset();
    const c1: [number, number, number] = [243, 139, 168];
    const c2: [number, number, number] = [137, 180, 250];
    // Row 0: continuous 10-cell span; Row 1: alternating 1-cell checkerboard
    const row0 = `${rgbBg(...c1)}${' '.repeat(10)}\x1b[0m`;
    let row1 = '';
    for (let i = 0; i < 10; i++) {
      row1 += `${i % 2 === 0 ? rgbBg(...c1) : rgbBg(...c2)} `;
    }
    term.write(`\x1b[?25l\x1b[1;1H${row0}\x1b[2;1H${row1}\x1b[0m`);
    await nextPaintedFrame();

    const spanImg = readCellPixels(ctx, dpr, cellW, cellH, 0, 0, 10);
    const spanBad = countNonMatchingPixels(spanImg, c1, 5);

    let checkerMismatch = 0;
    for (let i = 0; i < 10; i++) {
      const expected = i % 2 === 0 ? c1 : c2;
      const cellImg = readCellPixels(ctx, dpr, cellW, cellH, i, 1, 1);
      if (rgbDiff(expected, sampleCenterRgb(cellImg)) > 5) checkerMismatch++;
    }

    const passed = spanBad === 0 && checkerMismatch === 0;
    return {
      passed,
      detail: passed
        ? `10-cell batched bar has 0 seam pixels; all 10 alternating checkerboard cells exact`
        : `spanSeamPixels=${spanBad}, checkerboardMismatches=${checkerMismatch}`,
    };
  });

  // Check 5b: Half-Block (▀) Tile Seam Check (Horizontal & Vertical)
  await runCheck('halfblock-seams', 'Half-Block (▀) Zero Tile Seams', async () => {
    term.reset();
    const topRgb: [number, number, number] = [243, 139, 168];
    const botRgb: [number, number, number] = [137, 180, 250];
    const line = `${rgbFg(...topRgb)}${rgbBg(...botRgb)}${'▀'.repeat(12)}\x1b[0m`;
    term.write(`\x1b[?25l\x1b[1;1H${line}\x1b[2;1H${line}`);
    await nextPaintedFrame();

    let topEdgeBad = 0;
    let botEdgeBad = 0;
    let midSeamBad = 0;

    for (let r = 0; r < 2; r++) {
      const img = readCellPixels(ctx, dpr, cellW, cellH, 0, r, 12);
      const wPx = img.width;
      const hPx = img.height;
      const d = img.data;

      // Top scanline (y = 0) across all 12 tiles must be 100% topRgb (no horizontal/vertical gaps)
      for (let x = 0; x < wPx; x++) {
        const i = x * 4;
        if (rgbDiff([d[i], d[i + 1], d[i + 2]], topRgb) > 4) topEdgeBad++;
      }

      // Bottom scanline (y = hPx - 1) across all 12 tiles must be 100% botRgb
      const botRowOff = (hPx - 1) * wPx * 4;
      for (let x = 0; x < wPx; x++) {
        const i = botRowOff + x * 4;
        if (rgbDiff([d[i], d[i + 1], d[i + 2]], botRgb) > 4) botEdgeBad++;
      }

      // Every pixel in the entire tile strip must be strictly topRgb or botRgb (zero blended seams)
      for (let i = 0; i < d.length; i += 4) {
        const px: [number, number, number] = [d[i], d[i + 1], d[i + 2]];
        if (rgbDiff(px, topRgb) > 4 && rgbDiff(px, botRgb) > 4) midSeamBad++;
      }
    }

    const passed = topEdgeBad === 0 && botEdgeBad === 0 && midSeamBad === 0;
    return {
      passed,
      detail: passed
        ? `2×12 half-block (▀) grid is 100% seamless (0 top/bottom/column gap pixels)`
        : `topEdgeBad=${topEdgeBad}px, botEdgeBad=${botEdgeBad}px, blendedSeams=${midSeamBad}px`,
    };
  });

  // Check 6: Curly Underline (4:3) + SGR 58 Custom Color + Strike + Overline
  await runCheck('decorations-px', 'Undercurl (SGR 4:3 + 58), Strike & Overline', async () => {
    term.reset();
    const ulColor: [number, number, number] = [255, 85, 170];
    const fgColor: [number, number, number] = [166, 227, 161];
    // Draw spaces with curly underline (custom magenta) and spaces with strikethrough+overline (green)
    term.write(
      `\x1b[?25l\x1b[2;1H\x1b[4:3;58:2::255:85:170m      \x1b[0m` +
        `\x1b[3;1H\x1b[9;53;38;2;166;227;161m      \x1b[0m`,
    );
    await nextPaintedFrame();

    const curlImg = readCellPixels(ctx, dpr, cellW, cellH, 0, 1, 6);
    const curlPx = countMatchingPixels(curlImg, ulColor, 40);

    const strikeOverImg = readCellPixels(ctx, dpr, cellW, cellH, 0, 2, 6);
    const strikeOverPx = countMatchingPixels(strikeOverImg, fgColor, 40);

    // Check row below curly underline (row 2 isn't empty, check row 3 col 0..5 for any bleed)
    term.write(`\x1b[5;1H\x1b[4:3;58:2::255:85:170m      \x1b[0m`);
    await nextPaintedFrame();
    const belowCurlImg = readCellPixels(ctx, dpr, cellW, cellH, 0, 5, 6);
    const bleedPx = countNonMatchingPixels(belowCurlImg, bgRgb, 8);

    const passed = curlPx > 10 && strikeOverPx > 10 && bleedPx === 0;
    return {
      passed,
      detail: passed
        ? `Curly SGR58 (${curlPx}px), Strike+Overline (${strikeOverPx}px), 0px bleed into row below`
        : `curlPx=${curlPx}, strikeOverPx=${strikeOverPx}, bleedBelow=${bleedPx}px`,
    };
  });

  // Check 7: Alternate Screen Restore Integrity
  await runCheck('alt-screen', 'Alternate Screen Enter/Exit Restore', async () => {
    term.reset();
    term.write('\x1b[?25l\x1b[1;1H\x1b[48;2;137;180;250;38;2;17;17;27m NORMAL SCREEN REFERENCE \x1b[0m');
    await nextPaintedFrame();
    const baseline = readCellPixels(ctx, dpr, cellW, cellH, 0, 0, 25);

    // Enter alt screen and blast red everywhere
    term.write('\x1b[?1049h\x1b[1;1H\x1b[48;2;255;0;0m                         \x1b[0m');
    await nextPaintedFrame();
    const inAlt = readCellPixels(ctx, dpr, cellW, cellH, 0, 0, 25);
    const diffInAlt = imageDataDiffPixels(baseline, inAlt, 8);

    // Exit alt screen
    term.write('\x1b[?1049l');
    await nextPaintedFrame();
    const restored = readCellPixels(ctx, dpr, cellW, cellH, 0, 0, 25);
    const diffAfterRestore = imageDataDiffPixels(baseline, restored, 4);

    const passed = diffInAlt > 100 && diffAfterRestore === 0;
    return {
      passed,
      detail: passed
        ? `Alt screen painted (${diffInAlt}px changed) and restored pixel-identically (0px diff)`
        : `diffInAlt=${diffInAlt}px, diffAfterRestore=${diffAfterRestore}px`,
    };
  });

  // Check 8: Selection Highlight & Clear Integrity
  await runCheck('selection', 'Selection Highlight & Clear Integrity', async () => {
    term.reset();
    term.write('\x1b[?25l\x1b[2;1HSelection Test Line 12345');
    await nextPaintedFrame();
    const beforeSel = readCellPixels(ctx, dpr, cellW, cellH, 0, 1, 14);

    term.select(0, 1, 14);
    await nextPaintedFrame();
    const duringSel = readCellPixels(ctx, dpr, cellW, cellH, 0, 1, 14);
    const changedDuringSel = imageDataDiffPixels(beforeSel, duringSel, 6);

    term.clearSelection();
    await nextPaintedFrame();
    const afterClear = readCellPixels(ctx, dpr, cellW, cellH, 0, 1, 14);
    const diffAfterClear = imageDataDiffPixels(beforeSel, afterClear, 4);

    const passed = changedDuringSel > 50 && diffAfterClear === 0;
    return {
      passed,
      detail: passed
        ? `Selection tinted ${changedDuringSel}px and cleared back pixel-identically (0px diff)`
        : `changedDuringSel=${changedDuringSel}px, diffAfterClear=${diffAfterClear}px`,
    };
  });

  return results;
}
