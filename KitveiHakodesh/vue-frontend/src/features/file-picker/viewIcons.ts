import type { Component } from 'vue'
import {
  IconAppsList20Regular, IconAppsListDetail20Regular, IconGrid20Regular, IconImage20Regular, IconSquare20Regular, IconSquareMultiple20Regular, IconTextAlignJustify20Regular, IconTextColumnThree20Regular,
} from '@iconify-prerendered/vue-fluent'
import type { FilePickerView } from '@/stores/settingsStore'

/** The icon of each view, on the view button and in its menu. */
export const VIEW_ICONS: Record<FilePickerView, Component> = {
  extraLarge: IconSquare20Regular, large: IconImage20Regular, medium: IconSquareMultiple20Regular, small: IconGrid20Regular, list: IconTextColumnThree20Regular, details: IconTextAlignJustify20Regular, tiles: IconAppsList20Regular, content: IconAppsListDetail20Regular,
}
