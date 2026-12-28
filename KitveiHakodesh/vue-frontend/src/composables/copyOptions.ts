import { reactive } from 'vue'
import { applyCopyExclusivity, type CopyExclusivityFlags, type CopyExclusivityToggle } from '@/features/book-view/copyFlagExclusivity'
import { useSettingsStore } from '@/stores/settingsStore'
import { copyCleanFlagsOf, type CopyCleanChoices } from '@/utils/copyCleanFlags'

/**
 * How a copy is formatted. The defaults are the settings of the same names (settingsStore): every copy uses them -
 * Copy, Ctrl+C, copy into Word, drag. The copy options menu ticks a draft of its own, for the one copy made from it.
 */
export interface CopyOptionChoices extends CopyExclusivityFlags, CopyCleanChoices {
  copyJoinLines: boolean
}
export interface CopyOptions extends CopyOptionChoices {
  copyCleanFlags: number
}

function choicesOf(from: CopyOptionChoices): CopyOptionChoices {
  return {
    copyJoinLines: from.copyJoinLines,
    copySourcePosition: from.copySourcePosition,
    copyAsSourceWithQuotation: from.copyAsSourceWithQuotation,
    copyWithNotes: from.copyWithNotes,
    copyStripNikkud: from.copyStripNikkud,
    copyStripTeamim: from.copyStripTeamim,
    copyStripModernPunctuation: from.copyStripModernPunctuation,
  }
}

let oneCopy: CopyOptions | null = null

/** The options of the copy being made now: its own, else the defaults. */
export function copyOptionsInUse(): CopyOptions {
  return oneCopy ?? useSettingsStore()
}

/** Runs one copy with `options` in place of the defaults (null = the defaults). `copy` writes the clipboard before it returns. */
export function withCopyOptions<T>(options: CopyOptions | null, copy: () => T): T {
  oneCopy = options
  try {
    return copy()
  } finally {
    oneCopy = null
  }
}

/** What is ticked in a copy options menu: from the defaults at each opening of the menu (`reset`). */
export function useCopyOptionsDraft() {
  const settingsStore = useSettingsStore()
  const draft = reactive(choicesOf(settingsStore))
  return {
    draft,
    reset: () => { Object.assign(draft, choicesOf(settingsStore)) },
    /** The rules between the source, notes and quotation options live in copyFlagExclusivity.ts; no ad-hoc clears here. */
    toggle: (toggle: CopyExclusivityToggle, value: boolean) => { Object.assign(draft, applyCopyExclusivity(choicesOf(draft), toggle, value)) },
    isDefault: () => {
      const defaults = choicesOf(settingsStore)
      return (Object.keys(defaults) as (keyof CopyOptionChoices)[]).every((key) => defaults[key] === draft[key])
    },
    setAsDefault: () => { Object.assign(settingsStore, choicesOf(draft)) },
    /** Taken when the copy is asked for: the menu closes, and may open again, before a slow copy is done. */
    snapshot: (): CopyOptions => ({ ...choicesOf(draft), copyCleanFlags: copyCleanFlagsOf(draft) }),
  }
}
