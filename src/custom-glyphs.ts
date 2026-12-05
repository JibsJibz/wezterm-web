/**
 * Pixel-snapped geometric rendering for Unicode Block Elements (U+2580–U+259F)
 * and Box Drawing characters (U+2500–U+257F).
 *
 * Drawing these directly with snapped Canvas 2D rectangles eliminates the
 * horizontal and vertical tile seams caused by font metrics / lineHeight
 * leading and fractional devicePixelRatio scaling.
 */

// Arm weights: 0 = none, 1 = light, 2 = heavy, 3 = double
// Packed as [up, right, down, left]
const BOX_ARMS: Readonly<Record<number, readonly [number, number, number, number]>> = {
  // Horizontal & vertical lines
  0x2500: [0, 1, 0, 1], // ─
  0x2501: [0, 2, 0, 2], // ━
  0x2502: [1, 0, 1, 0], // │
  0x2503: [2, 0, 2, 0], // ┃
  // Corners (light/heavy)
  0x250c: [0, 1, 1, 0], // ┌
  0x250d: [0, 2, 1, 0], // ┍
  0x250e: [0, 1, 2, 0], // ┎
  0x250f: [0, 2, 2, 0], // ┏
  0x2510: [0, 0, 1, 1], // ┐
  0x2511: [0, 0, 1, 2], // ┑
  0x2512: [0, 0, 2, 1], // ┒
  0x2513: [0, 0, 2, 2], // ┓
  0x2514: [1, 1, 0, 0], // └
  0x2515: [1, 2, 0, 0], // ┕
  0x2516: [2, 1, 0, 0], // ┖
  0x2517: [2, 2, 0, 0], // ┗
  0x2518: [1, 0, 0, 1], // ┘
  0x2519: [1, 0, 0, 2], // ┙
  0x251a: [2, 0, 0, 1], // ┚
  0x251b: [2, 0, 0, 2], // ┛
  // T-junctions left (├..┣)
  0x251c: [1, 1, 1, 0], // ├
  0x251d: [1, 2, 1, 0], // ┝
  0x251e: [2, 1, 1, 0], // ┞
  0x251f: [1, 1, 2, 0], // ┟
  0x2520: [2, 1, 2, 0], // ┠
  0x2521: [2, 2, 1, 0], // ┡
  0x2522: [1, 2, 2, 0], // ┢
  0x2523: [2, 2, 2, 0], // ┣
  // T-junctions right (┤..┫)
  0x2524: [1, 0, 1, 1], // ┤
  0x2525: [1, 0, 1, 2], // ┥
  0x2526: [2, 0, 1, 1], // ┦
  0x2527: [1, 0, 2, 1], // ┧
  0x2528: [2, 0, 2, 1], // ┨
  0x2529: [2, 0, 1, 2], // ┩
  0x252a: [1, 0, 2, 2], // ┪
  0x252b: [2, 0, 2, 2], // ┫
  // T-junctions top (┬..┳)
  0x252c: [0, 1, 1, 1], // ┬
  0x252d: [0, 1, 1, 2], // ┭
  0x252e: [0, 2, 1, 1], // ┮
  0x252f: [0, 2, 1, 2], // ┯
  0x2530: [0, 1, 2, 1], // ┰
  0x2531: [0, 1, 2, 2], // ┱
  0x2532: [0, 2, 2, 1], // ┲
  0x2533: [0, 2, 2, 2], // ┳
  // T-junctions bottom (┴..┻)
  0x2534: [1, 1, 0, 1], // ┴
  0x2535: [1, 1, 0, 2], // ┵
  0x2536: [1, 2, 0, 1], // ┶
  0x2537: [1, 2, 0, 2], // ┷
  0x2538: [2, 1, 0, 1], // ┸
  0x2539: [2, 1, 0, 2], // ┹
  0x253a: [2, 2, 0, 1], // ┺
  0x253b: [2, 2, 0, 2], // ┻
  // Crosses (┼..╋)
  0x253c: [1, 1, 1, 1], // ┼
  0x253d: [1, 1, 1, 2], // ┽
  0x253e: [1, 2, 1, 1], // ┾
  0x253f: [1, 2, 1, 2], // ┿
  0x2540: [2, 1, 1, 1], // ╀
  0x2541: [1, 1, 2, 1], // ╁
  0x2542: [2, 1, 2, 1], // ╂
  0x2543: [2, 1, 1, 2], // ╃
  0x2544: [2, 2, 1, 1], // ╄
  0x2545: [1, 1, 2, 2], // ╅
  0x2546: [1, 2, 2, 1], // ╆
  0x2547: [2, 2, 1, 2], // ╇
  0x2548: [1, 2, 2, 2], // ╈
  0x2549: [2, 1, 2, 2], // ╉
  0x254a: [2, 2, 2, 1], // ╊
  0x254b: [2, 2, 2, 2], // ╋
  // Double & mixed single/double lines
  0x2550: [0, 3, 0, 3], // ═
  0x2551: [3, 0, 3, 0], // ║
  0x2552: [0, 3, 1, 0], // ╒
  0x2553: [0, 1, 3, 0], // ╓
  0x2554: [0, 3, 3, 0], // ╔
  0x2555: [0, 0, 1, 3], // ╕
  0x2556: [0, 0, 3, 1], // ╖
  0x2557: [0, 0, 3, 3], // ╗
  0x2558: [1, 3, 0, 0], // ╘
  0x2559: [3, 1, 0, 0], // ╙
  0x255a: [3, 3, 0, 0], // ╚
  0x255b: [1, 0, 0, 3], // ╛
  0x255c: [3, 0, 0, 1], // ╜
  0x255d: [3, 0, 0, 3], // ╝
  0x255e: [1, 3, 1, 0], // ╞
  0x255f: [3, 1, 3, 0], // ╟
  0x2560: [3, 3, 3, 0], // ╠
  0x2561: [1, 0, 1, 3], // ╡
  0x2562: [3, 0, 3, 1], // ╢
  0x2563: [3, 0, 3, 3], // ╣
  0x2564: [0, 3, 1, 3], // ╤
  0x2565: [0, 1, 3, 1], // ╥
  0x2566: [0, 3, 3, 3], // ╦
  0x2567: [1, 3, 0, 3], // ╧
  0x2568: [3, 1, 0, 1], // ╨
  0x2569: [3, 3, 0, 3], // ╩
  0x256a: [1, 3, 1, 3], // ╪
  0x256b: [3, 1, 3, 1], // ╫
  0x256c: [3, 3, 3, 3], // ╬
  // Half-lines
  0x2574: [0, 0, 0, 1], // ╴
  0x2575: [1, 0, 0, 0], // ╵
  0x2576: [0, 1, 0, 0], // ╶
  0x2577: [0, 0, 1, 0], // ╷
  0x2578: [0, 0, 0, 2], // ╸
  0x2579: [2, 0, 0, 0], // ╹
  0x257a: [0, 2, 0, 0], // ╺
  0x257b: [0, 0, 2, 0], // ╻
  0x257c: [0, 2, 0, 1], // ╼
  0x257d: [1, 0, 2, 0], // ╽
  0x257e: [0, 1, 0, 2], // ╾
  0x257f: [2, 0, 1, 0], // ╿
};

