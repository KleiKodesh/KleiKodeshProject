import { catalogBookTitle } from '@/stores/catalogBookTitle'
import { computed, ref, watch } from 'vue'
import { useTabStore } from '@/stores/tabStore'
import { onDetachedWindowOpened } from '@/composables/detachedWindow/hostWindow'
import { notifyTabsChanged, notifyTabIcons, hasDevTabs, hasNativeChromeTabs } from './bridge'
import { hostDrawnScale, rasterizeTabIcons, rasterizeWidgetTabIcons, widgetTabIconKey, type RasterizedIcon } from './rasterizeTabIcons'
import { WIDGET_ITEMS, HIDDEN_WIDGET_ITEMS, findWidgetItem } from '@/features/widgets/widgetItems'
import type { WidgetId } from '@/features/widgets/widgetWindowStore'
import { addinTabIconKey, rasterizeAddinTabIcons, rasterizeSiteTabIcons, siteTabIconKey } from './rasterizeSiteTabIcons'
import { loadWebsites, websiteForUrl, websitesRef } from '@/features/websites/websitesList'
import { iconKeyForEntry, isDocumentIconKey } from '@/utils/documentIcons'
import { onWebviewEvent } from './seforimDb'
import { openWidgetTab } from '@/features/widgets/openWidgetTab'
import { useWidgetWindowStore } from '@/features/widgets/widgetWindowStore'
import type { Tab } from '@/stores/tabStore'
import type { MirroredTab } from './bridge'

/**
 * Mirrors the Vue tab store to each window's hidden native tab list (FluentChromeTabsForm,
 * hosted by C#). The page draws the strip itself; the host's copy is what screen docking
 * reads to float and place a dragged tab (its title and icon on the drag picture).
 * Any change to tab membership or titles sends a full snapshot via 'tabsChanged'.
 *
 * Call once from main.ts after the stores are initialized. No-op in dev browser
 * and in the VSTO task pane (no native tab strip there).
 */

