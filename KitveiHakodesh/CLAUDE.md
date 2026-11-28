# Every window alike (desktop app)

The page draws every window: the main one, extra app windows, widget and commentary windows
(one page, one renderer). New features must work in all of them:

- Component/composable code uses the window it is drawn in: `const hostWindow = useHostWindow()`
  (`vue-frontend/src/composables/detachedWindow/hostWindow.ts`), then `useEventListener(hostWindow, ...)`,
  `hostWindow.document`, `hostWindow.getSelection()` - never the global `window` / `document`.
- Menus and dialogs: `<Teleport :to="hostWindow.document.body">`, never `to="body"`.
- Helpers use the element's `ownerDocument` / `defaultView`; app-wide actions `activeHostWindow()` /
  `allHostWindows()`. A frame's `postMessage` reaches its own parent window.
- New window types go through the same page and `FluentChromeTabs.ScreenDocking` (dock, tile, never overlap).

