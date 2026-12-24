# src/components

Shared reusable components used across multiple features. Only add a component here if it is used by two or more features.

**TreeView.vue / TreeNode.vue** — generic recursive tree with expand/collapse. Use this for any new tree UI rather than building a custom one.

**treeTypes.ts** — TypeScript interface `TreeNodeItem` (id, parentId, level, hasChildren, text) used by `TreeView.vue` and consumers.

**SplitPane.vue** — resizable split pane. Divider is 1px visually with a 20px touch target via `::before`. Use this for any resizable two-panel layout.

**SidePanel.vue** — the readers' side panel (table of contents and the other side tabs): a dropdown from its toolbar button, framed, with no backdrop; it opens beside the toolbar wherever the toolbar is and closes on a click outside. Used through ReaderSideBar by the book view, FastDocView and the PDF view.

**TopSearchBar.vue** — the search bar docked at the top of a page. It is transparent — no toolbar band and no divider — so the search field's pill is the only chrome. Every page search bar now uses this one; use it for new search bars, and note that popups opened from inside it (dropdowns, panels) must open downward.

**FloatingSearchBar.vue** (`common/`) — floating search bar that overlays content. Supports match navigation, mode toggle, and auto-focus.

**ContextMenu.vue** — right-click / long-press context menu. Item types: text, separator, checkbox (persistent toggle, does not close the menu), component (custom row), and submenu (one level of nesting only — a submenu holds text/separator/checkbox items and opens on hover or tap toward the inline-start side, flipping and shifting to stay inside the viewport). Items carry no icons — labels only. Esc pressed in a field of a component row goes to that field first; a field in a component row's side panel would not get it first (there is none today).

**ConfirmDialog.vue** — modal confirmation dialog. Use this for any destructive action confirmation.

**AlertDialog.vue** — modal alert dialog with a single confirm button. Use this for informational messages that require acknowledgment.

**LoadingAnimation.vue** — loading spinner. Use this for any async loading state.

**HintIcon.vue** — small info icon with a tooltip on hover. Pass the hint string as a prop.

**MessageBanner.vue** — THE inline message strip (Fluent 2 MessageBar): `severity` error / warning / info / success, `message`, optional `details`, `dismissible` (default true), emits `dismiss`. Every user-facing error / warning / info / success banner inside a page or dialog must use it — no ad-hoc coloured `<span>` / `<p>` strips. The full visual spec is the comment block at the top of the file. Transient corner messages stay `ToastBanner.vue` / `useToast`; the app-wide service-down strip stays `ServiceUnavailableBanner.vue`.

**sideBar/IconReaderSideBar.vue** — the readers' side bar toggle icon (PDF view, book view, FastDocView toolbars); `filled` while the panel is open.
