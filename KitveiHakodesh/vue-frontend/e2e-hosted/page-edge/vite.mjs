import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
export const app = path.resolve(here, '../../..').replaceAll('\\', '/'), modules = `${app}/vue-frontend/node_modules`
export const load = (file) => import(pathToFileURL(path.join(modules, file)).href)
export async function serve() {
  const { createServer } = await load('vite/dist/node/index.js')
  const vue = (await load('@vitejs/plugin-vue/dist/index.mjs')).default
  const stubs = ['@/i18n', '@/composables/useToast', '@/composables/detachedWindow/hostWindow', '@/utils/errorLog', '@/stores/settingsStore', '@/composables/usePaneNavigation']
  const alias = { '@': `${app}/vue-frontend/src`, '@fast-doc-view-paged': `${app}/FastDocView/paged-view/src/index.ts`, 'vue-windowed-scroller': `${app}/vue-windowed-scroller/src/index.ts`,
    'vue': `${modules}/vue/dist/vue.runtime.esm-browser.js`, '@vueuse/core': `${modules}/@vueuse/core/index.mjs`, '@vueuse/shared': `${modules}/@vueuse/shared/index.mjs` }
  const server = await createServer({ plugins: [vue()], configFile: false, root: here, cacheDir: path.join(modules, '.vite-page-edge'), logLevel: 'error', server: { port: 0, fs: { strict: false } }, optimizeDeps: { noDiscovery: true },
    resolve: { alias: [...stubs.map((find) => ({ find, replacement: path.join(here, 'stub.js') })), ...Object.entries(alias).map(([find, replacement]) => ({ find, replacement }))] } })
  await server.listen()
  return { server, url: `http://localhost:${server.httpServer.address().port}` }
}