export function initTabMirror(): void {
  if (!hasNativeChromeTabs || hasDevTabs) return

  const tabStore = useTabStore()
  // ── Favicons ────────────────────────────────────────────────────────────────
  // Rasterized once per key - only the icons open tabs show - and referenced by key, so tab
  // snapshots stay small however often they fire. Re-sent when the device pixel ratio changes
  // (moving the window to a differently-scaled monitor), because the bitmaps are
  // rendered for the exact pixel size the strip draws them at — that is what keeps
  // them crisp instead of scaled-and-soft.
  // Websites add their own icons ("site:<id>"); the strip takes the whole set at once, so both
  // kinds are sent together, again whenever the websites list arrives.
  const siteIconKeys = ref(new Set<string>())
  let lastRatio = 0
  let lastSiteKeys = ''
  let lastAddinPaths = ''
  // Only the websites open in a tab get an icon: drawing one asks the service for the site's
  // favicon (maybe a download), so the whole saved list at startup held the first content back.
  const openSites = computed(() => {
    const open = new Map<string, (typeof websitesRef.value)[number]>()
    for (const t of tabStore.tabs) {
      if (t.route !== '/web-view' || !t.webUrl) continue
      const site = websiteForUrl(t.webUrl, websitesRef.value)
      if (site) open.set(siteTabIconKey(site), site)
    }
    return [...open.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, site]) => site)
  })
  // Otzaria addins add theirs ("addin:<entry path>") for every addin open in a tab.
  const openAddinPaths = computed(() =>
    [...new Set(tabStore.tabs
      .filter((t) => t.route === '/html-view' && t.isOtzariaAddin && t.localFilePath)
      .map((t) => t.localFilePath!))].sort(),
  )
  // The document and widget icon keys the open tabs show (sites and addins have their own keys, above).
  const neededIconKeys = computed(() => new Set(tabStore.tabs.map((t) => widgetIconKeyFor(t) ?? iconKeyForEntry(t))))
  // Icons drawn for the current scale, by key; cleared when the scale changes.
  const drawn = new Map<string, RasterizedIcon>()
  let siteIconsWork: Promise<{ key: string; png: string }[]> | null = null
  let lastNeededKeys = ''
  let sendSeq = 0
  function sendTabIcons() {
    const ratio = hostDrawnScale()
    const sites = openSites.value
    const siteKeys = sites.map(siteTabIconKey).join('|')
    const addinPaths = openAddinPaths.value
    const addinKey = addinPaths.join('|').toLowerCase()
    const needed = neededIconKeys.value
    const neededKey = [...needed].sort().join('|')
    if (ratio === lastRatio && siteKeys === lastSiteKeys && addinKey === lastAddinPaths && neededKey === lastNeededKeys) return
    // Drawn for another screen scale: none of the stored bitmaps is right any more.
    if (ratio !== lastRatio) { drawn.clear(); siteIconsWork = null }
    const sitesChanged = siteIconsWork === null || siteKeys !== lastSiteKeys || addinKey !== lastAddinPaths
    lastRatio = ratio
    lastSiteKeys = siteKeys
    lastAddinPaths = addinKey
    lastNeededKeys = neededKey
    const seq = ++sendSeq
    // Only the icons of open tabs, each drawn once per scale (all ~40 at every start held the first screen back).
    const missingDocuments = new Set([...needed].filter((k) => !drawn.has(k) && isDocumentIconKey(k)))
    const missingWidgets = [...WIDGET_ITEMS, ...HIDDEN_WIDGET_ITEMS]
      .filter((w) => !isDocumentIconKey(w.id) && needed.has(widgetTabIconKey(w.id)) && !drawn.has(widgetTabIconKey(w.id)))
    if (sitesChanged) siteIconsWork = Promise.all([rasterizeSiteTabIcons(sites), rasterizeAddinTabIcons(addinPaths)]).then(([s, a]) => [...s, ...a]).catch((e) => { console.error('[tabMirror] site icons failed', e); return [] })
    const siteWork = siteIconsWork!
    void Promise.all([
      missingDocuments.size ? rasterizeTabIcons(missingDocuments) : Promise.resolve([]),
      missingWidgets.length ? rasterizeWidgetTabIcons(missingWidgets) : Promise.resolve([]),
      siteWork,
    ]).then(([icons, widgetIcons, siteIcons]) => {
      if (ratio !== lastRatio) return   // a newer send for another scale took over
      for (const icon of [...icons, ...widgetIcons]) drawn.set(icon.key, icon)
      if (seq !== sendSeq) return   // a newer send will deliver the whole set
      siteIconKeys.value = new Set(siteIcons.map((icon) => icon.key))
      // The strip takes the whole set each time: every open tab's icon, not only the new ones.
      const all = [...[...drawn.values()].filter((icon) => needed.has(icon.key)), ...siteIcons]
      if (all.length) notifyTabIcons(all)
    })
  }
  sendTabIcons()
  void loadWebsites()
  watch(openSites, sendTabIcons)
  watch(openAddinPaths, sendTabIcons)
  watch(neededIconKeys, sendTabIcons)
  // devicePixelRatio changes fire as a resize, not as their own event.
  window.addEventListener('resize', sendTabIcons)
  // The desktop app's own window is hidden and may get no resize: the windows it draws tell too. One opening
  // also checks again, as the first send may have run before the host applied the saved app zoom.
  onDetachedWindowOpened((detached) => {
    sendTabIcons()
    detached.addEventListener('resize', sendTabIcons)
  })

  /**
   * A widget tab's icon: the widget's document icon (dictionary, calendar, units, a custom
   * page's file), else its own (clock, zmanim, learning).
   */
  function widgetIconKeyFor(t: Tab): string | undefined {
    if (t.route !== '/widget' || !t.widgetId) return undefined
    if (isDocumentIconKey(t.widgetId)) return t.widgetId
    const item = findWidgetItem(t.widgetId as WidgetId)
    if (item?.custom) return 'html'
    return widgetTabIconKey(t.widgetId)
  }

  /** A website's or Otzaria addin's tab icon, once it is rasterized (else the route's globe / puzzle piece). */
  function siteIconKeyFor(t: Tab): string | undefined {
    if (t.route === '/html-view' && t.isOtzariaAddin && t.localFilePath) {
      const key = addinTabIconKey(t.localFilePath)
      return siteIconKeys.value.has(key) ? key : undefined
    }
    if (t.route !== '/web-view' || !t.webUrl) return undefined
    const site = websiteForUrl(t.webUrl, websitesRef.value)
    const key = site && siteTabIconKey(site)
    return key && siteIconKeys.value.has(key) ? key : undefined
  }

  // One snapshot per app window ('' = main, else an extra window this page draws), each
  // with its own tabs; the host routes it by windowKey to that window's strip.
  // Sorted by id so the strip keeps a stable visual order regardless of store order —
  // it only needs membership, titles and icons.
  const snapshotOf = (windowKey: string) => ({
    windowKey,
    tabs: tabStore.tabsIn(windowKey)
      .sort((a, b) => Number(a.id) - Number(b.id))
      .map((t): MirroredTab => ({
        id: t.id,
        title: catalogBookTitle(t),
        // Favicon key into the set pushed by sendTabIcons — same shared mapping
        // the in-page lists use, so the strip shows the identical glyph.
        iconKey: widgetIconKeyFor(t) ?? siteIconKeyFor(t) ?? iconKeyForEntry(t),
      })),
  })
  const snapshots = computed(() => ['', ...tabStore.extraWindowKeys].map(snapshotOf))

  const lastSent = new Map<string, string>()
  watch(
    snapshots,
    (snaps) => {
      for (const snap of snaps) {
        const json = JSON.stringify(snap)
        if (json === lastSent.get(snap.windowKey)) continue
        lastSent.set(snap.windowKey, json)
        notifyTabsChanged(snap)
      }
      for (const key of [...lastSent.keys()]) if (!snaps.some((s) => s.windowKey === key)) lastSent.delete(key)
    },
    { immediate: true, flush: 'post' },
  )

  onWebviewEvent((msg) => {
    switch (msg.event) {
      case 'moveTabToAppWindow':
        // A tab dragged to another window of this page, or out to a new one (null) - live.
        tabStore.moveTabToWindow(
          String(msg.tabId),
          typeof msg.windowKey === 'string' ? msg.windowKey : null,
          typeof msg.position === 'number' ? msg.position : -1,
        )
        break
      case 'closeAppWindow':
        // The reader closed a window this page draws (its X): its tabs close with it.
        if (typeof msg.windowKey === 'string') tabStore.closeWindow(msg.windowKey)
        break
      case 'openWindowForWaitingTabs':
        // No app window on screen (the calendar alone) and the app was launched: a window for
        // the waiting tabs (AppViewer.OpenWindowForWaitingTabs).
        tabStore.openWindowForWaitingTabs()
        break
      case 'openNewAppWindow':
        tabStore.openNewWindow()
        break
      case 'openCalendarAppWindow':
        // The installer's calendar shortcut (--calendar): the calendar widget
        // (opened, or brought to the front when it is open).
        useWidgetWindowStore().open('calendar', true)
        break
      case 'openWidgetAsTab':
        // A widget window dropped on this window's tab strip (AppViewer.OpenWidgetAsTab).
        if (typeof msg.widgetId === 'string') openWidgetTab(msg.widgetId)
        break
    }
  })
}
