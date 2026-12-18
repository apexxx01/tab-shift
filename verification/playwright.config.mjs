import { defineConfig } from '@playwright/test';

const port = Number(process.env.TAB_SHIFT_PORT ?? 4173);
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests',
  retries: 0,
  workers: 1,
  outputDir: process.env.TAB_SHIFT_ARTIFACTS ?? 'test-results',
  reporter: [['list'], ['json', { outputFile: process.env.TAB_SHIFT_REPORT ?? 'report.json' }]],
  use: {
    baseURL: url,
    trace: 'on',
    launchOptions: process.env.TAB_SHIFT_CHROME
      ? { executablePath: process.env.TAB_SHIFT_CHROME }
      : {},
  },
  webServer: {
    command: `npm exec -- vite --host 127.0.0.1 --port ${port} --strictPort`,
    url,
    reuseExistingServer: false,
  },
});
