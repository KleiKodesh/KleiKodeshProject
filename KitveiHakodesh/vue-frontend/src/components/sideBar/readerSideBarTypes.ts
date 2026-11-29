import type { Component } from 'vue'

/** One tab of a reader's side bar (PDF view, book view, FastDocView). */
export interface ReaderSideMode<Id extends string = string> {
  id: Id
  icon: Component
  /** i18n key of the tab's name (its tooltip and aria-label). */
  label: string
  /** A class for the icon (e.g. dir-icon-ltr, to mirror a left-to-right icon in the Hebrew UI). */
  iconClass?: string
  /** The key that opens this tab, shown in its tooltip ("Name (Key)"). */
  shortcut?: string
}

/** One row of a side bar's search results: the text around a match, cut at the match. */
export interface ReaderSearchSnippet {
  before: string
  match: string
  after: string
}
