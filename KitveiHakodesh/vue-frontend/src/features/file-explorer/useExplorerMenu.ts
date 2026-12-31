import { h, markRaw, ref, shallowRef, type Component } from 'vue'
import type { ContextMenuItem, ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import { explorerMenu, explorerRunMenu, explorerSubmenu, type ShellMenuItem } from '@/webview-host/fileExplorerApi'
import { t, uiLanguage } from '@/i18n'
import { hebrewLabel } from './windowsMenuHebrew'
import { showToast } from '@/composables/useToast'

/** The folder of the drives, for Windows' menu of a drive. */
export const THIS_PC = '::{20D04FE0-3AEA-1069-A2D8-08002B30309D}'

export function reportFailure(err: unknown) {
  console.error('[file explorer]', err)
  showToast(t('fileExplorer.failed'), { variant: 'error', duration: 6000 })
}

/** A line's name: in Hebrew when the app is and the line is known. It keeps its own direction: "Configure presets..." has its dots at its end in a right-to-left menu. */
const nameOf = (item: ShellMenuItem) => `\u2068${uiLanguage === 'he' ? hebrewLabel(item) : item.label}\u2069`

const picture = (png: string): Component => markRaw(() => h('img', { src: `data:image/png;base64,${png}`, width: 16, height: 16, alt: '' }))

/** The programs look at every file chosen (measured: 100 files 0.8 s, 1,000 files 3.7 s), and hold up the next menu meanwhile: with more, the page's own lines only. */
const ASK_PROGRAMS_UP_TO = 200

/** Commands the page does itself, at once, instead of Windows' line for them. */
const OWN = new Set(['cut', 'copy', 'paste', 'delete', 'rename', 'properties', 'copyaspath', 'undo', 'redo'])

/**
 * The menu of a right-click: the page's own lines at once, then Windows' menu (every program's commands in it) as items of the app's
 * menu. Those programs take from a fifth of a second to seconds to give their lines; Windows 11 too shows its own first. A submenu is
 * asked for when it opens, and again shortly after while its program is still filling it ("Send to").
 */
export function useExplorerMenu() {
  const items = shallowRef<ContextMenuItem[]>([])
  let asked = 0

  function leaf(menuId: number, item: ShellMenuItem, replace: Replacements): ContextMenuLeafItem {
    if (item.separator) return { type: 'separator' }
    const instead = replace[item.verb.toLowerCase()]
    const action = instead?.action ?? (() => void explorerRunMenu(menuId, item.id).catch(reportFailure))
    const label = instead?.label ?? nameOf(item)
    if (item.checked) return { type: 'checkbox', label, checked: true, disabled: item.disabled, onChange: action }
    return { label, disabled: item.disabled, icon: item.iconPng ? picture(item.iconPng) : undefined, action }
  }

  /** A submenu's lines; one inside it is listed under its own name (the app's menu goes one level deep). */
  async function inside(menuId: number, key: number, replace: Replacements): Promise<ContextMenuLeafItem[]> {
    const lines: ContextMenuLeafItem[] = []
    for (const item of await explorerSubmenu(menuId, key)) {
      if (!item.hasSubmenu) { lines.push(leaf(menuId, item, replace)); continue }
      const deeper = await inside(menuId, item.submenuKey, replace)
      if (deeper.length) lines.push({ type: 'heading', label: nameOf(item) }, ...deeper)
    }
    return lines
  }

  /**
   * `own` goes into `items` now and `show` opens the menu; the rest of `paths`' menu in `folder` follows. `show` answers whether the menu
   * opened upwards: then what follows goes above, so that no line moves under the pointer.
   */
  async function load(folder: string, paths: string[], o: { own: ContextMenuItem[]; replace?: Replacements; hide?: string[]; extended?: boolean; show: () => Promise<boolean> }): Promise<void> {
    const mine = ++asked
    const replace = o.replace ?? {}
    items.value = o.own
    if (paths.length > ASK_PROGRAMS_UP_TO) { await o.show(); return }
    const reading = explorerMenu(folder || THIS_PC, paths, o.extended)
    reading.catch(() => {})
    const up = await o.show()
    if (mine !== asked) return
    const place = (more: ContextMenuItem[]) => {
      items.value = !more.length ? o.own : up ? [...more, { type: 'separator' }, ...o.own] : [...o.own, { type: 'separator' }, ...more]
    }
    place([{ label: t('fileExplorer.loading'), disabled: true, action: () => {} }])
    let menu: Awaited<typeof reading>
    try { menu = await reading } catch (err) {
      console.error('[file explorer] reading the Windows menu failed', folder, err)
      if (mine === asked) place([{ label: t('fileExplorer.noWindowsMenu'), disabled: true, action: () => {} }])
      return
    }
    if (mine !== asked) return
    const contents = ref(new Map<number, ContextMenuLeafItem[]>())
    const build = () => {
      const lines: ContextMenuItem[] = []
      for (const item of menu.items) {
        const verb = item.verb.toLowerCase()
        if (OWN.has(verb) || o.hide?.includes(verb)) continue
        if (item.separator && (!lines.length || lines[lines.length - 1]!.type === 'separator')) continue
        if (!item.hasSubmenu) { lines.push(leaf(menu.menuId, item, replace)); continue }
        lines.push({
          type: 'submenu', label: nameOf(item), disabled: item.disabled, icon: item.iconPng ? picture(item.iconPng) : undefined,
          items: contents.value.get(item.submenuKey) ?? [{ label: t('fileExplorer.loading'), disabled: true, action: () => {} }],
          onOpen: () => void fill(item.submenuKey),
        })
      }
      while (lines[lines.length - 1]?.type === 'separator') lines.pop()
      place(lines)
    }
    async function fill(key: number) {
      for (const wait of [0, 400, 1200]) {
        if (wait) await new Promise((done) => setTimeout(done, wait))
        if (mine !== asked) return
        const before = contents.value.get(key)?.length ?? 0
        // Filled at the first asking and not one waiting line: done.
        if (wait && before > 1) return
        try {
          const lines = await inside(menu.menuId, key, replace)
          if (mine !== asked) return
          contents.value.set(key, lines)
          build()
        } catch (err) { console.error('[file explorer] submenu failed', err); return }
      }
    }
    build()
  }
  /** What Windows' own "New" menu makes in the folder, without its folder line. */
  async function newFiles(folder: string): Promise<ContextMenuLeafItem[]> {
    const menu = await explorerMenu(folder, [])
    for (const item of menu.items) {
      if (!item.hasSubmenu) continue
      const inner = await explorerSubmenu(menu.menuId, item.submenuKey)
      if (!inner.some((line) => line.verb.toLowerCase() === 'newfolder')) continue
      return inner.filter((line) => !line.separator && line.id && line.verb.toLowerCase() !== 'newfolder').map((line) => leaf(menu.menuId, line, {}))
    }
    return []
  }
  return { items, load, newFiles }
}

/** Commands the page does itself, by Windows' name for them. */
export type Replacements = Record<string, { label?: string; action?: () => void }>
