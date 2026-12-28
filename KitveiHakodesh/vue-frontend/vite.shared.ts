// Build pieces of vite.config.ts (the app), kept in their own file to keep that config readable.
import fs from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import type { PluginOption } from 'vite'
import vue from '@vitejs/plugin-vue'
import VueI18nPlugin from '@intlify/unplugin-vue-i18n/vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

/** The zmanim library's data files (places, names, zones). */
export const ZMANIM_ASSETS_DIR = fileURLToPath(new URL('../kleikodesh-zmanim.js/assets/', import.meta.url))
// Every file in the library's assets/ folder ships, so new data files need no change here.
export const zmanimAssetFiles = (): string[] => fs.readdirSync(ZMANIM_ASSETS_DIR, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name)

/**
 * Vue, precompiled i18n, and the app's stylesheet inlined into index.html (a detached window copies the
 * page's <style> at once; a <link> would load again and show the window unstyled for a moment). The code
 * stays in its own files: startup runs only the entry chunk, and a page's code loads when it is opened.
 */
export function vueAppPlugins(): PluginOption[] {
  return [
    vue(),
    // Precompiles src/i18n/locales/**/*.json so the runtime-only vue-i18n build ships (no message compiler).
    VueI18nPlugin({ include: [fileURLToPath(new URL('./src/i18n/locales/**', import.meta.url))], runtimeOnly: true, compositionOnly: true, fullInstall: false }),
    // Only the entry's CSS goes into the page; a lazy part's CSS stays a file that loads with it (cssCodeSplit).
    viteSingleFile({ useRecommendedBuildConfig: false, inlinePattern: ['assets/index-*.css'] }),
    forgetInlinedCss(),
  ]
}

/**
 * viteSingleFile removes the CSS file it inlined, but the chunks still name it, and Vite then writes it into the
 * preload lists of the lazy parts (vite:build-import-analysis, which runs after every plugin here): the first lazy
 * part opened failed with "Unable to preload CSS". Must stand right after viteSingleFile.
 */
function forgetInlinedCss(): PluginOption {
  return {
    name: 'forget-inlined-css',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        const css = chunk.viteMetadata?.importedCss
        for (const file of css ?? []) if (!bundle[file]) css!.delete(file)
      }
    },
  }
}

/** Import aliases. */
export const appResolve = {
  alias: {
    '@': fileURLToPath(new URL('./src', import.meta.url)),
    // The zmanim library, compiled from its TypeScript source in the submodule.
    'kleikodesh-zmanim': fileURLToPath(new URL('../kleikodesh-zmanim.js/src/index.ts', import.meta.url)),
    // The windowed scroller (vue-windowed-scroller), compiled from its source in the submodule.
    'vue-windowed-scroller': fileURLToPath(new URL('../vue-windowed-scroller/src/index.ts', import.meta.url)),
    // FastDocView's paged view (pages measured in the browser), compiled from its source in the FastDocView submodule.
    '@fast-doc-view-paged': fileURLToPath(new URL('../FastDocView/paged-view/src/index.ts', import.meta.url)),
    // @hebcal/core (molad.js) imports temporal-polyfill/global as a side-effectful
    // install of Temporal onto globalThis. Redirect to our conditional stub which
    // only runs the polyfill when native Temporal is absent (Chromium < 138 /
    // WebView2 < 1.0.3912). On Chromium 138+ the native implementation is used
    // as-is, saving the 118KB polyfill from the bundle.
    'temporal-polyfill/global': fileURLToPath(new URL('./src/stubs/temporal-polyfill-stub.ts', import.meta.url)),
  },
  // The submodule's source imports these; it has no node_modules of its own, so they
  // resolve to the app's copies - one Vue, one VueUse.
  dedupe: ['vue', '@vueuse/core'],
}
