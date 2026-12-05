/**
 * Loads a local WezTerm configuration directory (`~/.config/wezterm/` by default,
 * or `WEZTERM_CONFIG_DIR` / `WEZTERM_CONFIG_FILE`) and resolves its look-and-feel
 * settings (color scheme, colors, font + fontconfig paths, font_size, line_height,
 * cursor style/blink, window_padding, scrollback_lines, default_prog) into a
 * JSON-serializable object consumable by `wezterm-web` and `wezterm-pty-server`.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const builtinSchemesPath = resolve(rootDir, 'vendor/wezterm/docs/colorschemes/data.json');

let cachedBuiltinSchemes = null;

function loadBuiltinSchemes() {
  if (cachedBuiltinSchemes) return cachedBuiltinSchemes;
  const map = new Map();
  if (existsSync(builtinSchemesPath)) {
    const raw = JSON.parse(readFileSync(builtinSchemesPath, 'utf8'));
    for (const entry of raw) {
      const name = entry?.metadata?.name;
      if (name && entry.colors) {
        map.set(name.toLowerCase(), entry.colors);
      }
      if (Array.isArray(entry?.metadata?.aliases)) {
        for (const alias of entry.metadata.aliases) {
          if (typeof alias === 'string' && entry.colors) {
            map.set(alias.toLowerCase(), entry.colors);
          }
        }
      }
    }
  }
  cachedBuiltinSchemes = map;
  return map;
}

/**
 * Minimal TOML color scheme parser for custom `~/.config/wezterm/colors/<name>.toml` files.
 */
