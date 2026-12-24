// @vitest-environment jsdom
// Esc in a menu's own field: the field has it first (the new bookmark's name box throws the bookmark away).
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, type App } from 'vue'
import { i18n } from '@/i18n'
import ContextMenu, { type ContextMenuItem } from './ContextMenu.vue'
import BookmarkNameMenuRow from './sideBar/BookmarkNameMenuRow.vue'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
let app: App | null = null
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = '' })

async function opened(items: ContextMenuItem[]) {
  const menu = ref<InstanceType<typeof ContextMenu> | null>(null)
  app = createApp({ render: () => h(ContextMenu, { ref: menu, items }) }).use(i18n)
  app.mount(document.body.appendChild(document.createElement('div')))
  await menu.value!.showAtPosition(10, 10)
  await nextTick()
  return menu.value!
}
const press = async (target: EventTarget, key: string, isComposing = false) => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true, isComposing }))
  await nextTick()
}

it('the new bookmark\'s box: Esc throws the bookmark away, also with a name typed; an IME\'s Esc does nothing', async () => {
  const done = vi.fn()
  const menu = await opened([{ type: 'component', component: BookmarkNameMenuRow, props: { title: 'x', done } }])
  const box = document.querySelector<HTMLInputElement>('.name-input')!
  box.value = 'abc'
  box.dispatchEvent(new Event('input'))
  await press(box, 'Escape', true)
  expect(menu.isOpen()).toBe(true)
  await press(box, 'Escape')
  expect(menu.isOpen()).toBe(false)
  expect(done.mock.calls).toEqual([[null, false]])
})

it('a field that leaves Esc alone, and a key outside the menu: the menu closes, the page hears nothing', async () => {
  const page = vi.fn()
  window.addEventListener('keydown', page)
  const field = { render: () => h('input', { class: 'plain' }) }
  for (const target of [() => document.querySelector('.plain')!, () => document.body]) {
    const menu = await opened([{ type: 'component', component: field }])
    await press(target(), 'Escape')
    expect(menu.isOpen()).toBe(false)
    app!.unmount()
  }
  app = null
  window.removeEventListener('keydown', page)
  expect(page).not.toHaveBeenCalled()
})
