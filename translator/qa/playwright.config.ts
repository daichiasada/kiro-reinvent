import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';

const media = path.join(import.meta.dirname, 'media');
// Chrome feeds these files to getUserMedia instead of a real mic/camera.
const fakeMedia = (wav: string) => [
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-audio-capture=${path.join(media, wav)}`,
  `--use-file-for-fake-video-capture=${path.join(media, 'menu.y4m')}`,
  '--autoplay-policy=no-user-gesture-required',
];

export default defineConfig({
  testDir: './tests',
  timeout: 120_000,
  expect: { timeout: 25_000 },
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Pixel 7'],
    baseURL: process.env.APP_URL ?? 'https://d2bf5zclm989ck.cloudfront.net',
    locale: 'ja-JP',
    permissions: ['microphone', 'camera', 'clipboard-read', 'clipboard-write'],
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'ja-voice',
      testMatch: /ja\..*\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: '.auth/state.json', launchOptions: { args: fakeMedia('ja.wav') } },
    },
    {
      name: 'en-voice',
      testMatch: /en\..*\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: '.auth/state.json', launchOptions: { args: fakeMedia('en.wav') } },
    },
    {
      // Two signed-in colleagues with emulated GPS; WebGL via SwiftShader for MapLibre.
      name: 'team',
      testMatch: /team\..*\.spec\.ts/,
      use: { launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } },
    },
    {
      // re:Voice with Chrome's own fake capture device looping voice-memo.wav (one utterance, long tail).
      name: 'voice-chrome',
      testMatch: /voice\.chrome\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: '.auth/state.json', launchOptions: { args: fakeMedia('voice-memo.wav') } },
    },
    {
      // re:Voice multi-turn flows: tests/voiceKit.ts fakeVoice() gives each getUserMedia call its own clip
      // (camera stays Chrome's menu.y4m). SwiftShader for the main app's map in the colleague test.
      name: 'voice',
      testMatch: /voice\.(ops|translate|team|sim|oplog|announce)\.spec\.ts/,
      dependencies: ['setup'],
      use: {
        storageState: '.auth/state.json',
        launchOptions: { args: [...fakeMedia('ja.wav'), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
      },
    },
    {
      // Latency measurement of translate mode (before/after the simultaneous-interpretation pipeline).
      // Part of the full run; takes ~5 min with 3 runs (LATENCY_RUNS, LATENCY_OUT).
      name: 'latency',
      testMatch: /latency\.measure\.spec\.ts/,
      dependencies: ['setup'],
      use: {
        storageState: '.auth/state.json',
        launchOptions: { args: [...fakeMedia('ja.wav'), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
      },
    },
    {
      // Runs last: signing out invalidates the shared session.
      name: 'signout',
      testMatch: /zz\..*\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: '.auth/state.json' },
    },
  ],
});