// Quadrant bitmask: 1=TL, 2=TR, 4=BL, 8=BR
const QUADRANT_MASKS: Readonly<Record<number, number>> = {
  0x2596: 4, // ▖ BL
  0x2597: 8, // ▗ BR
  0x2598: 1, // ▘ TL
  0x2599: 1 | 4 | 8, // ▙ TL+BL+BR
  0x259a: 1 | 8, // ▚ TL+BR
  0x259b: 1 | 2 | 4, // ▛ TL+TR+BL
  0x259c: 1 | 2 | 8, // ▜ TL+TR+BR
  0x259d: 2, // ▝ TR
  0x259e: 2 | 4, // ▞ TR+BL
  0x259f: 2 | 4 | 8, // ▟ TR+BL+BR
};

function snapPx(cssPx: number, dpr: number): number {
  return Math.round(cssPx * dpr) / dpr;
}

/**
 * Attempt to render a Unicode Block Element (U+2580–U+259F) or Box Drawing
 * character (U+2500–U+257F) using pixel-snapped Canvas 2D geometry.
 *
 * Returns `true` if the glyph was rendered geometrically, or `false` if the
 * caller should fall back to `ctx.fillText()`.
 *
 * Expects `x0, y0, x1, y1` to already be snapped to device pixels and
 * `ctx.fillStyle` (and any `dim` `ctx.globalAlpha`) to already be configured.
 */
