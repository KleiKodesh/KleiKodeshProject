/**
 * The notebook editor's ribbon (Word's: tabs, each a row of labelled groups). A group is one file in ./groups named
 * `<Name>Group.vue`; it is found by itself (import.meta.glob below), so groups are added in parallel without a shared list:
 *
 *   <script lang="ts">
 *   export const ribbonGroup: RibbonGroupMeta = { id: 'font', tab: 'home', order: 20, labelKey: 'fastDocView.ribbon.groups.font' }
 *   </script>
 *   <script setup lang="ts"> const ctx = useRibbonContext() ... </script>
 *
 * Inside: the shared button classes of ribbon.css (ribbon-button, ribbon-split, ribbon-split-main, ribbon-split-arrow,
 * ribbon-field, active), Fluent (MS Office) icons from @iconify-prerendered/vue-fluent, menus by useRibbonMenu, the window
 * by useHostWindow. Strings in both locales (he + en); keys in shortcutRegistry.ts, scope docEditing.
 */
import { inject, markRaw, provide, ref, type Component, type InjectionKey, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import type ContextMenu from '@/components/ContextMenu.vue'
import type { FastDocViewFormatting } from '../useFastDocViewFormatting'
import type { FastDocViewClipboard } from '../useFastDocViewClipboard'
import type { FastDocViewParagraph } from '../useFastDocViewParagraph'
import type { FastDocViewStyles } from '../useFastDocViewStyles'
import type { FastDocViewTableCommand } from '@/webview-host/notebooksApi'

/** Word's tabs, in Word's order; a tab shows once a group is on it (Home first). */
export const RIBBON_TABS = ['home', 'insert', 'layout', 'references', 'review', 'view'] as const
export type RibbonTabId = (typeof RIBBON_TABS)[number]

export interface RibbonGroupMeta {
  id: string
  tab: RibbonTabId
  /** Place in its tab, low first (Word's Home: clipboard 10, font 20, paragraph 30, styles 40, editing 50). */
  order: number
  /** i18n key of the label under the group. */
  labelKey: string
}

export interface RibbonGroupEntry extends RibbonGroupMeta { component: Component }

/** The formatting the ribbon uses (a notebook not made yet hands a stand-in that makes it first: NotebookFastDocView). */
export type RibbonFormatting = Pick<FastDocViewFormatting, 'runLooks' | 'captureTarget' | 'looks' | 'paragraphStyle' | 'lastColor' | 'lastHighlight'
  | 'toggle' | 'applyColor' | 'applyHighlight' | 'applyFontSize' | 'applyStyle' | 'clearFormatting' | 'withKeys'
  | 'toggleStrike' | 'toggleVertAlign' | 'applyUnderlineStyle' | 'applyFontName' | 'growFont' | 'changeCase' | 'openFontDialog'>
/** Home > Paragraph: the paragraph's look and the group's actions (a notebook not made yet hands a stand-in: useNotebookDraftRibbon). */
export type RibbonParagraph = Pick<FastDocViewParagraph, 'looks' | 'showMarks' | 'visualAlignment' | 'align' | 'setDirection' | 'toggleBullets'
  | 'toggleNumbering' | 'applyBullet' | 'applyNumbering' | 'applyMultilevel' | 'lastBullet' | 'lastNumber' | 'indent' | 'sort' | 'lineSpacing'
  | 'toggleSpace' | 'lastShading' | 'shade' | 'lastBorder' | 'border' | 'borderLit' | 'openDialog' | 'withKeys'>
/** The clipboard actions the ribbon uses. */
export type RibbonClipboard = Pick<FastDocViewClipboard, 'pasteFromClipboard' | 'cut' | 'copy' | 'painter' | 'togglePainter' | 'withKeys'>

/** What every group may use: the editing state and actions of the open notebook. */
export interface FastDocViewRibbonContext {
  formatting: RibbonFormatting
  clipboard: RibbonClipboard | null
  /** Home > Editing: the page's find bar (Ctrl+F / Ctrl+H) and the editor's select all. */
  editing: FastDocViewRibbonEditing | null
  /** References > Footnotes: insert, go to, show the notes pane, the Footnote and Endnote dialog. */
  notes: FastDocViewRibbonNotes | null
  /** Home > Paragraph: lists, indent, sort, marks, alignment, direction, spacing, shading, borders, the Paragraph dialog. */
  paragraph: RibbonParagraph | null
  /** Home > Styles: the Quick Style gallery, the paragraph's style lit, a pick applied over the selection. */
  styles: FastDocViewStyles | null
  /** Insert > Table: a table at the caret, commands on the table the selection is in. */
  table: FastDocViewRibbonTable | null
}

export interface FastDocViewRibbonTable {
  insert(rows: number, columns: number): void
  command(command: FastDocViewTableCommand): void
  /** The selection is inside one table. */
  isInTable: Readonly<Ref<boolean>>
}

export interface FastDocViewRibbonNotes {
  /** A note of `kind` at the caret (Ctrl+Alt+F / Ctrl+Alt+D), its editor opened on it. */
  insert(kind: 'footnote' | 'endnote'): void
  /** Word's Next Footnote menu: the caret to the next / previous reference of `kind`. */
  goTo(kind: 'footnote' | 'endnote', forward: boolean): void
  /** Word's Show Notes: the notes pane shown / hidden. */
  toggleNotes(): void
  /** The group's launcher: Word's "Footnote and Endnote" dialog. */
  openDialog(): void
}

export interface FastDocViewRibbonEditing {
  find(): void
  replace(): void
  selectAll(): void
}

const CONTEXT: InjectionKey<FastDocViewRibbonContext> = Symbol('fastDocViewRibbon')
export const provideRibbonContext = (context: FastDocViewRibbonContext) => provide(CONTEXT, context)
export function useRibbonContext(): FastDocViewRibbonContext {
  const context = inject(CONTEXT)
  if (!context) throw new Error('a ribbon group outside FastDocViewRibbon')
  return context
}

/** Every group file, by tab and order. */
export function ribbonGroups(): RibbonGroupEntry[] {
  const modules = import.meta.glob<{ default: Component; ribbonGroup?: RibbonGroupMeta }>('./groups/*Group.vue', { eager: true })
  return Object.entries(modules)
    .map(([path, module]) => {
      if (!module.ribbonGroup) throw new Error(`${path}: no "ribbonGroup" export`)
      return { ...module.ribbonGroup, component: markRaw(module.default) }
    })
    .sort((a, b) => a.order - b.order)
}

/**
 * A group's dropdown: one ContextMenu (<ContextMenu ref="menuRef" :items="menuItems" />), opened under the control that
 * was pressed; a second press on that control closes it.
 */
export function useRibbonMenu() {
  const hostWindow = useHostWindow()
  const menuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
  const menuItems = ref<ContextMenuItem[]>([])
  let openAnchor: HTMLElement | null = null
  let closedByPressOn: HTMLElement | null = null
  // the menu's outside listener hides it on the click after this press, so here it is still open
  useEventListener(hostWindow, 'pointerdown', (event: PointerEvent) => {
    const target = event.target as HTMLElement | null
    closedByPressOn = openAnchor && menuRef.value?.isOpen() && target && openAnchor.contains(target) ? openAnchor : null
  }, { capture: true })
  // placed under its control at open; the layout moving (a resize) would leave it behind, so it closes
  useEventListener(hostWindow, 'resize', () => { if (menuRef.value?.isOpen()) menuRef.value.hide() })
  function openMenu(event: MouseEvent, items: ContextMenuItem[]) {
    const pressed = event.currentTarget as HTMLElement
    const anchor = (pressed.closest('.ribbon-split, .ribbon-field') ?? pressed) as HTMLElement
    if (closedByPressOn === anchor) {
      closedByPressOn = null
      menuRef.value?.hide()
      return
    }
    openAnchor = anchor
    const rect = anchor.getBoundingClientRect()
    menuItems.value = items
    void menuRef.value?.showAtPosition(rect.left, rect.bottom + 3, rect.right)
  }
  return { menuRef, menuItems, openMenu, hide: () => menuRef.value?.hide() }
}
