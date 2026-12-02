import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages serves the app from /<repo-name>/. Set BASE_PATH when building for it,
// e.g. BASE_PATH=/VoxTonelabSE/ npm run build. Locally it stays at /.
const base = process.env.BASE_PATH ?? '/';

/** Folds the JS, CSS and icon into index.html so it opens straight from disk (file://). */
function singleFile(): Plugin {
  return {
    name: 'single-file',
    enforce: 'post',
    generateBundle(_, bundle) {
      const html = Object.values(bundle).find((f) => f.fileName === 'index.html');
      if (!html || html.type !== 'asset') return;
      let out = String(html.source);
      for (const [name, file] of Object.entries(bundle)) {
        const ref = new RegExp(`<(script|link)[^>]*(src|href)="[^"]*${name.replace(/[.]/g, '\\.')}"[^>]*>(</script>)?`);
        if (file.type === 'chunk' && ref.test(out)) {
          // With one chunk Vite leaves the dynamic-import preload list unfilled; nothing needs preloading.
          // A "</script" inside the code would end the tag early.
          const code = file.code.replaceAll('__VITE_PRELOAD__', 'void 0').replace(/<\/script/gi, '<\\/script');
          out = out.replace(ref, () => `<script type="module">${code}</script>`);
        } else if (file.type === 'asset' && name.endsWith('.css') && ref.test(out)) {
          out = out.replace(ref, () => `<style>${file.source}</style>`);
        } else continue;
        delete bundle[name];
      }
      const icon = `data:image/svg+xml;base64,${readFileSync('public/icon.svg').toString('base64')}`;
      html.source = out.replace(/href="[^"]*icon\.svg"/, `href="${icon}"`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const single = mode === 'single';
  return {
    base: single ? './' : base,
    plugins: [
      react(),
      single
        ? singleFile()
        : VitePWA({
            registerType: 'autoUpdate',
            includeAssets: ['icon.svg'],
            manifest: {
              name: 'Tonelab SE Tone Assistant',
              short_name: 'Tonelab',
              description: 'Song-to-tone assistant for the VOX Tonelab SE',
              theme_color: '#141518',
              background_color: '#141518',
              display: 'standalone',
              orientation: 'any',
              icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
            },
          }),
    ],
    build: single
      ? {
          outDir: 'dist-single',
          copyPublicDir: false,
          assetsInlineLimit: Number.MAX_SAFE_INTEGER,
          cssCodeSplit: false,
          rolldownOptions: { output: { codeSplitting: false } },
        }
      : {},
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});
