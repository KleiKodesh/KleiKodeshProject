import { IconCopy20Regular, IconOptions20Regular, IconTextClearFormatting20Regular } from '@iconify-prerendered/vue-fluent'
import { PunctuationMarksIcon, CantillationMarksIcon } from '@/components/textGlyphIcon'
import type { ContextMenuCheckboxItem, ContextMenuSubmenuItem } from '@/components/ContextMenu.vue'
import { t } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'

/**
 * The three copy-cleaning checkboxes, shared by every copy menu (book view, commentary,
 * FastDocView, the global fallback) so they read and write the same settings.
 * Copy cleaning is independent of the toolbar's clean-text view: settingsStore.copyCleanFlags.
 */
export function copyCleanMenuItems(): ContextMenuCheckboxItem[] {
  const settingsStore = useSettingsStore()
  return [
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.stripNikkud'), icon: IconTextClearFormatting20Regular,
      get checked() { return settingsStore.copyStripNikkud },
      onChange: (value: boolean) => { settingsStore.copyStripNikkud = value },
    },
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.stripTeamim'), icon: CantillationMarksIcon,
      get checked() { return settingsStore.copyStripTeamim },
      onChange: (value: boolean) => { settingsStore.copyStripTeamim = value },
    },
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.stripModernPunctuation'), icon: PunctuationMarksIcon,
      get checked() { return settingsStore.copyStripModernPunctuation },
      onChange: (value: boolean) => { settingsStore.copyStripModernPunctuation = value },
    },
  ]
}

/**
 * The copy options of a text menu, listed under its copy: the place's own `items`, the cleaning ones, and at the
 * bottom a copy with what was chosen, so that choosing and copying are one visit to the menu.
 */
export function copyOptionsSubmenu(onCopy: () => void, items: ContextMenuCheckboxItem[] = []): ContextMenuSubmenuItem {
  return {
    type: 'submenu',
    label: t('bookView.copy.options'), icon: IconOptions20Regular,
    items: [
      ...items,
      ...copyCleanMenuItems(),
      { type: 'separator' },
      { label: t('bookView.copy.copy'), icon: IconCopy20Regular, action: onCopy },
    ],
  }
}
