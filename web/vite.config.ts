import solid from '@solidjs/vite-plugin';
import { defineConfig } from 'vite';
import pwa from './vite-plugin-pwa.ts';

// The dev port is only a default: scripts and agents always pass an explicit free port.
export default defineConfig({
  plugins: [solid(), pwa()],
  server: { port: 5180, strictPort: true },
});
