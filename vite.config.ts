import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';

const srcDir = fileURLToPath(new URL('./src', import.meta.url));

const createSequentialWorkerBuildPlugin = () => {
  let queue: Promise<void> = Promise.resolve();
  return () => {
    let release: (() => void) | undefined;
    return [
      {
        name: 'sequential-worker-build',
        async buildStart() {
          const previous = queue;
          let nextRelease: (() => void) | undefined;
          queue = new Promise<void>((resolve) => {
            nextRelease = resolve;
          });
          release = nextRelease;
          await previous;
        },
        buildEnd() {
          if (release) {
            release();
            release = undefined;
          }
        },
        closeBundle() {
          if (release) {
            release();
            release = undefined;
          }
        },
      },
    ];
  };
};

export default defineConfig(({ mode }) => {
  // Charge toutes les variables d'environnement du répertoire courant
  // @ts-ignore: process.cwd() is valid in Node context
  const env = loadEnv(mode, process.cwd(), '');

  // FILTRAGE DE SÉCURITÉ :
  // On ne transmet au client (process.env) QUE les variables préfixées par VITE_
  const clientEnv = Object.keys(env).reduce((acc, key) => {
    if (key.startsWith('VITE_')) {
      acc[key] = env[key];
    }
    return acc;
  }, {} as Record<string, string>);

  // 1. MAPPING SUPABASE (Compatibilité Vercel/Supabase env vars)
  if (!clientEnv['VITE_SUPABASE_URL'] && env.SUPABASE_URL) {
    clientEnv['VITE_SUPABASE_URL'] = env.SUPABASE_URL;
  }
  if (!clientEnv['VITE_SUPABASE_ANON_KEY'] && (env.SUPABASE_ANON_KEY || env.SUPABASE_KEY)) {
    clientEnv['VITE_SUPABASE_ANON_KEY'] = env.SUPABASE_ANON_KEY || env.SUPABASE_KEY;
  }

  // Ajout critique : NODE_ENV pour la compatibilité des libs React
  clientEnv['NODE_ENV'] = mode;

  return {
    resolve: {
      alias: {
        '@': srcDir,
      },
    },
    worker: {
      format: 'es',
      plugins: createSequentialWorkerBuildPlugin(),
    },
    plugins: [
      react(),
        VitePWA({
          registerType: 'autoUpdate',
          devOptions: {
            enabled: false
          },
          includeAssets: ['favicon.ico', 'apple-touch-icon-180x180.png', 'icon.svg', 'pwa-64x64.png', 'pwa-192x192.png', 'pwa-512x512.png', 'maskable-icon-512x512.png'],
          workbox: {
            maximumFileSizeToCacheInBytes: 5 * 1024 * 1024, // 5 MB
            globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2,ttf,json,wasm}'],
            globIgnores: ['assets/aistudio/**', '**/assets/aistudio/**'],
            navigateFallback: '/index.html',
            runtimeCaching: [
              {
                urlPattern: /\.wasm$/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'wasm-binary-cache',
                  expiration: {
                    maxEntries: 10,
                    maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                  },
                  cacheableResponse: {
                    statuses: [0, 200],
                  },
                },
              },
              {
                urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'google-fonts-cache',
                  expiration: {
                    maxEntries: 10,
                    maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                  },
                  cacheableResponse: {
                    statuses: [0, 200],
                  },
                },
              },
              {
                urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'gstatic-fonts-cache',
                  expiration: {
                    maxEntries: 10,
                    maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
                  },
                  cacheableResponse: {
                    statuses: [0, 200],
                  },
                },
              },
              {
                urlPattern: /\/rest\/v1\/.*/i,
                handler: 'StaleWhileRevalidate',
                method: 'GET',
                options: {
                  cacheName: 'supabase-rest-cache',
                  expiration: {
                    maxEntries: 100,
                    maxAgeSeconds: 60 * 60 * 24 * 7, // 7 days
                  },
                  cacheableResponse: {
                    statuses: [0, 200],
                  },
                },
              },
              {
                urlPattern: /\/functions\/v1\/.*/i,
                handler: 'StaleWhileRevalidate',
                method: 'GET',
                options: {
                  cacheName: 'supabase-functions-cache',
                  expiration: {
                    maxEntries: 50,
                    maxAgeSeconds: 60 * 60 * 24 * 7, // 7 days
                  },
                  cacheableResponse: {
                    statuses: [0, 200],
                  },
                },
              },
              {
                urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp|ico)(?:\?.*)?$/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'images-cache',
                  expiration: {
                    maxEntries: 60,
                    maxAgeSeconds: 60 * 60 * 24 * 30, // 30 days
                  },
                  cacheableResponse: {
                    statuses: [0, 200],
                  },
                },
              },
            ],
          },
          manifestFilename: 'manifest.json',
          manifest: {
            name: 'LotoPro',
            short_name: 'LotoPro',
            id: '/',
            start_url: '/',
            scope: '/',
            description: 'Système industriel de prédiction stochastique par ensemble de neurones pondérés.',
            theme_color: '#0f172a',
            background_color: '#0f172a',
            display: 'standalone',
            orientation: 'portrait',
            categories: ['finance', 'utilities', 'productivity'],
            icons: [
              {
                src: '/icon.svg',
                sizes: 'any',
                type: 'image/svg+xml',
                purpose: 'any'
              },
              {
                src: '/pwa-64x64.png',
                sizes: '64x64',
                type: 'image/png',
                purpose: 'any'
              },
              {
                src: '/pwa-192x192.png',
                sizes: '192x192',
                type: 'image/png',
                purpose: 'any'
              },
              {
                src: '/pwa-512x512.png',
                sizes: '512x512',
                type: 'image/png',
                purpose: 'any'
              },
              {
                src: '/maskable-icon-512x512.png',
                sizes: '512x512',
                type: 'image/png',
                purpose: 'maskable'
              }
            ]
          }
        })
    ],
    // Expose les variables filtrées au code client via `process.env`
    define: {
      'process.env': JSON.stringify(clientEnv)
    },
    build: {
      outDir: 'dist',
      target: 'esnext',
      sourcemap: false,
      minify: 'esbuild',
      chunkSizeWarningLimit: 2000,
      rollupOptions: {
        output: {
          // NB : jspdf/html2canvas (ex-`vendor-utils`) et recharts ne sont PAS listés ici.
          // Ils ne sont consommés que via des `await import()` / onglets lazy : laisser Rollup les
          // placer dans des chunks asynchrones évite de les précharger au boot (~300 KB gzip économisés).
          // `lucide-react` reste groupé car réellement utilisé dès le démarrage.
          manualChunks: {
            'vendor-react': ['react', 'react-dom', 'react-is', 'framer-motion'],
            'vendor-ui': ['lucide-react', 'clsx', 'tailwind-merge'],
            'vendor-core': ['@supabase/supabase-js', '@tanstack/react-query']
          }
        }
      }
    },
    server: {
      port: 3000,
      host: true
    },
    // Les tests E2E d'orchestration (pipeline complet + WASM HPC) dépassent les 5 s par défaut
    // dès que la suite tourne en parallèle : leur durée réelle (~2-3 s en isolation) n'est pas
    // un échec fonctionnel. On aligne le budget sur la charge, ce qui évite des faux négatifs
    // qui masqueraient de vraies régressions.
    test: {
      testTimeout: 30000,
      hookTimeout: 30000
    }
  };
});