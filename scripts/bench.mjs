import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extraArgs = process.argv.slice(2);

console.log('[wezterm-web] Starting Vision & Performance Benchmark...');
console.log('[wezterm-web] Open http://localhost:5173/bench.html');
console.log('[wezterm-web] Tip: append ?checks=1 or ?autorun=1 to auto-run on load');

const vite = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vite', '--config', 'vite.demo.config.ts', ...extraArgs],
  { cwd: root, stdio: 'inherit' },
);

const shutdown = (code = 0) => {
  vite.kill('SIGTERM');
  process.exit(code);
};

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
vite.on('exit', (code) => process.exit(code ?? 0));
