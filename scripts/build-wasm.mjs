import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vendorWezterm = resolve(root, 'vendor/wezterm');
const patchFile = resolve(root, 'patches/wezterm-wasm32.patch');
const manifest = resolve(root, 'crates/wezterm-wasm/Cargo.toml');
const wasmOut = resolve(
  root,
  'crates/wezterm-wasm/target/wasm32-unknown-unknown/release/wezterm_wasm.wasm',
);
const distDir = resolve(root, 'dist');
const distWasm = resolve(distDir, 'wezterm-vt.wasm');
const publicDir = resolve(root, 'demo/public');
const demoWasm = resolve(publicDir, 'wezterm-vt.wasm');

// Ensure upstream WezTerm submodule is checked out and wasm32 patch is applied
if (!existsSync(resolve(vendorWezterm, 'term/Cargo.toml'))) {
  console.error(
    '[wezterm-web] Missing vendor/wezterm submodule. Run: git submodule update --init --depth 1',
  );
  process.exit(1);
}

if (existsSync(patchFile)) {
  const alreadyApplied = spawnSync(
    'git',
    ['-C', vendorWezterm, 'apply', '--reverse', '--check', patchFile],
    { stdio: 'ignore' },
  );
  if (alreadyApplied.status !== 0) {
    console.log('[wezterm-web] Applying patches/wezterm-wasm32.patch to vendor/wezterm...');
    execFileSync('git', ['-C', vendorWezterm, 'apply', patchFile], { stdio: 'inherit' });
  }
}

console.log('[wezterm-web] Building wezterm-wasm for wasm32-unknown-unknown...');
execFileSync(
  'cargo',
  [
    'build',
    '--manifest-path',
    manifest,
    '--target',
    'wasm32-unknown-unknown',
    '--release',
  ],
  { cwd: root, stdio: 'inherit' },
);

mkdirSync(distDir, { recursive: true });
mkdirSync(publicDir, { recursive: true });
copyFileSync(wasmOut, distWasm);
copyFileSync(wasmOut, demoWasm);

const sizeKb = (statSync(distWasm).size / 1024).toFixed(1);
console.log(`[wezterm-web] Built dist/wezterm-vt.wasm (${sizeKb} KB)`);
