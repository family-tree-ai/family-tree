import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const { version: appVersion } = JSON.parse(
  fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };

/**
 * Private family files (*.local.json: the GEDCOM import, research, places) exist only on
 * this computer. In a production build every one of them becomes an empty module, so they
 * can never be published — the live site reads its data from Supabase behind sign-in.
 */
function keepPrivateDataOut(): Plugin {
  const EMPTY = '\0private-data-removed';
  return {
    name: 'keep-private-data-out',
    apply: 'build',
    enforce: 'pre',
    resolveId(source) {
      return /\.local\.json$/.test(source) ? EMPTY : null;
    },
    load(id) {
      return id === EMPTY ? 'export default null;' : null;
    },
  };
}

export default defineConfig({
  plugins: [keepPrivateDataOut(), react()],
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('react-dom') || id.includes('/react/')) return 'vendor-react';
          if (id.includes('@supabase/')) return 'vendor-supabase';
          if (id.includes('d3-')) return 'vendor-d3';
          if (id.includes('leaflet')) return 'vendor-leaflet';
          if (id.includes('qrcode')) return 'vendor-qr';
        },
      },
    },
  },
  // the upload copy and notes are rewritten by scripts; watching them can crash the dev server on Windows
  server: { watch: { ignored: ['**/upload.local/**', '**/sources.local/**', '**/notes.local/**', '**/design-backup.local/**', '**/dist/**', '**/.wrangler/**'] } },
});
