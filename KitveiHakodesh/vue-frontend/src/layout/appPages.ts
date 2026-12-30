import { defineAsyncComponent, type Component } from 'vue'

/**
 * The page each route draws. One table for every surface that draws a route: the main area
 * (AppPageView) and the rail's side panel (AppNavSidePanel).
 */
export const APP_PAGES: Record<string, Component> = {
  '/': defineAsyncComponent(() => import('@/features/home/HomePage.vue')),
  '/books': defineAsyncComponent(() => import('@/features/book-catalog/BookCatalogPage.vue')),
  '/book-view': defineAsyncComponent(() => import('@/features/book-view/BookViewPage.vue')),
  // PDF viewer (features/pdf-reader).
  '/pdf-view': defineAsyncComponent(() => import('@/features/pdf-reader/PdfReaderPage.vue')),
  '/html-view': defineAsyncComponent(() => import('@/features/html-view/HtmlViewPage.vue')),
  '/fast-doc-view': defineAsyncComponent(() => import('@/features/fast-doc-view/FastDocViewRoutePage.vue')),
  '/settings': defineAsyncComponent(() => import('@/features/settings/SettingsPage.vue')),
  '/hebrewbooks': defineAsyncComponent(() => import('@/features/hebrewbooks/HebrewBooksPage.vue')),
  '/search': defineAsyncComponent(() => import('@/features/full-text-search/FullTextSearchPage.vue')),
  '/websites': defineAsyncComponent(() => import('@/features/websites/WebsitesPage.vue')),
  '/web-view': defineAsyncComponent(() => import('@/features/websites/WebViewPage.vue')),
  '/file-search': defineAsyncComponent(() => import('@/features/local-file-search/LocalFileSearchPage.vue')),
  '/user-space': defineAsyncComponent(() => import('@/features/user-space/UserSpacePage.vue')),
  '/file-explorer': defineAsyncComponent(() => import('@/features/file-explorer/FileExplorerPage.vue')),
  '/user-space-search': defineAsyncComponent(() => import('@/features/user-space/UserSpaceSearchPage.vue')),
  '/notebooks': defineAsyncComponent(() => import('@/features/notebooks/NotebooksPage.vue')),
  '/hebrewbooks-search': defineAsyncComponent(() => import('@/features/hebrewbooks/HebrewBooksSearchPage.vue')),
  '/widget': defineAsyncComponent(() => import('@/features/widgets/WidgetTabPage.vue')),
}
