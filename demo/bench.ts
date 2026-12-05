import {
  FitAddon,
  init,
  Terminal,
  type CursorStyle,
  type ITerminalOptions,
} from 'wezterm-web';
import {
  BENCH_SCENES,
  runVisualArtifactChecks,
  type BenchScene,
  type SceneId,
  type VisualCheckResult,
} from './bench-scenes';

interface SceneBenchMetrics {
  sceneId: SceneId;
  sceneName: string;
  cols: number;
  rows: number;
  frames: number;
  durationMs: number;
  avgFps: number;
  onePercentLowFps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  jankFrames: number;
  avgWriteMs: number;
  throughputMBs: number;
}

interface BenchHarnessApi {
  selectScene(id: SceneId): void;
  runVisualChecks(): Promise<VisualCheckResult[]>;
  runFullSuite(durationPerSceneMs?: number): Promise<{
    checks: VisualCheckResult[];
    benchmarks: SceneBenchMetrics[];
  }>;
  getCanvasDataUrl(): string | null;
  getState(): {
    sceneId: SceneId;
    cols: number;
    rows: number;
    lastChecks: VisualCheckResult[];
    lastSuite: SceneBenchMetrics[];
  };
}

declare global {
  interface Window {
    __weztermBench?: BenchHarnessApi;
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return sorted[idx];
}

function computeStats(
  scene: BenchScene,
  cols: number,
  rows: number,
  frameDeltas: number[],
  writeTimes: number[],
  totalBytes: number,
  durationMs: number,
): SceneBenchMetrics {
  const sorted = [...frameDeltas].sort((a, b) => a - b);
  const frames = frameDeltas.length;
  const avgFps = durationMs > 0 ? (frames / durationMs) * 1000 : 0;
  const p50Ms = percentile(sorted, 50);
  const p95Ms = percentile(sorted, 95);
  const p99Ms = percentile(sorted, 99);
  const onePercentLowFps = p99Ms > 0 ? 1000 / p99Ms : 0;
  const jankFrames = frameDeltas.filter((d) => d > 16.7).length;
  const avgWriteMs =
    writeTimes.length > 0
      ? writeTimes.reduce((acc, v) => acc + v, 0) / writeTimes.length
      : 0;
  const throughputMBs = durationMs > 0 ? totalBytes / (1024 * 1024) / (durationMs / 1000) : 0;

  return {
    sceneId: scene.id,
    sceneName: scene.shortName,
    cols,
    rows,
    frames,
    durationMs,
    avgFps,
    onePercentLowFps,
    p50Ms,
    p95Ms,
    p99Ms,
    jankFrames,
    avgWriteMs,
    throughputMBs,
  };
}

function drawSparkline(canvas: HTMLCanvasElement, samples: number[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = '#181825';
  ctx.fillRect(0, 0, w, h);

  const maxMs = 40;
  // 16.67ms (60fps) reference line
  const y60 = h - (16.67 / maxMs) * h;
  ctx.strokeStyle = 'rgba(166, 227, 161, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y60);
  ctx.lineTo(w, y60);
  ctx.stroke();

  if (samples.length < 2) return;
  const maxSamples = 120;
  const startIdx = Math.max(0, samples.length - maxSamples);
  const visible = samples.slice(startIdx);
  const stepX = w / Math.max(1, maxSamples - 1);

  for (let i = 0; i < visible.length; i++) {
    const ms = visible[i];
    const barH = Math.min(h, (ms / maxMs) * h);
    const x = i * stepX;
    ctx.fillStyle = ms <= 16.7 ? '#89b4fa' : ms <= 25 ? '#f9e2af' : '#f38ba8';
    ctx.fillRect(x, h - barH, Math.max(1.5, stepX - 0.5), barH);
  }
}

async function main() {
  await init('/wezterm-vt.wasm');

  const params = new URLSearchParams(window.location.search);
  const initialSceneParam = (params.get('scene') as SceneId | null) ?? 'gallery';
  const initialGridParam = params.get('grid') ?? '120x36';

  const container = document.getElementById('terminal')!;
  const sceneButtonsEl = document.getElementById('scene-buttons')!;
  const sceneDescEl = document.getElementById('scene-desc')!;
  const sceneChecklistEl = document.getElementById('scene-checklist')!;

  const hudFps = document.getElementById('hud-fps')!;
  const hudFrame = document.getElementById('hud-frame')!;
  const hudJank = document.getElementById('hud-jank')!;
  const hudWrite = document.getElementById('hud-write')!;
  const hudThroughput = document.getElementById('hud-throughput')!;
  const hudGrid = document.getElementById('hud-grid')!;
  const sparklineCanvas = document.getElementById('sparkline') as HTMLCanvasElement;

  const btnChecks = document.getElementById('btn-checks') as HTMLButtonElement;
  const btnSuite = document.getElementById('btn-suite') as HTMLButtonElement;
  const btnPause = document.getElementById('btn-pause') as HTMLButtonElement;
  const selectGrid = document.getElementById('select-grid') as HTMLSelectElement;
  const selectCursor = document.getElementById('select-cursor') as HTMLSelectElement;
  const btnFontDec = document.getElementById('btn-font-dec') as HTMLButtonElement;
  const btnFontInc = document.getElementById('btn-font-inc') as HTMLButtonElement;
  const btnPng = document.getElementById('btn-png') as HTMLButtonElement;
  const btnCopyJson = document.getElementById('btn-copy-json') as HTMLButtonElement;

  const checksSummaryEl = document.getElementById('checks-summary')!;
  const checkListEl = document.getElementById('check-list')!;
  const suiteStatusEl = document.getElementById('suite-status')!;
  const resultsContainerEl = document.getElementById('results-container')!;

  const opts: ITerminalOptions = {
    cols: 120,
    rows: 36,
    fontSize: 14,
    lineHeight: 1.0,
    cursorStyle: 'block',
    cursorBlink: false,
    scrollback: 2000,
    disableStdin: true,
  };

  const term = new Terminal(opts);
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(container);

  let currentFontSize = opts.fontSize ?? 14;
  let currentScene: BenchScene =
    BENCH_SCENES.find((s) => s.id === initialSceneParam) ?? BENCH_SCENES[0];
  let paused = false;
  let busy = false;
  let rafId = 0;
  let frameCount = 0;
  let sceneStartMs = 0;
  let lastFrameMs = 0;
  let totalBytes = 0;
  let lastHudUpdateMs = 0;

  let frameDeltas: number[] = [];
  let writeTimes: number[] = [];
  let recentSpark: number[] = [];
  let lastChecks: VisualCheckResult[] = [];
  let lastSuite: SceneBenchMetrics[] = [];

  function updateGridHud(): void {
    const m = term.getCellMetrics();
    const dpr = window.devicePixelRatio || 1;
    hudGrid.textContent = `${term.cols}×${term.rows} @ ${dpr.toFixed(1)}x (${m.width}×${m.height}px)`;
  }

  function applyGridMode(mode: string): void {
    if (mode === 'fit') {
      container.classList.remove('fixed-size');
      fitAddon.fit();
    } else {
      container.classList.add('fixed-size');
      const [cStr, rStr] = mode.split('x');
      const cols = Math.max(40, parseInt(cStr, 10) || 120);
      const rows = Math.max(16, parseInt(rStr, 10) || 36);
      term.resize(cols, rows);
    }
    updateGridHud();
  }

  if (['fit', '120x36', '80x24', '160x48'].includes(initialGridParam)) {
    selectGrid.value = initialGridParam;
  }
  applyGridMode(selectGrid.value);

  window.addEventListener('resize', () => {
    if (selectGrid.value === 'fit' && !busy) {
      fitAddon.fit();
      updateGridHud();
      if (!currentScene.animated) {
        currentScene.setup(term);
      }
    }
  });

  function stopLoop(): void {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function resetTelemetry(): void {
    frameCount = 0;
    sceneStartMs = performance.now();
    lastFrameMs = sceneStartMs;
    totalBytes = 0;
    lastHudUpdateMs = 0;
    frameDeltas = [];
    writeTimes = [];
    recentSpark = [];
    drawSparkline(sparklineCanvas, recentSpark);
    hudFps.textContent = currentScene.animated ? '...' : 'Static';
    hudFps.className = 'metric-value';
    hudFrame.textContent = '--';
    hudJank.textContent = '0';
    hudJank.className = 'metric-value';
    hudWrite.textContent = '--';
    hudThroughput.textContent = '--';
  }

  function updateLiveHud(now: number): void {
    if (now - lastHudUpdateMs < 200) return;
    lastHudUpdateMs = now;

    // Use rolling window of last 120 frames for crisp live HUD
    const winDeltas = frameDeltas.slice(-120);
    const winWrites = writeTimes.slice(-120);
    if (winDeltas.length === 0) return;

    const avgDelta = winDeltas.reduce((a, b) => a + b, 0) / winDeltas.length;
    const fps = avgDelta > 0 ? 1000 / avgDelta : 0;
    const sorted = [...winDeltas].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const p99 = percentile(sorted, 99);
    const jank = frameDeltas.filter((d) => d > 16.7).length;
    const avgWrite = winWrites.reduce((a, b) => a + b, 0) / Math.max(1, winWrites.length);
    const elapsedSec = Math.max(0.001, (now - sceneStartMs) / 1000);
    const mbps = totalBytes / (1024 * 1024) / elapsedSec;

    hudFps.textContent = `${fps.toFixed(1)}`;
    hudFps.className =
      'metric-value ' + (fps >= 55 ? 'good' : fps >= 35 ? 'warn' : 'bad');
    hudFrame.textContent = `${p50.toFixed(1)} / ${p95.toFixed(1)} / ${p99.toFixed(1)} ms`;
    hudJank.textContent = `${jank}`;
    hudJank.className = 'metric-value ' + (jank === 0 ? 'good' : jank < 5 ? 'warn' : 'bad');
    hudWrite.textContent = `${avgWrite.toFixed(2)} ms`;
    hudThroughput.textContent = `${mbps.toFixed(2)} MB/s`;

    drawSparkline(sparklineCanvas, recentSpark);
  }

  function renderSceneMeta(scene: BenchScene): void {
    sceneDescEl.textContent = scene.description;
    sceneChecklistEl.replaceChildren();
    for (const tip of scene.whatToCheck) {
      const li = document.createElement('li');
      li.textContent = tip;
      sceneChecklistEl.appendChild(li);
    }

    for (const btn of sceneButtonsEl.querySelectorAll<HTMLButtonElement>('button[data-scene]')) {
      btn.classList.toggle('active', btn.dataset.scene === scene.id);
    }
    btnPause.disabled = !scene.animated || busy;
    btnPause.textContent = paused ? 'Resume' : 'Pause';
  }

  function startAnimationLoop(): void {
    stopLoop();
    if (!currentScene.animated || !currentScene.step || paused) return;

    lastFrameMs = performance.now();
    const tick = (now: number) => {
      if (paused || busy || !currentScene.animated || !currentScene.step) {
        rafId = 0;
        return;
      }

      const delta = now - lastFrameMs;
      lastFrameMs = now;
      if (frameCount > 0 && delta > 0 && delta < 1000) {
        frameDeltas.push(delta);
        recentSpark.push(delta);
        if (recentSpark.length > 180) recentSpark.shift();
      }

      const t0 = performance.now();
      const bytes = currentScene.step(term, frameCount, now - sceneStartMs);
      const writeMs = performance.now() - t0;

      writeTimes.push(writeMs);
      totalBytes += bytes;
      frameCount++;

      updateLiveHud(now);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
  }

  function selectScene(id: SceneId): void {
    if (busy) return;
    const found = BENCH_SCENES.find((s) => s.id === id);
    if (!found) return;
    stopLoop();
    currentScene = found;
    paused = false;
    renderSceneMeta(currentScene);
    resetTelemetry();

    const t0 = performance.now();
    const bytes = currentScene.setup(term);
    const writeMs = performance.now() - t0;
    totalBytes = bytes;
    hudWrite.textContent = `${writeMs.toFixed(2)} ms`;
    updateGridHud();

    if (currentScene.animated) {
      startAnimationLoop();
    }
  }

  function renderCheckResults(results: VisualCheckResult[]): void {
    checkListEl.replaceChildren();
    const passedCount = results.filter((r) => r.passed).length;
    const allPass = results.length > 0 && passedCount === results.length;

    checksSummaryEl.textContent = `${passedCount}/${results.length} PASS`;
    checksSummaryEl.className = 'pill ' + (allPass ? 'pass' : 'fail');

    for (const r of results) {
      const item = document.createElement('div');
      item.className = `check-item ${r.passed ? 'pass' : 'fail'}`;

      const row = document.createElement('div');
      row.className = 'check-row';

      const nameEl = document.createElement('span');
      nameEl.className = 'check-name';
      nameEl.textContent = r.name;

      const statusEl = document.createElement('span');
      statusEl.className = `check-status ${r.passed ? 'pass' : 'fail'}`;
      statusEl.textContent = `${r.passed ? 'PASS' : 'FAIL'} (${r.durationMs.toFixed(0)}ms)`;

      row.append(nameEl, statusEl);

      const detailEl = document.createElement('div');
      detailEl.className = 'check-detail';
      detailEl.textContent = r.detail;

      item.append(row, detailEl);
      checkListEl.appendChild(item);
    }
  }

  function renderSuiteResults(results: SceneBenchMetrics[]): void {
    if (results.length === 0) return;
    btnCopyJson.disabled = false;

    const table = document.createElement('table');
    table.className = 'results-table';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const col of ['Scene', 'FPS', '1% Low', 'p50/p95 ms', 'Write', 'MB/s']) {
      const th = document.createElement('th');
      th.textContent = col;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);

    const tbody = document.createElement('tbody');
    for (const r of results) {
      const tr = document.createElement('tr');
      const cells = [
        r.sceneName,
        r.avgFps.toFixed(1),
        r.onePercentLowFps.toFixed(1),
        `${r.p50Ms.toFixed(1)} / ${r.p95Ms.toFixed(1)}`,
        r.avgWriteMs.toFixed(2),
        r.throughputMBs.toFixed(2),
      ];
      for (const text of cells) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }

    table.append(thead, tbody);
    resultsContainerEl.replaceChildren(table);
  }

  function setBusy(nextBusy: boolean, statusText = ''): void {
    busy = nextBusy;
    suiteStatusEl.textContent = statusText;
    btnChecks.disabled = nextBusy;
    btnSuite.disabled = nextBusy;
    selectGrid.disabled = nextBusy;
    btnPause.disabled = nextBusy || !currentScene.animated;
    for (const btn of sceneButtonsEl.querySelectorAll<HTMLButtonElement>('button')) {
      btn.disabled = nextBusy;
    }
  }

  async function executeVisualChecks(restoreGallery = true): Promise<VisualCheckResult[]> {
    stopLoop();
    const prevScene = currentScene.id;
    setBusy(true, 'Running pixel-level visual artifact checks...');
    checksSummaryEl.textContent = 'Running...';
    checksSummaryEl.className = 'pill idle';
    checkListEl.replaceChildren();

    const collected: VisualCheckResult[] = [];
    const results = await runVisualArtifactChecks(term, (res) => {
      collected.push(res);
      renderCheckResults(collected);
    });
    lastChecks = results;
    renderCheckResults(results);

    setBusy(false, '');
    if (restoreGallery) {
      selectScene(prevScene);
    }
    return results;
  }

  function runTimedScene(scene: BenchScene, durationMs: number): Promise<SceneBenchMetrics> {
    return new Promise((resolve) => {
      stopLoop();
      currentScene = scene;
      paused = false;
      renderSceneMeta(scene);
      resetTelemetry();

      const setupBytes = scene.setup(term);
      totalBytes = setupBytes;

      const start = performance.now();
      let prev = start;
      let frames = 0;
      const deltas: number[] = [];
      const writes: number[] = [];
      let bytes = setupBytes;

      const tick = (now: number) => {
        const elapsed = now - start;
        const delta = now - prev;
        prev = now;

        if (frames > 0 && delta > 0 && delta < 1000) {
          deltas.push(delta);
          frameDeltas.push(delta);
          recentSpark.push(delta);
          if (recentSpark.length > 180) recentSpark.shift();
        }

        if (scene.step) {
          const t0 = performance.now();
          const b = scene.step(term, frames, elapsed);
          const wm = performance.now() - t0;
          writes.push(wm);
          writeTimes.push(wm);
          bytes += b;
          totalBytes = bytes;
        }
        frames++;
        updateLiveHud(now);

        if (elapsed >= durationMs) {
          rafId = 0;
          resolve(computeStats(scene, term.cols, term.rows, deltas, writes, bytes, elapsed));
          return;
        }
        rafId = requestAnimationFrame(tick);
      };

      rafId = requestAnimationFrame(tick);
    });
  }

  async function executeFullSuite(durationPerSceneMs = 3000): Promise<{
    checks: VisualCheckResult[];
    benchmarks: SceneBenchMetrics[];
  }> {
    stopLoop();
    setBusy(true, 'Step 1/2: Running pixel-level visual artifact checks...');

    const checks = await runVisualArtifactChecks(term, (res) => {
      lastChecks = [...lastChecks.filter((x) => x.id !== res.id), res];
      renderCheckResults(lastChecks);
    });
    lastChecks = checks;
    renderCheckResults(checks);

    const animatedScenes = BENCH_SCENES.filter((s) => s.animated);
    const suiteResults: SceneBenchMetrics[] = [];
    for (let i = 0; i < animatedScenes.length; i++) {
      const sc = animatedScenes[i];
      suiteStatusEl.textContent = `Step 2/2: Benchmarking "${sc.name}" (${i + 1}/${animatedScenes.length})...`;
      const metrics = await runTimedScene(sc, durationPerSceneMs);
      suiteResults.push(metrics);
      lastSuite = [...suiteResults];
      renderSuiteResults(lastSuite);
    }

    setBusy(false, 'Suite complete! Showing Visual Artifact Gallery.');
    selectScene('gallery');
    return { checks, benchmarks: suiteResults };
  }

  // Build Scene selector buttons
  for (const scene of BENCH_SCENES) {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.dataset.scene = scene.id;
    btn.textContent = scene.shortName;
    btn.addEventListener('click', () => selectScene(scene.id));
    sceneButtonsEl.appendChild(btn);
  }

  btnChecks.addEventListener('click', () => {
    void executeVisualChecks(true);
  });

  btnSuite.addEventListener('click', () => {
    void executeFullSuite(3000);
  });

  btnPause.addEventListener('click', () => {
    if (!currentScene.animated || busy) return;
    paused = !paused;
    btnPause.textContent = paused ? 'Resume' : 'Pause';
    if (paused) {
      stopLoop();
    } else {
      startAnimationLoop();
    }
  });

  selectGrid.addEventListener('change', () => {
    applyGridMode(selectGrid.value);
    if (!currentScene.animated) {
      currentScene.setup(term);
    } else {
      resetTelemetry();
      currentScene.setup(term);
    }
  });

  selectCursor.addEventListener('change', () => {
    term.setCursorStyle(selectCursor.value as CursorStyle);
  });

  btnFontDec.addEventListener('click', () => {
    currentFontSize = Math.max(8, currentFontSize - 1);
    term.setFontSize(currentFontSize);
    applyGridMode(selectGrid.value);
    if (!currentScene.animated) currentScene.setup(term);
  });

  btnFontInc.addEventListener('click', () => {
    currentFontSize = Math.min(28, currentFontSize + 1);
    term.setFontSize(currentFontSize);
    applyGridMode(selectGrid.value);
    if (!currentScene.animated) currentScene.setup(term);
  });

  btnPng.addEventListener('click', () => {
    const canvas = term.element?.querySelector('canvas');
    if (!canvas) return;
    const a = document.createElement('a');
    a.download = `wezterm-web-${currentScene.id}-${term.cols}x${term.rows}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  });

  btnCopyJson.addEventListener('click', () => {
    const payload = {
      timestamp: new Date().toISOString(),
      userAgent: navigator.userAgent,
      dpr: window.devicePixelRatio || 1,
      grid: { cols: term.cols, rows: term.rows, cell: term.getCellMetrics() },
      visualChecks: lastChecks,
      benchmarks: lastSuite,
    };
    navigator.clipboard?.writeText(JSON.stringify(payload, null, 2)).then(() => {
      const orig = btnCopyJson.textContent;
      btnCopyJson.textContent = 'Copied!';
      setTimeout(() => {
        btnCopyJson.textContent = orig;
      }, 1200);
    });
  });

  // Expose automation hook for headless browsers / vision scripts
  window.__weztermBench = {
    selectScene,
    runVisualChecks: () => executeVisualChecks(false),
    runFullSuite: (ms = 3000) => executeFullSuite(ms),
    getCanvasDataUrl: () => term.element?.querySelector('canvas')?.toDataURL('image/png') ?? null,
    getState: () => ({
      sceneId: currentScene.id,
      cols: term.cols,
      rows: term.rows,
      lastChecks,
      lastSuite,
    }),
  };

  // Boot into requested scene (and optionally auto-run checks or full suite via URL params)
  selectScene(currentScene.id);

  if (params.get('autorun') === '1') {
    const dur = Math.max(500, parseInt(params.get('duration') || '3000', 10));
    await executeFullSuite(dur);
  } else if (params.get('checks') === '1') {
    await executeVisualChecks(true);
  }
}

main().catch((err) => {
  console.error(err);
});
