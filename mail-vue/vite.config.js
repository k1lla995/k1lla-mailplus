import {defineConfig, loadEnv} from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import {ElementPlusResolver} from 'unplugin-vue-components/resolvers'
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(({mode}) => {
    const env = loadEnv(mode, process.cwd(), 'VITE')
    const devApi = /^https?:\/\//.test(env.VITE_BASE_URL) ? new URL(env.VITE_BASE_URL) : null
    const defaultOutDir = mode === 'release' ? '../mail-worker/dist' : 'dist'
    return {
        server: {
            host: true,
            port: 3001,
            hmr: true,
            fs: { allow: [__dirname, path.resolve(__dirname, '../shared')] },
            proxy: devApi ? {
                '/api': {
                    target: devApi.origin,
                    changeOrigin: true,
                    rewrite: url => url.replace(/^\/api/, devApi.pathname.replace(/\/$/, '')),
                    configure(proxy) {
                        proxy.on('proxyReq', (req, incoming) => {
                            if (incoming.headers.origin === 'http://' + incoming.headers.host) {
                                req.setHeader('Origin', devApi.origin)
                            }
                        })
                    }
                }
            } : undefined,
        },
        base: env.VITE_STATIC_URL || '/',
        plugins: [vue(),
            VitePWA({
                injectRegister: 'script-defer',
                manifest: false,
                workbox: {
                    disableDevLogs: true,
                    globPatterns: ['**/*.{js,css,html,png}'],
                    runtimeCaching: [],
                    navigateFallback: null,
                    cleanupOutdatedCaches: true,
                }
            }),
            AutoImport({
                resolvers: [ElementPlusResolver()],
            }),
            Components({
                resolvers: [ElementPlusResolver()],
            })
        ],
        resolve: {
            alias: {
                '@': path.resolve(__dirname, 'src')
            }
        },
        build: {
            target: 'es2022',
            outDir: env.VITE_OUT_DIR || defaultOutDir,
            emptyOutDir: true,
            assetsInclude: ['**/*.json']
        }
    }
})
