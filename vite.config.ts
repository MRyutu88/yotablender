import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';
// @ts-expect-error plain .mjs helper shared with `npm run addon`
import { addonVersion, buildAddonZip } from './scripts/addon-zip.mjs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
const version = `${pkg.version} (${new Date().toISOString().slice(0, 10)})`;

// On GitHub Pages the app is served from /<repo>/; the deploy workflow sets BASE_PATH.
const base = process.env.BASE_PATH ?? '/';

export default defineConfig({
  base,
  define: { __APP_VERSION__: JSON.stringify(version) },
  server: { host: true, port: 5173 },
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 900 },
  plugins: [
    {
      // The Blender add-on, downloadable next to the app (not precached: it's for the PC).
      name: 'yotablender-addon-zip',
      apply: 'build',
      generateBundle() {
        const source = buildAddonZip() as Uint8Array;
        this.emitFile({ type: 'asset', fileName: 'yotablender_import.zip', source });
        this.emitFile({ type: 'asset', fileName: `yotablender_import-${addonVersion()}.zip`, source });
      },
    },
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'],
      manifest: {
        name: 'YotaBlender',
        short_name: 'YotaBlender',
        description: 'Touch-first low-poly character modeler with a Blender round-trip.',
        theme_color: '#1a1033',
        background_color: '#1a1033',
        display: 'fullscreen',
        display_override: ['fullscreen', 'standalone'],
        orientation: 'any',
        start_url: base,
        scope: base,
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,webmanifest,woff2}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
