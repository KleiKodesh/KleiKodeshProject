// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, type App } from 'vue'
import { createPinia } from 'pinia'
import type { Tab } from '@/stores/tabStore'

const activeTab = ref<Tab>()
vi.mock('@/composables/useAppShellPane', () => ({
  useAppShellPane: () => ({ activeTab, activeTabId: ref('t') }),
}))
vi.mock('@/features/global-search/GlobalSearchDropdown.vue', () => ({ default: { render: () => null } }))
vi.mock('@/composables/useHostResizeObserver', () => ({ useHostResizeObserver: () => {} }))

import { i18n } from '@/i18n'
import AddressBar from './AddressBar.vue'

const tabAt = (tocPath: string) =>
  ({ id: 't', route: '/pdf-view', title: 'demo', localFilePath: 'C:\\Books\\demo.pdf', tocPath }) as Tab

let app: App
let input: HTMLInputElement
const selected = () => input.value.slice(input.selectionStart!, input.selectionEnd!)

beforeEach(async () => {
  activeTab.value = tabAt('Chapter 1')
  const host = document.body.appendChild(document.createElement('div'))
  app = createApp(AddressBar)
  app.use(createPinia()).use(i18n).mount(host)
  await nextTick()
  await nextTick()
  input = host.querySelector('input')!
})
afterEach(() => { app.unmount(); document.body.innerHTML = '' })

describe('the address changes while the bar is open', () => {
  it('stays selected whole while the reader has not typed', async () => {
    expect(selected()).toBe('C:\\Books\\demo.pdf\\Chapter 1')
    activeTab.value = tabAt('Chapter 2')
    await nextTick()
    await nextTick()
    expect(input.value).toBe('C:\\Books\\demo.pdf\\Chapter 2')
    expect(selected()).toBe(input.value)
  })

  it('leaves what the reader typed, and the caret, alone', async () => {
    input.value = 'typed'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    input.setSelectionRange(2, 2)
    activeTab.value = tabAt('Chapter 2')
    await nextTick()
    await nextTick()
    expect(input.value).toBe('typed')
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 2])
  })
})
