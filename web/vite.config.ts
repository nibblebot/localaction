import solid from '@solidjs/vite-plugin';
import { defineConfig, searchForWorkspaceRoot } from 'vite';
import pwa from './vite-plugin-pwa.ts';

// Dev loop: `LOCALACTION_SERVER=http://127.0.0.1:<port>` proxies the API (including the SSE feed)
// to a running `localaction serve`. The port below is only a default: scripts and agents always
// pass an explicit free port with --strictPort.
const server = process.env.LOCALACTION_SERVER;

export default defineConfig({
  plugins: [solid(), pwa()],
  server: {
    port: 5180,
    strictPort: true,
    // src/contract.ts imports ../internal/contract/contract.json.
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), '../internal/contract'] },
    proxy: server ? { '/api': { target: server, changeOrigin: true } } : undefined,
  },
});
