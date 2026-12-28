import { IconTextClearFormatting20Regular } from '@iconify-prerendered/vue-fluent'
import { PunctuationMarksIcon, CantillationMarksIcon } from '@/components/textGlyphIcon'
import type { ContextMenuCheckboxItem } from '@/components/ContextMenu.vue'
import { t } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import type { CopyCleanChoices } from '@/utils/copyCleanFlags'

/**
 * The three copy-cleaning checkboxes: over the settings every copy uses (the fallback menu, GlobalContextMenu),
 * or over the ticks of a copy options menu (copyOptionsSubmenu).
 * Copy cleaning is independent of the toolbar's clean-text view.
 */
export function copyCleanMenuItems(choices: CopyCleanChoices = useSettingsStore()): ContextMenuCheckboxItem[] {
  return [
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.stripNikkud'), icon: IconTextClearFormatting20Regular,
      get checked() { return choices.copyStripNikkud },
      onChange: (value: boolean) => { choices.copyStripNikkud = value },
    },
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.stripTeamim'), icon: CantillationMarksIcon,
      get checked() { return choices.copyStripTeamim },
      onChange: (value: boolean) => { choices.copyStripTeamim = value },
    },
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.stripModernPunctuation'), icon: PunctuationMarksIcon,
      get checked() { return choices.copyStripModernPunctuation },
      onChange: (value: boolean) => { choices.copyStripModernPunctuation = value },
    },
  ]
}
