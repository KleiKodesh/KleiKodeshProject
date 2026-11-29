import IconPdfThumbnails from './icons/IconPdfThumbnails.vue'
import {
  IconTextBulletListTree16Regular,
  IconBookmark16Regular,
  IconComment16Regular,
  IconSearch16Regular,
} from '@iconify-prerendered/vue-fluent'
import type { ReaderSideMode } from '@/components/sideBar/readerSideBarTypes'
import { PDF_KEYS } from './usePdfReaderShortcuts'

export type PdfSideMode = 'outline' | 'bookmarks' | 'comments' | 'thumbnails' | 'search'

/** The PDF side bar's five tabs (the readers' shared ReaderSideBar draws them). */
export const PDF_SIDE_MODES: readonly ReaderSideMode<PdfSideMode>[] = [
  // The tree icon is drawn left-to-right: .dir-icon-ltr mirrors it for the Hebrew (RTL) UI.
  { id: 'outline', icon: IconTextBulletListTree16Regular, label: 'pdfReader.panel.outline', iconClass: 'dir-icon-ltr', shortcut: PDF_KEYS.side.outline },
  { id: 'bookmarks', icon: IconBookmark16Regular, label: 'pdfReader.panel.bookmarks', shortcut: PDF_KEYS.side.bookmarks },
  { id: 'comments', icon: IconComment16Regular, label: 'pdfReader.panel.comments', shortcut: PDF_KEYS.side.comments },
  { id: 'thumbnails', icon: IconPdfThumbnails, label: 'pdfReader.panel.thumbnails', shortcut: PDF_KEYS.side.thumbnails },
  { id: 'search', icon: IconSearch16Regular, label: 'pdfReader.panel.search', shortcut: PDF_KEYS.side.search },
]