function loadCustomTomlScheme(configDir, schemeName) {
  if (typeof schemeName !== 'string' || schemeName.length === 0 || schemeName.length > 128) {
    return null;
  }
  const colorsDir = resolve(configDir, 'colors');
  if (!existsSync(colorsDir)) return null;
  const candidates = [
    resolve(colorsDir, `${schemeName}.toml`),
    resolve(colorsDir, `${schemeName.toLowerCase().replace(/\s+/g, '-')}.toml`),
    resolve(colorsDir, `${schemeName.toLowerCase().replace(/\s+/g, '_')}.toml`),
  ].filter((p) => p.startsWith(colorsDir + sep));
  const file = candidates.find((p) => existsSync(p));
  if (!file) return null;

  const text = readFileSync(file, 'utf8');
  const out = {};
  const strKey = (key) => {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'm').exec(text);
    return m ? m[1] : undefined;
  };
  const arrKey = (key) => {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`, 'm').exec(text);
    if (!m) return undefined;
    const vals = [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
    return vals.length > 0 ? vals : undefined;
  };

  for (const k of [
    'foreground',
    'background',
    'cursor_bg',
    'cursor_fg',
    'cursor_border',
    'selection_bg',
    'selection_fg',
  ]) {
    const v = strKey(k);
    if (v) out[k] = v;
  }
  const ansi = arrKey('ansi');
  if (ansi) out.ansi = ansi;
  const brights = arrKey('brights');
  if (brights) out.brights = brights;
  return out;
}

const LUA_HARNESS = `
local config_dir = arg[1]
local config_file = arg[2]

package.path = config_dir .. "/?.lua;" .. config_dir .. "/?/init.lua;" .. package.path

local function make_proxy(name)
  local p = {}
  return setmetatable(p, {
    __index = function(_, k)
      return make_proxy(name .. "." .. tostring(k))
    end,
    __call = function(_, ...)
      return { __proxy = name, args = { ... } }
    end,
    __tostring = function()
      return ""
    end,
  })
end

local wezterm = {}
wezterm.config_dir = config_dir
wezterm.home_dir = os.getenv("HOME") or ""
wezterm.target_triple = "x86_64-unknown-linux-gnu"
wezterm.hostname = function() return os.getenv("HOSTNAME") or "localhost" end
wezterm.config_builder = function() return {} end
wezterm.on = function() end
wezterm.reload_configuration = function() end
wezterm.log_info = function() end
wezterm.log_warn = function() end
wezterm.log_error = function() end
wezterm.action = make_proxy("action")
wezterm.action_callback = function(fn) return { __callback = true } end
wezterm.nerdfonts = setmetatable({}, { __index = function() return "" end })
wezterm.gui = make_proxy("gui")
wezterm.mux = make_proxy("mux")
wezterm.time = make_proxy("time")
wezterm.color = make_proxy("color")

wezterm.font = function(spec, attrs)
  if type(spec) == "string" then
    return { family = spec, attrs = attrs }
  elseif type(spec) == "table" then
    return spec
  end
  return { family = tostring(spec) }
end

wezterm.font_with_fallback = function(list)
  local families = {}
  if type(list) == "table" then
    for _, item in ipairs(list) do
      if type(item) == "string" then
        table.insert(families, item)
      elseif type(item) == "table" and type(item.family) == "string" then
        table.insert(families, item.family)
      end
    end
  end
  return { fallbacks = families }
end

package.preload["wezterm"] = function() return wezterm end

local ok, cfg = pcall(dofile, config_file)
if not ok or type(cfg) ~= "table" then
  io.stderr:write("wezterm.lua evaluation error: " .. tostring(cfg) .. "\\n")
  os.exit(1)
end

-- Minimal JSON encoder for Lua tables
local function json_escape(s)
  return s:gsub('\\\\', '\\\\\\\\')
          :gsub('"', '\\\\"')
          :gsub('\\b', '\\\\b')
          :gsub('\\f', '\\\\f')
          :gsub('\\n', '\\\\n')
          :gsub('\\r', '\\\\r')
          :gsub('\\t', '\\\\t')
end

local function is_array(t)
  local n = 0
  for k, _ in pairs(t) do
    if type(k) ~= "number" or k <= 0 or math.floor(k) ~= k then
      return false
    end
    if k > n then n = k end
  end
  return n > 0
end

local function to_json(v, depth)
  depth = depth or 0
  if depth > 8 then return "null" end
  local tv = type(v)
  if tv == "nil" then return "null"
  elseif tv == "boolean" then return v and "true" or "false"
  elseif tv == "number" then
    if v ~= v or v == math.huge or v == -math.huge then return "null" end
    return tostring(v)
  elseif tv == "string" then
    return '"' .. json_escape(v) .. '"'
  elseif tv == "table" then
    if is_array(v) then
      local parts = {}
      for i = 1, #v do
        parts[i] = to_json(v[i], depth + 1)
      end
      return "[" .. table.concat(parts, ",") .. "]"
    else
      local parts = {}
      for k, val in pairs(v) do
        if type(k) == "string" and type(val) ~= "function" and type(val) ~= "userdata" then
          table.insert(parts, '"' .. json_escape(k) .. '":' .. to_json(val, depth + 1))
        end
      end
      return "{" .. table.concat(parts, ",") .. "}"
    end
  end
  return "null"
end

local fields = {
  "color_scheme",
  "colors",
  "color_schemes",
  "font",
  "font_size",
  "line_height",
  "cell_width",
  "default_cursor_style",
  "cursor_blink_rate",
  "scrollback_lines",
  "window_padding",
  "window_background_opacity",
  "default_prog",
  "set_environment_variables",
  "audible_bell",
}

local result = {}
for _, k in ipairs(fields) do
  if cfg[k] ~= nil then
    result[k] = cfg[k]
  end
end

io.write(to_json(result))
`;

function evalLuaConfig(configDir, configFile) {
  for (const bin of ['luajit', 'lua']) {
    try {
      const out = execFileSync(bin, ['-e', LUA_HARNESS, configDir, configFile], {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (out.trim()) {
        return JSON.parse(out);
      }
    } catch {
      // Try next binary / fallback
    }
  }
  return parseLuaFallback(configFile);
}

function parseLuaFallback(configFile) {
  const src = readFileSync(configFile, 'utf8');
  const out = {};

  const strField = (name) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`).exec(src);
    return m ? m[1] : undefined;
  };
  const numField = (name) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*([0-9]+(?:\\.[0-9]+)?)`).exec(src);
    return m ? Number(m[1]) : undefined;
  };

  out.color_scheme = strField('color_scheme');
  out.font_size = numField('font_size');
  out.line_height = numField('line_height');
  out.scrollback_lines = numField('scrollback_lines');
  out.default_cursor_style = strField('default_cursor_style');
  out.window_background_opacity = numField('window_background_opacity');

  const fontMatch = /\bfont\s*=\s*wezterm\.font\(\s*["']([^"']+)["']/.exec(src);
  if (fontMatch) {
    out.font = { family: fontMatch[1] };
  }
  const progMatch = /\bdefault_prog\s*=\s*\{([^}]+)\}/.exec(src);
  if (progMatch) {
    const items = [...progMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
    if (items.length > 0) out.default_prog = items;
  }

  return out;
}

function resolveFontFamilies(fontSpec) {
  if (!fontSpec) return [];
  if (typeof fontSpec === 'string') return [fontSpec];
  if (Array.isArray(fontSpec.fallbacks)) return fontSpec.fallbacks;
  if (typeof fontSpec.family === 'string') return [fontSpec.family];
  return [];
}

function escapeFontconfigValue(value) {
  return value.replace(/[\\:=,-]/g, (ch) => `\\${ch}`);
}

function escapeCssFontFamily(family) {
  return family.replace(/[\r\n\0]/g, '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function matchLocalFontFile(family, extraPattern = '') {
  if (typeof family !== 'string' || family.trim().length === 0 || family.length > 128) {
    return null;
  }
  if (/[\x00-\x1f\x7f]/.test(family)) {
    return null;
  }
  try {
    const safeFamily = escapeFontconfigValue(family.trim());
    const query = extraPattern ? `${safeFamily}:${extraPattern}` : safeFamily;
    const out = execFileSync('fc-match', ['-f', '%{family}|%{file}\n', '--', query], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const [matchedFamily, file] = out.split('|');
    if (
      file &&
      existsSync(file) &&
      matchedFamily &&
      matchedFamily.toLowerCase().includes(family.toLowerCase().split(' ')[0])
    ) {
      return file;
    }
  } catch {
    // fontconfig unavailable
  }
  return null;
}

function resolveLocalFontVariants(family) {
  const regular = matchLocalFontFile(family, 'weight=regular:slant=roman');
  if (!regular) return null;
  const bold = matchLocalFontFile(family, 'weight=bold:slant=roman');
  const italic = matchLocalFontFile(family, 'weight=regular:slant=italic');
  const boldItalic = matchLocalFontFile(family, 'weight=bold:slant=italic');
  return {
    family,
    regular,
    bold: bold && bold !== regular ? bold : null,
    italic: italic && italic !== regular ? italic : null,
    boldItalic: boldItalic && boldItalic !== regular && boldItalic !== bold ? boldItalic : null,
  };
}

function weztermColorsToTheme(colors) {
  if (!colors || typeof colors !== 'object') return undefined;
  const theme = {};
  if (colors.foreground) theme.foreground = colors.foreground;
  if (colors.background) theme.background = colors.background;
  if (colors.cursor_bg) theme.cursor = colors.cursor_bg;
  if (colors.cursor_fg) theme.cursorAccent = colors.cursor_fg;
  if (colors.selection_bg) theme.selectionBackground = colors.selection_bg;
  if (colors.selection_fg) theme.selectionForeground = colors.selection_fg;

  const ansiNames = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
  const brightNames = [
    'brightBlack',
    'brightRed',
    'brightGreen',
    'brightYellow',
    'brightBlue',
    'brightMagenta',
    'brightCyan',
    'brightWhite',
  ];

  if (Array.isArray(colors.ansi)) {
    for (let i = 0; i < Math.min(8, colors.ansi.length); i++) {
      if (colors.ansi[i]) theme[ansiNames[i]] = colors.ansi[i];
    }
  }
  if (Array.isArray(colors.brights)) {
    for (let i = 0; i < Math.min(8, colors.brights.length); i++) {
      if (colors.brights[i]) theme[brightNames[i]] = colors.brights[i];
    }
  }
  return theme;
}

function mapCursorStyle(wezStyle, blinkRate) {
  switch (wezStyle) {
    case 'BlinkingBlock':
      return { cursorStyle: 'block', cursorBlink: true };
    case 'SteadyBlock':
      return { cursorStyle: 'block', cursorBlink: false };
    case 'BlinkingUnderline':
      return { cursorStyle: 'underline', cursorBlink: true };
    case 'SteadyUnderline':
      return { cursorStyle: 'underline', cursorBlink: false };
    case 'BlinkingBar':
      return { cursorStyle: 'bar', cursorBlink: true };
    case 'SteadyBar':
      return { cursorStyle: 'bar', cursorBlink: false };
    default:
      return {
        cursorStyle: 'block',
        cursorBlink: typeof blinkRate === 'number' ? blinkRate > 0 : false,
      };
  }
}

function normalizePadding(pad) {
  if (!pad || typeof pad !== 'object') {
    return { top: 8, right: 8, bottom: 8, left: 8 };
  }
  const parsePx = (v, fallback) => {
    if (typeof v === 'number') return v;
    if (typeof v === 'string') {
      const n = parseFloat(v);
      return Number.isFinite(n) ? n : fallback;
    }
    return fallback;
  };
  return {
    top: parsePx(pad.top, 8),
    right: parsePx(pad.right, 8),
    bottom: parsePx(pad.bottom, 8),
    left: parsePx(pad.left, 8),
  };
}

let cachedConfig = null;
let cachedConfigKey = null;

/**
 * Loads and resolves `~/.config/wezterm/` into a ready-to-use config object.
 * Results are cached by config file path and mtime to avoid re-executing Lua on every request.
 */
export function loadLocalWezTermConfig({ forceReload = false } = {}) {
  const xdgConfig = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  const configDir = process.env.WEZTERM_CONFIG_DIR || join(xdgConfig, 'wezterm');
  const configFile =
    process.env.WEZTERM_CONFIG_FILE ||
    (existsSync(join(configDir, 'wezterm.lua'))
      ? join(configDir, 'wezterm.lua')
      : join(homedir(), '.wezterm.lua'));

  if (!existsSync(configFile)) {
    cachedConfig = null;
    cachedConfigKey = null;
    return {
      found: false,
      configFile,
      configDir,
      terminalOptions: {},
      padding: { top: 8, right: 8, bottom: 8, left: 8 },
      localFont: null,
      defaultProg: null,
      env: {},
    };
  }

  let cacheKey = configFile;
  try {
    cacheKey = `${configFile}:${statSync(configFile).mtimeMs}`;
  } catch {
    // ignore stat errors
  }
  if (!forceReload && cachedConfig && cachedConfigKey === cacheKey) {
    return cachedConfig;
  }

  const raw = evalLuaConfig(configDir, configFile);

  // Resolve color scheme (inline color_schemes -> ~/.config/wezterm/colors/*.toml -> WezTerm built-ins)
  let resolvedColors = {};
  if (typeof raw.color_scheme === 'string' && raw.color_scheme.length > 0) {
    const schemeName = raw.color_scheme;
    const inlineScheme = raw.color_schemes?.[schemeName];
    const customToml = !inlineScheme ? loadCustomTomlScheme(configDir, schemeName) : null;
    const builtin =
      !inlineScheme && !customToml ? loadBuiltinSchemes().get(schemeName.toLowerCase()) : null;
    resolvedColors = { ...(inlineScheme || customToml || builtin || {}) };
  }
  if (raw.colors && typeof raw.colors === 'object') {
    resolvedColors = { ...resolvedColors, ...raw.colors };
  }

  const theme = weztermColorsToTheme(resolvedColors);
  const families = resolveFontFamilies(raw.font);
  const primaryFamily = families[0] || null;
  const localFont = primaryFamily ? resolveLocalFontVariants(primaryFamily) : null;

  const fontFamily =
    families.length > 0
      ? [...families.map((f) => `'${escapeCssFontFamily(f)}'`), 'monospace'].join(', ')
      : undefined;

  // WezTerm's font_size is in typographic points (pt); CSS Canvas uses 96 DPI px (1pt = 96/72 px)
  const fontSizePt = typeof raw.font_size === 'number' ? raw.font_size : undefined;
  const fontSize = fontSizePt !== undefined ? Math.round(fontSizePt * (96 / 72) * 100) / 100 : undefined;

  const { cursorStyle, cursorBlink } = mapCursorStyle(
    raw.default_cursor_style,
    raw.cursor_blink_rate,
  );

  const terminalOptions = {
    ...(theme ? { theme } : {}),
    ...(fontFamily ? { fontFamily } : {}),
    ...(fontSize !== undefined ? { fontSize } : {}),
    ...(typeof raw.line_height === 'number' ? { lineHeight: raw.line_height } : {}),
    ...(typeof raw.scrollback_lines === 'number' ? { scrollback: raw.scrollback_lines } : {}),
    cursorStyle,
    cursorBlink,
  };

  const resolved = {
    found: true,
    configFile,
    configDir,
    colorScheme: raw.color_scheme || null,
    fontSizePt: fontSizePt ?? null,
    terminalOptions,
    padding: normalizePadding(raw.window_padding),
    backgroundOpacity:
      typeof raw.window_background_opacity === 'number' ? raw.window_background_opacity : 1,
    localFont,
    defaultProg: Array.isArray(raw.default_prog) ? raw.default_prog : null,
    env:
      raw.set_environment_variables && typeof raw.set_environment_variables === 'object'
        ? raw.set_environment_variables
        : {},
  };
  cachedConfig = resolved;
  cachedConfigKey = cacheKey;
  return resolved;
}

// Allow running directly from CLI to inspect resolved config
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(loadLocalWezTermConfig(), null, 2));
}