export function drawCustomGlyph(
  ctx: CanvasRenderingContext2D,
  codepoint: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  dpr: number,
): boolean {
  if (codepoint < 0x2500 || codepoint > 0x259f) return false;

  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return false;

  // ==========================================================================
  // 1. Block Elements (U+2580–U+259F)
  // ==========================================================================
  if (codepoint >= 0x2580) {
    // U+2580 ▀ Upper half block
    if (codepoint === 0x2580) {
      const midY = snapPx(y0 + h * 0.5, dpr);
      ctx.fillRect(x0, y0, w, midY - y0);
      return true;
    }

    // U+2581..U+2588 ▁▂▃▄▅▆▇█ Lower 1/8..8/8 blocks
    if (codepoint >= 0x2581 && codepoint <= 0x2588) {
      const eighths = codepoint - 0x2580; // 1..8
      const topY = eighths === 8 ? y0 : snapPx(y1 - (h * eighths) / 8, dpr);
      ctx.fillRect(x0, topY, w, y1 - topY);
      return true;
    }

    // U+2589..U+258F ▉▊▋▌▍▎▏ Left 7/8..1/8 blocks
    if (codepoint >= 0x2589 && codepoint <= 0x258f) {
      const eighths = 0x2590 - codepoint; // 7..1
      const rightX = snapPx(x0 + (w * eighths) / 8, dpr);
      ctx.fillRect(x0, y0, rightX - x0, h);
      return true;
    }

    // U+2590 ▐ Right half block
    if (codepoint === 0x2590) {
      const midX = snapPx(x0 + w * 0.5, dpr);
      ctx.fillRect(midX, y0, x1 - midX, h);
      return true;
    }

    // U+2591..U+2593 ░▒▓ Light / Medium / Dark shade
    if (codepoint >= 0x2591 && codepoint <= 0x2593) {
      const prevAlpha = ctx.globalAlpha;
      const shadeAlpha = codepoint === 0x2591 ? 0.25 : codepoint === 0x2592 ? 0.5 : 0.75;
      ctx.globalAlpha = prevAlpha * shadeAlpha;
      ctx.fillRect(x0, y0, w, h);
      ctx.globalAlpha = prevAlpha;
      return true;
    }

    // U+2594 ▔ Upper 1/8 block
    if (codepoint === 0x2594) {
      const botY = Math.max(snapPx(y0 + 1 / dpr, dpr), snapPx(y0 + h / 8, dpr));
      ctx.fillRect(x0, y0, w, botY - y0);
      return true;
    }

    // U+2595 ▕ Right 1/8 block
    if (codepoint === 0x2595) {
      const leftX = Math.min(snapPx(x1 - 1 / dpr, dpr), snapPx(x1 - w / 8, dpr));
      ctx.fillRect(leftX, y0, x1 - leftX, h);
      return true;
    }

    // U+2596..U+259F Quadrant blocks
    const mask = QUADRANT_MASKS[codepoint];
    if (mask !== undefined) {
      const midX = snapPx(x0 + w * 0.5, dpr);
      const midY = snapPx(y0 + h * 0.5, dpr);
      if (mask & 1) ctx.fillRect(x0, y0, midX - x0, midY - y0);
      if (mask & 2) ctx.fillRect(midX, y0, x1 - midX, midY - y0);
      if (mask & 4) ctx.fillRect(x0, midY, midX - x0, y1 - midY);
      if (mask & 8) ctx.fillRect(midX, midY, x1 - midX, y1 - midY);
      return true;
    }

    return false;
  }

  // ==========================================================================
  // 2. Box Drawing (U+2500–U+257F)
  // ==========================================================================

  const lightPx = Math.max(1, Math.round(dpr));
  const heavyPx = Math.max(2, Math.round(dpr * 2));
  const light = lightPx / dpr;
  const heavy = heavyPx / dpr;
  const cx = snapPx(x0 + w * 0.5 - light * 0.5, dpr);
  const cy = snapPx(y0 + h * 0.5 - light * 0.5, dpr);

  // Rounded corners ╭ ╮ ╯ ╰ (U+256D..U+2570)
  if (codepoint >= 0x256d && codepoint <= 0x2570) {
    const strokeCx = cx + light * 0.5;
    const strokeCy = cy + light * 0.5;
    const r = Math.min(w * 0.5, h * 0.5, Math.max(2, w * 0.45));
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = light;
    ctx.beginPath();
    if (codepoint === 0x256d) {
      // ╭ right + down
      ctx.moveTo(x1, strokeCy);
      ctx.lineTo(strokeCx + r, strokeCy);
      ctx.quadraticCurveTo(strokeCx, strokeCy, strokeCx, strokeCy + r);
      ctx.lineTo(strokeCx, y1);
    } else if (codepoint === 0x256e) {
      // ╮ left + down
      ctx.moveTo(x0, strokeCy);
      ctx.lineTo(strokeCx - r, strokeCy);
      ctx.quadraticCurveTo(strokeCx, strokeCy, strokeCx, strokeCy + r);
      ctx.lineTo(strokeCx, y1);
    } else if (codepoint === 0x256f) {
      // ╯ left + up
      ctx.moveTo(x0, strokeCy);
      ctx.lineTo(strokeCx - r, strokeCy);
      ctx.quadraticCurveTo(strokeCx, strokeCy, strokeCx, strokeCy - r);
      ctx.lineTo(strokeCx, y0);
    } else {
      // ╰ right + up
      ctx.moveTo(x1, strokeCy);
      ctx.lineTo(strokeCx + r, strokeCy);
      ctx.quadraticCurveTo(strokeCx, strokeCy, strokeCx, strokeCy - r);
      ctx.lineTo(strokeCx, y0);
    }
    ctx.stroke();
    return true;
  }

  const arms = BOX_ARMS[codepoint];
  if (!arms) return false;

  const [up, right, down, left] = arms;
  const hasDoubleV = up === 3 || down === 3;
  const hasDoubleH = left === 3 || right === 3;

  const gap = Math.max(light, snapPx(Math.max(1.5, Math.min(w, h) * 0.16), dpr));
  const vxL = snapPx(cx - gap, dpr);
  const vxR = snapPx(cx + gap, dpr);
  const hyT = snapPx(cy - gap, dpr);
  const hyB = snapPx(cy + gap, dpr);

  const vThick = (weight: number) => (weight === 2 ? heavy : light);
  const vX = (weight: number) =>
    weight === 2 ? snapPx(cx - (heavy - light) * 0.5, dpr) : cx;
  const hY = (weight: number) =>
    weight === 2 ? snapPx(cy - (heavy - light) * 0.5, dpr) : cy;

  // Center junction extents so arms meet cleanly with no notch
  const centerTop = hasDoubleH ? hyT : hY(Math.max(left, right) === 2 ? 2 : 1);
  const centerBot = hasDoubleH
    ? hyB + light
    : hY(Math.max(left, right) === 2 ? 2 : 1) + vThick(Math.max(left, right));
  const centerLeft = hasDoubleV ? vxL : vX(Math.max(up, down) === 2 ? 2 : 1);
  const centerRight = hasDoubleV
    ? vxR + light
    : vX(Math.max(up, down) === 2 ? 2 : 1) + vThick(Math.max(up, down));

  // Up arm
  if (up === 3) {
    const endL = left === 3 ? hyT + light : right === 3 && !down ? hyB + light : centerBot;
    const endR = right === 3 ? hyT + light : left === 3 && !down ? hyB + light : centerBot;
    ctx.fillRect(vxL, y0, light, endL - y0);
    ctx.fillRect(vxR, y0, light, endR - y0);
  } else if (up > 0) {
    const t = vThick(up);
    const rx = vX(up);
    const endY = down > 0 ? centerBot : hasDoubleH ? hyB + light : centerBot;
    ctx.fillRect(rx, y0, t, endY - y0);
  }

  // Down arm
  if (down === 3) {
    const startL = left === 3 ? hyB : right === 3 && !up ? hyT : centerTop;
    const startR = right === 3 ? hyB : left === 3 && !up ? hyT : centerTop;
    ctx.fillRect(vxL, startL, light, y1 - startL);
    ctx.fillRect(vxR, startR, light, y1 - startR);
  } else if (down > 0) {
    const t = vThick(down);
    const rx = vX(down);
    const startY = up > 0 ? centerTop : hasDoubleH ? hyT : centerTop;
    ctx.fillRect(rx, startY, t, y1 - startY);
  }

  // Left arm
  if (left === 3) {
    const endT = up === 3 ? vxL + light : down === 3 && !right ? vxR + light : centerRight;
    const endB = down === 3 ? vxL + light : up === 3 && !right ? vxR + light : centerRight;
    ctx.fillRect(x0, hyT, endT - x0, light);
    ctx.fillRect(x0, hyB, endB - x0, light);
  } else if (left > 0) {
    const t = vThick(left);
    const ry = hY(left);
    const endX = right > 0 ? centerRight : hasDoubleV ? vxR + light : centerRight;
    ctx.fillRect(x0, ry, endX - x0, t);
  }

  // Right arm
  if (right === 3) {
    const startT = up === 3 ? vxR : down === 3 && !left ? vxL : centerLeft;
    const startB = down === 3 ? vxR : up === 3 && !left ? vxL : centerLeft;
    ctx.fillRect(startT, hyT, x1 - startT, light);
    ctx.fillRect(startB, hyB, x1 - startB, light);
  } else if (right > 0) {
    const t = vThick(right);
    const ry = hY(right);
    const startX = left > 0 ? centerLeft : hasDoubleV ? vxL : centerLeft;
    ctx.fillRect(startX, ry, x1 - startX, t);
  }

  return true;
}
