/**
 * The commentary panels' toolbar buttons of a view other than the book view (the PDF viewer,
 * FastDocView), in the book toolbar's order and with its icons and names: right, bottom, left.
 * The side ones only while the pane is wide enough for a side column.
 */
import {
  IconLayoutRowTwo20Regular,
  IconLayoutRowTwoFocusBottom20Filled,
  IconPanelLeft20Filled,
  IconPanelLeft20Regular,
  IconPanelRight20Filled,
  IconPanelRight20Regular,
} from '@iconify-prerendered/vue-fluent'
import type { CommentarySlot } from '../bookViewTypes'

/** Whether the side columns fit, and which panel is open. */
export interface CommentaryPanelsControls {
  canUseSidePanel: boolean
  open: Record<CommentarySlot, boolean>
}

const BUTTONS = [
  { slot: 'side' as const, side: true, place: 'right', iconOn: IconPanelRight20Filled, iconOff: IconPanelRight20Regular },
  { slot: 'bottom' as const, side: false, place: 'bottom', iconOn: IconLayoutRowTwoFocusBottom20Filled, iconOff: IconLayoutRowTwo20Regular },
  { slot: 'side-left' as const, side: true, place: 'left', iconOn: IconPanelLeft20Filled, iconOff: IconPanelLeft20Regular },
]

export function commentaryPanelButtons(controls: CommentaryPanelsControls | null | undefined, t: (key: string) => string) {
  if (!controls) return []
  return BUTTONS.filter((b) => !b.side || controls.canUseSidePanel).map((b) => {
    const open = controls.open[b.slot]
    // the book toolbar's names: "open ..." / "close ..." the panel on that side
    return { ...b, open, label: t(`bookView.toolbar.${open ? 'close' : 'open'}_${b.place}`) }
  })
}
