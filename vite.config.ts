import { defineConfig, type Plugin } from 'vite';

/** The built app may only talk to itself; the browser blocks any attempt to send data elsewhere. */
const csp: Plugin = {
  name: 'csp', apply: 'build',
  transformIndexHtml: html => html.replace('<meta charset="utf-8">', `<meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; form-action 'none'; base-uri 'none'">`),
};
export default defineConfig({
  base: './',
  plugins: [csp],
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
