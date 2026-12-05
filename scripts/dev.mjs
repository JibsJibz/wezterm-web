import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLocalWezTermConfig } from './load-wezterm-config.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const localCfg = loadLocalWezTermConfig();
const sessionToken = process.env.WEZTERM_PTY_TOKEN || randomBytes(32).toString('hex');

if (localCfg.found) {
  const details = [
    localCfg.colorScheme ? `scheme="${localCfg.colorScheme}"` : null,
    localCfg.localFont?.family ? `font="${localCfg.localFont.family}"` : null,
    localCfg.fontSizePt ? `size=${localCfg.fontSizePt}pt` : null,
    localCfg.defaultProg?.[0] ? `shell=${localCfg.defaultProg[0]}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  console.log(`[wezterm-web] Loaded ${localCfg.configFile} (${details || 'defaults'})`);
} else {
  console.log(`[wezterm-web] No local config found at ${localCfg.configFile}; using defaults`);
}

const ptyArgs = [
  'run',
  '--manifest-path',
  resolve(root, 'crates/wezterm-pty-server/Cargo.toml'),
  '--release',
  '--',
];

if (!process.env.WEZTERM_PTY_SHELL && localCfg.defaultProg && localCfg.defaultProg.length > 0) {
  ptyArgs.push('--shell', localCfg.defaultProg[0]);
}

// Pass user shell env variables via WEZTERM_PTY_SHELL_ENV_JSON instead of merging
// them into cargo's own process environment (prevents PATH/LD_PRELOAD/RUSTFLAGS injection).
const ptyEnv = {
  ...process.env,
  WEZTERM_PTY_TOKEN: sessionToken,
  ...(localCfg.env && Object.keys(localCfg.env).length > 0
    ? { WEZTERM_PTY_SHELL_ENV_JSON: JSON.stringify(localCfg.env) }
    : {}),
};

const viteEnv = {
  ...process.env,
  WEZTERM_PTY_TOKEN: sessionToken,
};

const pty = spawn('cargo', ptyArgs, { cwd: root, env: ptyEnv, stdio: 'inherit' });

const vite = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vite', '--config', 'vite.demo.config.ts'],
  { cwd: root, env: viteEnv, stdio: 'inherit' },
);

const shutdown = (code = 0) => {
  pty.kill('SIGTERM');
  vite.kill('SIGTERM');
  process.exit(code);
};

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

pty.on('exit', (code) => {
  if (code && code !== 0) shutdown(code);
});
vite.on('exit', (code) => shutdown(code ?? 0));
