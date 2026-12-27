import react from '@vitejs/plugin-react';
import { cwd } from 'node:process';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const { TWIGGY_API_PROXY } = loadEnv(mode, cwd(), 'TWIGGY_');
  const target = TWIGGY_API_PROXY || 'http://localhost:3000';
  return { plugins: [react()], server: { proxy: { '/api': target, '/mcp': target } } };
});
