import { createReadStream, existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { loadLocalWezTermConfig } from './scripts/load-wezterm-config.mjs';

const ptyPort = process.env.WEZTERM_PTY_PORT || '7681';
const ptyHost = process.env.WEZTERM_PTY_HOST || '127.0.0.1';

const ALLOWED_FONT_EXTENSIONS = new Set(['.ttf', '.otf', '.woff', '.woff2', '.ttc']);

function fontMimeType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.woff2':
      return 'font/woff2';
    case '.woff':
      return 'font/woff';
    case '.otf':
      return 'font/otf';
    default:
      return 'font/ttf';
  }
}

function weztermLocalConfigPlugin(): Plugin {
  return {
    name: 'wezterm-local-config',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        );

        const url = req.url?.split('?')[0];
        if (!url) return next();

        if (url === '/wezterm-config.json') {
          // Reject cross-site fetches so third-party origins cannot probe local config or read wsToken
          const fetchSite = req.headers['sec-fetch-site'];
          if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
            res.statusCode = 403;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ found: false, error: 'Cross-origin access denied' }));
            return;
          }

          try {
            const cfg = loadLocalWezTermConfig();
            const fontFaces: Array<{
              family: string;
              url: string;
              weight: string;
              style: string;
            }> = [];

            if (cfg.localFont) {
              const fam = cfg.localFont.family;
              if (cfg.localFont.regular) {
                fontFaces.push({
                  family: fam,
                  url: '/wezterm-font/regular',
                  weight: '400',
                  style: 'normal',
                });
              }
              if (cfg.localFont.bold) {
                fontFaces.push({
                  family: fam,
                  url: '/wezterm-font/bold',
                  weight: '700',
                  style: 'normal',
                });
              }
              if (cfg.localFont.italic) {
                fontFaces.push({
                  family: fam,
                  url: '/wezterm-font/italic',
                  weight: '400',
                  style: 'italic',
                });
              }
              if (cfg.localFont.boldItalic) {
                fontFaces.push({
                  family: fam,
                  url: '/wezterm-font/bold-italic',
                  weight: '700',
                  style: 'italic',
                });
              }
            }

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.setHeader('Cache-Control', 'no-store');
            res.end(
              JSON.stringify({
                found: cfg.found,
                colorScheme: cfg.colorScheme,
                terminalOptions: cfg.terminalOptions,
                padding: cfg.padding,
                fontFaces,
                wsToken: process.env.WEZTERM_PTY_TOKEN || null,
              }),
            );
          } catch (err) {
            console.error('[wezterm-web] Failed to load local WezTerm config:', err);
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ found: false, error: 'Failed to load local config' }));
          }
          return;
        }

        if (url.startsWith('/wezterm-font/')) {
          const variant = url.slice('/wezterm-font/'.length);
          const cfg = loadLocalWezTermConfig();
          const fontMap = new Map<string, string | null | undefined>([
            ['regular', cfg.localFont?.regular],
            ['bold', cfg.localFont?.bold],
            ['italic', cfg.localFont?.italic],
            ['bold-italic', cfg.localFont?.boldItalic],
          ]);
          const filePath = fontMap.get(variant);
          if (
            !filePath ||
            !ALLOWED_FONT_EXTENSIONS.has(extname(filePath).toLowerCase()) ||
            !existsSync(filePath)
          ) {
            res.statusCode = 404;
            res.end('Font not found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', fontMimeType(filePath));
          res.setHeader('Cache-Control', 'public, max-age=3600');
          createReadStream(filePath).pipe(res);
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig({
  root: resolve(__dirname, 'demo'),
  publicDir: resolve(__dirname, 'demo/public'),
  plugins: [weztermLocalConfigPlugin()],
  resolve: {
    alias: {
      'wezterm-web': resolve(__dirname, 'src/index.ts'),
    },
  },
  build: {
    outDir: resolve(__dirname, 'dist-demo'),
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'demo/index.html'),
        bench: resolve(__dirname, 'demo/bench.html'),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/ws': {
        target: `ws://${ptyHost}:${ptyPort}`,
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
