import solid from '@solidjs/vite-plugin';
import { defineConfig } from 'vite';

// The dev port is only a default: scripts and agents always pass an explicit free port.
export default defineConfig({
  plugins: [solid()],
  server: { port: 5180, strictPort: true },
});
