# src/theme

Theme system: built-in presets, CSS variables, and PDF iframe sync.

## Files

**theme.css** — CSS custom properties for all themes. Two sets: one on `:root` (light defaults) and one on `:root.dark` (dark overrides). All color tokens use a `*-custom` fallback pattern — for example `var(--bg-primary-custom, #ffffff)` — so theme presets inject per-theme values by setting `--bg-primary-custom` on `:root` without touching the fallback. Never hardcode colors in component styles — always use a token from this file.

Light defaults: bg `#ffffff` / `#f8f8f8` / `#f0f0f0`, text `#1f1f1f` / `#5a5a5a`, accent `#0078d4`. Dark defaults: bg `#1e1e1e` / `#2d2d2d` / `#252525`, text `#d4d4d4` / `#a6a6a6`, accent `#60cdff`. `--input-bg` and `--input-bg-focus` are computed via `color-mix()` in both modes and have no `-custom` override. `--header-font` and `--text-font` are set only in `:root` and are not overridden in the dark block.

The five `--reading-*` properties (`--reading-bg-primary`, `--reading-bg-secondary`, `--reading-text-primary`, `--reading-text-secondary`, `--reading-border-color`) are not defined in this file — they are set dynamically by `themeStore.apply()` when `readingBackground !== 'default'`.

**themeStore.ts** — active theme preset and reading background. The only way to read or change the theme from a component or composable.

State: `themePreset` (what this page shows, default `'default-light'`), `darkMode` (`'light'` | `'dark'` | `'host'`) and `readingBackground` (default `'default'`), persisted together under one localStorage key (`KEYS.SETTINGS_THEME`).

Following the host (`followHost`): the page is dark when its host is, Windows for the desktop app and Word for its side pane (`webview-host/hostTheme.ts`). Both share the stored choice and may show different sides of it, so the shown preset is computed from the stored one and never written back. Picking a theme of the side the host is not on ends the following.

`init()`: loads from localStorage, applies, and sends the theme to the host.

`apply()`: calls `applyTheme(themePreset.value)` which sets `--*-custom` CSS properties on `document.documentElement` and adds or removes the `.dark` class. If `readingBackground !== 'default'`, it also sets the five `--reading-*` custom properties.

`setDarkMode(mode)` / `cycleDarkMode()`: light, dark, as the host; the preset is swapped via `toggleThemeMode()` from `themes.ts`.

Watcher: any change to `themePreset` or `readingBackground` → persist to localStorage → `apply()` → call `setTheme(isDark)` on the C# bridge to update the WinForms title bar.

**themes.ts** — theme apply logic and lookups. `applyTheme(preset)` sets the `data-theme-preset` attribute on `document.documentElement`, toggles the `.dark` class from the preset's `isDark`, writes all `--*-custom` UI vars and the `--reading-*` vars onto `documentElement.style`, and computes the derived vars `--accent-bg` / `--accent-bg-light` (from the accent color) and `--ui-reading-bg` (lighten/darken of the background). `toggleThemeMode(current)` computes the sibling preset as `` `${family}-${isDark ? 'light' : 'dark'}` ``. Also exports `getTheme`, `getAllThemes`, `getThemeFamilies`, and `isDarkTheme()` (reads the `.dark` class).

**Text brightness** — `textBrightness` in `themeStore` (0–100 %, default 100, stored with the theme, kept when the theme changes) dims the text of dark themes only: `dimThemeText()` in `themes.ts` mixes the text colors toward the background, never under a contrast of 4.5:1. Set by `features/settings/ThemeTextBrightnessSlider.vue`. PDF pages have their own filter and are not dimmed.

**ThemePicker.vue** — custom theme-selection dropdown (not a native `<select>`). Reads `themePreset` from `themeStore` via `storeToRefs`. Renders a grid: rows are theme families, columns are Light and Dark variants. Each cell shows a mini swatch (background, accent, text). Theme family/variant data is grouped from `themes.json` at component initialization. The dropdown is teleported to `<body>` with `position: fixed` and opens up or down based on available space (max-height 320px). Uses `useDropdownClose` with `ignore: [boxRef]`; the toggle is handled manually by checking `isOpen` in the `toggle()` function rather than passing a `toggleButton` option.

**ThemeToggle.vue** — three-state button in the title bar (light, dark, as the host), showing the state it is in (`darkModeLook.ts`). Calls `themeStore.cycleDarkMode()`. Also used in the calendar widget's header (a widget window has no title bar). The `Ctrl+Shift+L` keyboard shortcut in `AppTitleBar.vue` calls the same method; the calendar page listens for it in its own widget window.

**themeTypes.ts** — TypeScript types for theme presets and theme objects. Import types from here.

**themeColorUtils.ts** — color manipulation utilities (`lighten`, `darken`, `hexToRgb`, `hexToRgbObj`) used by the apply logic and PDF filter math.

**themes.json** — built-in theme preset definitions: 106 presets across 53 families, each family with a `-light` and a `-dark` variant (e.g. `default-light`/`default-dark`, `vscode-light`/`vscode-dark`). Each preset is `{ name, family, isDark, reading: ThemeColors, ui: ThemeColors, pdfFilter? }` — every theme carries two color sets, `ui` for the app chrome and `reading` for the book text area. `ThemeColors` (see `themeTypes.ts`) is `bgPrimary`, `bgSecondary`, `bgTertiary?`, `textPrimary`, `textSecondary`, `borderColor`, `accentColor`, `hoverBg`, `activeBg`. Preset values win over the hardcoded fallbacks in `theme.css` at runtime. Add new built-in themes here. The app default preset is `default-light` (set in `themeStore`).

## Dark Mode Toggle Flow

`ThemeToggle.vue` (or `Ctrl+Shift+L` in `AppTitleBar.vue`) → `themeStore.cycleDarkMode()` → `toggleThemeMode(chosenPreset)` in `themes.ts` → swaps the preset (e.g. `'vscode-dark'` ↔ `'vscode-light'`) → the watcher in `themeStore` fires → `apply()` sets `--*-custom` properties on `:root` and adds/removes the `.dark` class on `document.documentElement` → CSS variables cascade throughout the app → `setTheme(isDark)` notifies C# to update the WinForms title bar (applied host-side via DarkNet in `AppViewerTheme.cs`).

There is no internal event bus for theme changes — propagation inside the app is purely the CSS-variable cascade off `document.documentElement`.
