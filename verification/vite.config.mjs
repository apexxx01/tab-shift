import { join } from 'node:path';
import { defineConfig } from 'vite';

const target = process.env.TAB_SHIFT_FIXTURE;
if (!target) throw new Error('Set TAB_SHIFT_FIXTURE to the absolute fixture checkout path.');

export default defineConfig({
  resolve: {
    alias: { '@fixture/radio': join(target, 'components/RadioGroup/RadioGroup.tsx') },
    dedupe: ['react', 'react-dom'],
  },
  server: {
    fs: { allow: [new URL('.', import.meta.url).pathname, target] },
  },
});
