import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The Auth proxy is only enabled for the isolated browser test build/server.
// It is never enabled by the normal production preview command.
const authProxy = process.env.WEB_TEST_AUTH_PROXY === 'true' ? Object.fromEntries(
  ['/identitytoolkit.googleapis.com', '/securetoken.googleapis.com', '/www.googleapis.com', '/emulator'].map((path) => [path, { target: 'http://127.0.0.1:9099', changeOrigin: true }]),
) : {};
const proxy = {
  '/api': { target: process.env.WEB_API_PROXY_TARGET || 'http://127.0.0.1:4000', changeOrigin: true },
  '/rpc': { target: process.env.WEB_RPC_PROXY_TARGET || 'http://127.0.0.1:8545', changeOrigin: true, rewrite: (path: string) => path.replace(/^\/rpc/, '') || '/' },
  ...authProxy,
};
export default defineConfig({
  plugins: [react()],
  // npm workspaces run Vite from apps/web; load the documented root .env instead.
  envDir: fileURLToPath(new URL('../../', import.meta.url)),
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true, proxy },
  preview: { host: '0.0.0.0', port: 5173, allowedHosts: true, proxy },
});
