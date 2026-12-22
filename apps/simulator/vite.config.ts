import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The simulator API (`npm run sim` in apps/backend) listens on 127.0.0.1:3100.
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5174,
    proxy: { '/sim': 'http://127.0.0.1:3100' },
  },
});
