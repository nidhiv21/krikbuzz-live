import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const target = process.env.API_URL || 'http://localhost:3000';
export default defineConfig({
  plugins: [react()],
  build: { assetsInlineLimit: 0 }, // the CSP does not allow data: fonts
  server: { proxy: { '/api': target, '/ws': { target, ws: true } }, fs: { allow: ['..'] } },
});
