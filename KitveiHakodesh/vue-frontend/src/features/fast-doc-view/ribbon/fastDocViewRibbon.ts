/**
 * The notebook editor's ribbon: tabs, each one strip of controls (no captions, two rows at most). A group is one file in ./groups named
 * `<Name>Group.vue`; it is found by itself (import.meta.glob below), so groups are added in parallel without a shared list:
 *
 *   <script lang="ts">
 *   export const ribbonGroup: RibbonGroupMeta = { id: 'text', tab: 'home', order: 20, labelKey: 'fastDocView.textGroup.title' }
 *   </script>
 *   <script setup lang="ts"> const ctx = useRibbonContext() ... </script>
 *
 * Inside: the shared button classes of ribbon.css (ribbon-button, ribbon-split, ribbon-split-main, ribbon-split-arrow,
 * ribbon-field, active), Fluent (MS Office) icons from @iconify-prerendered/vue-fluent, menus by useRibbonMenu, the window
 * by useHostWindow. Two rows at most; the less used controls inside <RibbonOverflow> (ribbonOverflow.ts), for narrow windows. Strings in both locales (he + en); keys in shortcutRegistry.ts, scope docEditing.
 */
import type { HeaderField } from '../fastDocViewHeaderFields'
import { computed, inject, markRaw, provide, ref, shallowRef, type Component, type InjectionKey, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import type ContextMenu from '@/components/ContextMenu.vue'
import type { FastDocViewFormatting } from '../useFastDocViewFormatting'
import type { FastDocViewClipboard } from '../useFastDocViewClipboard'
import type { FastDocViewParagraph } from '../useFastDocViewParagraph'
import type { FastDocViewStyles } from '../useFastDocViewStyles'
import type { FastDocViewColumns, FastDocViewEditHistory, FastDocViewHeaderFooterState, FastDocViewHeaderFooterSwitch, FastDocViewPageSetup, FastDocViewTableCommand } from '@/webview-host/notebooksApi'

/** Word's tabs, in Word's order (cut, copy, paste and select all are in the text's right-click menu). A tab shows once a group is on it ('view': once the page has its reading toolbar, drawn there). */
/** `headerFooter`: only while a header or footer is typed in. */
export const RIBBON_TABS = ['home', 'insert', 'layout', 'references', 'review', 'view', 'headerFooter'] as const
export type RibbonTabId = (typeof RIBBON_TABS)[number]

/**
 * The open tab, kept by the notebook's view: the ribbon over a notebook not made yet and the editor's are two components,
 * and hiding the ribbon unmounts it. Without a provider (no notebook view) the ribbon keeps its own.
 */
const OPEN_TAB: InjectionKey<Ref<RibbonTabId>> = Symbol('fastDocViewRibbonTab')
export const provideRibbonTab = () => provide(OPEN_TAB, ref<RibbonTabId>('home'))
export const useRibbonTab = (): Ref<RibbonTabId> => inject(OPEN_TAB, () => ref<RibbonTabId>('home'), true)

/** The ribbon is one row (Word's single-line ribbon): set by FastDocViewRibbon, read by the controls drawn differently there. */
const SINGLE_ROW: InjectionKey<Readonly<Ref<boolean>>> = Symbol('fastDocViewRibbonSingleRow')
export const provideRibbonSingleRow = (singleRow: Readonly<Ref<boolean>>) => provide(SINGLE_ROW, singleRow)
export const useRibbonSingleRow = (): Readonly<Ref<boolean>> => inject(SINGLE_ROW, () => ref(false), true)

/** Delete Notebook (File): given by the notebook's view, to its ribbons; none for a document that is no notebook. */
export interface NotebookDelete {
  /** The notebook has a file to delete. */
  available: Readonly<Ref<boolean>>
  /** Asks (the Recycle Bin or for good), then deletes; `putCaretBack` when the notebook stays. */
  ask(putCaretBack?: () => void): void
}
const NOTEBOOK_DELETE: InjectionKey<NotebookDelete> = Symbol('notebookDelete')
export const provideNotebookDelete = (notebook: NotebookDelete) => provide(NOTEBOOK_DELETE, notebook)
export const useNotebookDelete = (): NotebookDelete | null => inject(NOTEBOOK_DELETE, null)

export interface RibbonGroupMeta {
  id: string
  tab: RibbonTabId
  /** Place in its tab, low first (a tab draws them as one strip; the one with the overflow last). */
  order: number
  /** i18n key of the group's name (read by screen readers; not drawn). */
  labelKey: string
  /** Its controls are laid out by the strip: in two rows, column by column (a group that draws its own rows: not set). */
  twoRows?: boolean
}

export interface RibbonGroupEntry extends RibbonGroupMeta { component: Component }

/** The formatting the ribbon uses (a notebook not made yet hands a stand-in that makes it first: NotebookFastDocView). */
export type RibbonFormatting = Pick<FastDocViewFormatting, 'runLooks' | 'captureTarget' | 'looks' | 'paragraphStyle' | 'lastColor' | 'lastHighlight'
  | 'toggle' | 'applyColor' | 'applyHighlight' | 'applyFontSize' | 'applyStyle' | 'clearFormatting' | 'withKeys'
  | 'toggleStrike' | 'toggleVertAlign' | 'applyUnderlineStyle' | 'applyFontName' | 'growFont' | 'changeCase' | 'openFontDialog'>
/** Home's paragraph controls: the paragraph's look and the actions (a notebook not made yet hands a stand-in: useNotebookDraftRibbon). */
export type RibbonParagraph = Pick<FastDocViewParagraph, 'looks' | 'showMarks' | 'visualAlignment' | 'align' | 'setDirection' | 'toggleBullets'
  | 'toggleNumbering' | 'applyBullet' | 'applyNumbering' | 'applyMultilevel' | 'lastBullet' | 'lastNumber' | 'indent' | 'sort' | 'lineSpacing'
  | 'toggleSpace' | 'lastShading' | 'shade' | 'lastBorder' | 'border' | 'borderLit' | 'openDialog' | 'withKeys'>
/** The clipboard actions the ribbon uses: the Format Painter. */
export type RibbonClipboard = Pick<FastDocViewClipboard, 'painter' | 'togglePainter' | 'withKeys'>

/** What every group may use: the editing state and actions of the open notebook. */
export interface FastDocViewRibbonContext {
  formatting: RibbonFormatting
  clipboard: RibbonClipboard | null
  editing: FastDocViewRibbonEditing | null
  /** Home: insert a note. */
  notes: FastDocViewRibbonNotes | null
  /** Lists, indent, sort, marks, alignment, direction, spacing, shading, borders, the dialog. */
  paragraph: RibbonParagraph | null
  /** Home > Styles: the Quick Style gallery, the paragraph's style lit, a pick applied over the selection. */
  styles: FastDocViewStyles | null
  /** Insert > Table: a table at the caret, commands on the table the selection is in. */
  table: FastDocViewRibbonTable | null
  /** Insert > Header, Footer. */
  headers?: FastDocViewRibbonHeaders | null
  /** Layout > Page Setup: the paper and margins of the selection's section (none over a notebook not made yet). */
  layout?: FastDocViewRibbonLayout | null
}

/** The first and last block selected when a menu opened: its choices, and a dialog that took the focus, act on that section. */
export type RibbonLayoutPlace = [first: number, last: number] | null

export interface FastDocViewRibbonLayout {
  /** The blocks selected now (the caret's; in a note, its reference's). */
  place(): RibbonLayoutPlace
  /** The page setup of the place's first section (the galleries light the current choice). */
  current(place: RibbonLayoutPlace): Promise<FastDocViewPageSetup>
  /** The place's section gets `change(current)`, one undo step. */
  apply(change: (current: FastDocViewPageSetup) => FastDocViewPageSetup, place: RibbonLayoutPlace): void
  /** Layout > Columns: the section's columns, and a change of them (given its page setup), one undo step. */
  columns?: {
    current(place: RibbonLayoutPlace): Promise<FastDocViewColumns>
    apply(change: (current: FastDocViewColumns, setup: FastDocViewPageSetup) => FastDocViewColumns, place: RibbonLayoutPlace): void
  }
}

export interface FastDocViewRibbonHeaders {
  /** The blocks selected now: their section is the one shown and changed. */
  place(): RibbonLayoutPlace
  current(place: RibbonLayoutPlace): Promise<FastDocViewHeaderFooterState>
  /** Put on or off in the place's section, or in every one; one undo step. */
  switch(which: FastDocViewHeaderFooterSwitch, isOn: boolean, wholeDocument: boolean, place: RibbonLayoutPlace): void
  /** The Header & Footer tab: what acts on the header or footer typed in (none over a notebook not made yet). */
  typed?: {
    edited: Readonly<Ref<{ kind: 'header' | 'footer' } | null>>
    /** Counts the changes of the document's headers and footers. */
    version: Readonly<Ref<number>>
    insertField(field: HeaderField): void
    /** It shows the one of the section before. */
    isLinked(state: FastDocViewHeaderFooterState): boolean
    toggleLink(): void
    /** From the page's header to its footer, or back; one it does not have is put on. */
    goToOther(): void
    close(): void
  }
}

export interface FastDocViewRibbonTable {
  insert(rows: number, columns: number): void
  command(command: FastDocViewTableCommand): void
  /** Word's Insert Left / Right: a column at that side as seen, whatever the table's direction. */
  insertColumn(side: 'left' | 'right'): void
  /** The selection is inside one table. */
  isInTable: Readonly<Ref<boolean>>
  /** The cell of the caret made rows x columns cells; several selected cells are merged first. */
  split(rows: number, columns: number): void
  /** The selection reaches over more than one cell (Merge Cells). */
  isOverCells: Readonly<Ref<boolean>>
}

export interface FastDocViewRibbonNotes {
  /** A note of `kind` at the caret (Ctrl+Alt+F / Ctrl+Alt+D), its editor opened on it. */
  insert(kind: 'footnote' | 'endnote'): void
}

export interface FastDocViewRibbonEditing {
  /** `steps`: several at once, to a step picked in the list. */
  undo(steps?: number): void
  redo(steps?: number): void
  /** The steps to undo and redo, the next one first: the drop-downs' lists. */
  history(): Promise<FastDocViewEditHistory>
  /** null: not known, the button is not greyed. */
  canUndo: Readonly<Ref<boolean | null>>
  canRedo: Readonly<Ref<boolean | null>>
  /** The caret or selection now; call the result to put it back (a dialog took the focus, and the text focused alone puts it at the start). */
  keepCaret?(): () => void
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
  const source = shallowRef<() => ContextMenuItem[]>(() => [])
  const menuItems = computed(() => source.value())
  let openAnchor: HTMLElement | null = null
  let closedByPressOn: HTMLElement | null = null
  // the menu's outside listener hides it on the click after this press, so here it is still open
  useEventListener(hostWindow, 'pointerdown', (event: PointerEvent) => {
    const target = event.target as HTMLElement | null
    closedByPressOn = openAnchor && menuRef.value?.isOpen() && target && openAnchor.contains(target) ? openAnchor : null
  }, { capture: true })
  // placed under its control at open; the layout moving (a resize) would leave it behind, so it closes
  useEventListener(hostWindow, 'resize', () => { if (menuRef.value?.isOpen()) menuRef.value.hide() })
  useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !menuRef.value?.isOpen()) return
    event.stopImmediatePropagation() // the overflow panel and the page listen here too: one Esc closes the menu only
    event.preventDefault()
    menuRef.value.hide()
  }, { capture: true })
  /**
   * Under the control pressed (its event, or the element itself when items were awaited: an event forgets its currentTarget).
   * Items as a function are live: a menu that stays open on a click shows the new state.
   */
  function openMenu(from: MouseEvent | HTMLElement, items: ContextMenuItem[] | (() => ContextMenuItem[])) {
    const pressed = ('currentTarget' in from ? from.currentTarget : from) as HTMLElement
    const anchor = (pressed.closest('.ribbon-split, .ribbon-field') ?? pressed) as HTMLElement
    if (closedByPressOn === anchor) {
      closedByPressOn = null
      menuRef.value?.hide()
      return
    }
    openAnchor = anchor
    const rect = anchor.getBoundingClientRect()
    source.value = typeof items === 'function' ? items : () => items
    void menuRef.value?.showAtPosition(rect.left, rect.bottom + 3, rect.right)
  }
  /** At the pointer (a right click). */
  function openMenuAt(event: MouseEvent, items: ContextMenuItem[]) {
    openAnchor = null
    source.value = () => items
    void menuRef.value?.showAtPosition(event.clientX, event.clientY)
  }
  return { menuRef, menuItems, openMenu, openMenuAt, hide: () => menuRef.value?.hide() }
}
