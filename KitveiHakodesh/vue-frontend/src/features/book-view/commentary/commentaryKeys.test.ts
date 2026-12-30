// @vitest-environment jsdom
/** Alt+Down / Alt+Up: the panel toolbar's next / previous commentary, only while the focus is in that panel. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('./SingleCommentaryText.vue', async () => {
  const { h } = await import('vue')
  return { default: { props: ['bookId', 'takesFocus'], setup: (props: { bookId: number; takesFocus?: boolean }) => () =>
    h('div', { class: 'stub-text', tabindex: 0, 'data-book': props.bookId, 'data-takes-focus': String(!!props.takesFocus) }) } }
})

import { i18n } from '@/i18n'
import CommentaryHeaderNav from './CommentaryHeaderNav.vue'
import SingleCommentaryView from './SingleCommentaryView.vue'
import { detailedGroup } from './useCommentary'

const group = (bookId: number) => detailedGroup({ bookId, bookTitle: `c${bookId}`, fullTitle: '', path: '', category: '', connectionTypes: [], sectionLabel: '', subSectionLabel: null })
const groups = [group(1), group(2), group(3)]
let apps: App[] = []

function mount(render: () => ReturnType<typeof h>) {
  const root = document.body.appendChild(document.createElement('div'))
  const app = createApp({ render })
  apps.push(app)
  app.use(createPinia()).use(i18n).mount(root)
  return root
}
/** The key as a browser sends it: to the element with the focus. True when the app took it. */
const press = (code: string, mods: KeyboardEventInit = { altKey: true }) =>
  !(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true, ...mods }))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { apps.forEach((app) => app.unmount()); apps = []; document.body.innerHTML = '' })

it('steps the panel the focus is in, stops at the ends, and leaves the key alone elsewhere', async () => {
  const at = reactive({ a: 0, b: 0 })
  const panel = (name: 'a' | 'b') => h('div', { 'data-commentary-slot': name }, [
    h(CommentaryHeaderNav, { groups, activeIndex: at[name], syncMode: 'line', scrollToGroupIndex: (index: number) => { at[name] = index } }),
    h('div', { id: name, tabindex: 0 }),
  ])
  mount(() => h('div', [h('div', { id: 'book', tabindex: 0 }), panel('a'), panel('b')]))
  const focus = (id: string) => document.getElementById(id)!.focus()

  focus('book')
  expect(press('ArrowDown')).toBe(false)
  expect(at).toEqual({ a: 0, b: 0 })

  focus('b')
  for (const expected of [1, 2, 2]) {
    expect(press('ArrowDown')).toBe(true)
    await nextTick()
    expect(at).toEqual({ a: 0, b: expected })
  }
  press('ArrowUp')
  await nextTick()
  expect(at).toEqual({ a: 0, b: 1 })
  expect(press('ArrowDown', {})).toBe(false)
  expect(at.b).toBe(1)

  // In the commentator picker Alt+Down opens its list.
  document.querySelector<HTMLElement>('[data-commentary-slot="b"] .picker-input')!.focus()
  press('ArrowDown')
  expect(at.b).toBe(1)
})

it('single mode: the focus stays in the panel while the next commentary loads, and goes to its text', async () => {
  const bookId = ref(1), ready = ref(true)
  const panel = {
    slot: 'bottom', filterOpen: ref(false), syncMode: ref('line'), setSyncMode: () => undefined, toggleSingle: () => undefined,
    pinnedCommentaryGroup: ref(null), detachment: { isDetached: ref(false), followsBook: ref(true) },
    single: { groups: ref(groups), bookId, ready, loaded: ref(true), topLineIndex: ref(0), scrollToLine: () => undefined },
    pinExplicitly: (id: number) => { bookId.value = id; ready.value = false },
  }
  const root = mount(() => h(SingleCommentaryView, { panel: panel as never, searchActive: false, searchBarVisible: false }))
  const text = () => root.querySelector<HTMLElement>('.stub-text')
  text()!.focus()
  press('ArrowDown')
  await nextTick()
  expect(text()).toBeNull()
  press('ArrowDown') // again before the text is there
  await nextTick()
  expect(bookId.value).toBe(3)
  ready.value = true
  await nextTick()
  expect(text()!.dataset).toMatchObject({ book: '3', takesFocus: 'true' })

  // The reader left meanwhile: the new text does not take the focus.
  text()!.focus()
  press('ArrowUp')
  ;(document.activeElement as HTMLElement).blur()
  ready.value = true
  await nextTick()
  expect(text()!.dataset).toMatchObject({ book: '2', takesFocus: 'false' })
})
