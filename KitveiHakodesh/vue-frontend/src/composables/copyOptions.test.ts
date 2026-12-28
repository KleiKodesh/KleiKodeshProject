// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { CLEAN_TEXT } from '@/utils/hebrewTextProcessing'
import { copyOptionsInUse, useCopyOptionsDraft, withCopyOptions } from './copyOptions'

describe('the copy options menu', () => {
  beforeEach(() => { localStorage.clear(); setActivePinia(createPinia()) })

  it('ticks count for the copy made from the menu only', () => {
    const menu = useCopyOptionsDraft()
    menu.toggle('sourceEnd', true)
    menu.draft.copyStripNikkud = true
    const during = withCopyOptions(menu.snapshot(), () => copyOptionsInUse())
    expect(during.copySourcePosition).toBe('end')
    expect(during.copyCleanFlags).toBe(CLEAN_TEXT.NIKKUD)
    expect(copyOptionsInUse().copySourcePosition).toBeNull()
    expect(copyOptionsInUse().copyCleanFlags).toBe(0)
  })

  it('a copy that fails gives the defaults back', () => {
    const menu = useCopyOptionsDraft()
    menu.draft.copyJoinLines = true
    expect(() => withCopyOptions(menu.snapshot(), () => { throw new Error('clipboard') })).toThrow()
    expect(copyOptionsInUse().copyJoinLines).toBe(false)
  })

  it('set as default makes the ticks the options of every copy', () => {
    const menu = useCopyOptionsDraft()
    menu.toggle('sourceStart', true)
    expect(menu.isDefault()).toBe(false)
    menu.setAsDefault()
    expect(menu.isDefault()).toBe(true)
    expect(copyOptionsInUse().copySourcePosition).toBe('start')
  })

  it('opens with the defaults ticked, not with what was ticked last time', () => {
    const menu = useCopyOptionsDraft()
    menu.draft.copyStripTeamim = true
    useSettingsStore().copyWithNotes = true
    menu.reset()
    expect(menu.draft.copyStripTeamim).toBe(false)
    expect(menu.draft.copyWithNotes).toBe(true)
  })

  it('keeps the rules between options: source at the end drops the notes', () => {
    const menu = useCopyOptionsDraft()
    menu.toggle('withNotes', true)
    menu.toggle('sourceEnd', true)
    expect(menu.draft.copyWithNotes).toBe(false)
  })
})
