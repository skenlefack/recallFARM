/// <reference types="vitest" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';
import { cleanLegalText } from './src/lib/legalClean';

/**
 * Textes juridiques provisoires (docs/legal/*.md?raw) : nettoyes AU BUILD (en-tete interne, balises [A VALIDER], renvois de titres),
 * pour que le JavaScript public n'en contienne jamais le brut. Une balise non fermee ou un motif interne restant fait echouer le build.
 */
function legalClean(): Plugin {
  const re = /[/\x5c]docs[/\x5c]legal[/\x5c](?:cgu|confidentialite)\.(fr|en)\.md\?raw$/;
  return {
    name: 'rf-legal-clean',
    enforce: 'pre',
    load(id) {
      const m = re.exec(id);
      if (!m) return null;
      const file = id.replace(/\?raw$/, '');
      return `export default ${JSON.stringify(cleanLegalText(readFileSync(file, 'utf8'), m[1] as 'fr' | 'en'))};`;
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.VITE_API_PROXY ?? 'http://localhost:3000';
  return {
    plugins: [
      legalClean(),
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false,
        includeAssets: ['favicon.svg', 'robots.txt'],
        manifest: {
          name: 'RecallFarm — administration',
          short_name: 'RecallFarm',
          description: "Console d'administration RecallFarm : rappels, alertes, exploitations et paramétrage.",
          lang: 'fr',
          start_url: '/admin',
          scope: '/',
          display: 'standalone',
          background_color: '#062B4F',
          theme_color: '#04477F',
          icons: [
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
          ],
        },
        workbox: {
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/v1\//],
          globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
          runtimeCaching: [],
        },
      }),
    ],
    server: {
      port: 5173,
      proxy: { '/v1': { target: apiTarget, changeOrigin: true } },
    },
    preview: { port: 4173 },
    build: { sourcemap: false, target: 'es2020' },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      css: false,
      include: ['src/**/*.test.{ts,tsx}'],
      // Parcours d'interface de plusieurs secondes (jsdom + MSW + userEvent) : sous forte charge de la machine ils depassaient
      // le plafond par defaut de 5 s (mesure : 4 a 6 rouges, tous "Test timed out in 5000ms", sous 12 boucles CPU). C'est un
      // plafond, pas une attente : aucun test n'attend plus longtemps qu'avant, aucune assertion n'est changee.
      testTimeout: 30_000,
      hookTimeout: 30_000,
      // `npm run test:coverage` : mesure sur tout src/ (pas seulement les fichiers importes par un test).
      // Seuils = valeurs mesurees le 2026-11-29 (lignes 91 %, branches 80 %), arrondies a l'inferieur : non-regression.
      coverage: {
        provider: 'v8',
        include: ['src/**/*.{ts,tsx}'],
        exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**', 'src/mocks/**', 'src/**/*.d.ts'],
        reporter: ['text-summary', 'json-summary', 'lcov'],
        reportsDirectory: 'coverage',
        thresholds: {
          lines: 91,
          statements: 91,
          functions: 73,
          branches: 80,
          // Moteur d'expressions (copie web du moteur partage) : ne doit pas regresser.
          'src/lib/expr.ts': { lines: 93, branches: 81 },
        },
      },
    },
  };
});
