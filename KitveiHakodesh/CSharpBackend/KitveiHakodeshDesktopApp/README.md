# KitveiHakodeshDesktopApp

Standalone WinForms desktop application for testing the KitveiHakodeshLib backend.

## Purpose

Hosts the KitveiHakodeshLib WebView2 control and Vue frontend outside of the Word VSTO context for development and testing. `MainForm.cs` is a plain WinForms shell that hosts a single `AppViewer` UserControl — all app UI (tabs, panes, pages) lives in the Vue frontend.

## Usage

1. Open `KitveiHakodesh.slnx` in Visual Studio
2. Set `KitveiHakodeshDesktopApp` as startup project
3. Press F5 to run

## Command Line

`argv[1]` is the one argument the app takes, and it may be one of these:

- **a file path** — opened in a tab (this is what the "Open with" shell registration passes)
- **a deep link** — `kitveihakodeshapp://book/<bookId>?index=<lineIndex>`, with
  `&from=[&endIndex=]&to=` for exact text, the format `buildLineLink` / `buildPassageLink` in `vue-frontend/src/utils/appDeepLink.ts` produces and
  `KitveiHakodeshLib/HostLink.cs` parses. Windows passes it here once the scheme is registered
  for this exe; the registration lives in `Build/Installer/README.md`. The other two families
  `HostLink` parses (`otzaria://`, `zayit://`) are accepted here too and open the same way.
- **a PDF at a page** — `C:\scans\a.pdf#page=5`, as Edge takes it, or the link
  `kitveihakodeshapp://pdf?file=<full path, URL-escaped>&page=5` (`KitveiHakodeshLib/PdfLink.cs`; the PDF
  reader's "copy link to this page" writes it). A tab that shows the file already goes to the page. A link opens
  only a `.pdf` on a drive letter, never a network path.

All go through `MainForm.OpenRequest`, and all obey the single-instance rule: the first
instance holds `MutexName` and listens on `PipeName`; every later launch forwards its argument
over the pipe and exits, so the request becomes a **new tab in the running window** rather than
a second window. Unrecognised arguments are ignored, which is how `--plain` stays a flag.

## Features

- Full KitveiHakodesh functionality without Word
- SQLite database access
- Ftslib search engine
- PDF and HTML viewers
- Theme and settings

Use this when debugging the backend or frontend without needing to restart Word/Office.
