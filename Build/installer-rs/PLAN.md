# New installer — Rust (plan)

> The window was first built with Slint; it is now plain Win32 + GDI (`src/ui/`), laid out with
> Slint's own layout rules so it looks the same, at a fraction of the exe size.

Designed from scratch. Nothing is copied from the WPF installer or the NSIS script.
They are kept only as a list of requirements (what happens on disk and in the registry),
never as code or UI to port.

## Goals
- One native exe (`KleiKodeshSetup.exe`). No .NET, no NSIS, no runtime of any kind.
- Per-user install. Never elevate.
- Products the user can pick, in any combination:
  1. **Klei Kodesh Word add-in** (VSTO). Includes Kitvei Hakodesh inside Word.
  2. **Kitvei Hakodesh as a separate app**: standalone window, Start-menu shortcut and file associations.
     It can be installed with the add-in, or alone.
  3. **Hebrew Typing Tutor**: offline local copy with its own shortcut.
- The same exe handles install, modify (add or remove a product), repair, update and uninstall.
- Looks like Kitvei Hakodesh: same palette tokens (`--accent-color` #7333ff / #a57bff dark,
  `--bg-primary`, `--bg-secondary`), light and dark following Windows, RTL Hebrew first, English as the second locale.

## Why this removes NSIS
NSIS does three jobs today: it extracts the payload, checks prerequisites and registers the uninstaller.
The Rust exe takes over all three:
- **Payload.** A solid compressed archive (zstd or lzma) is appended to the exe or embedded as a resource,
  and streamed straight to the target folder. It is never fully unpacked to %TEMP% first.
- **Prereqs.** Read the registry directly: .NET Framework 4.8 release key, VSTO runtime and WebView2 Evergreen.
  Windows 10 or later only: on older Windows with nothing installed setup shows "requires Windows 10 or later"
  before it writes anything and stops; with anything installed it opens on the Manage screen and only Uninstall
  works. On Windows 7 setup.exe itself most likely does not start at all (the Rust standard library targets
  Windows 10; not checked on Windows 7), so no message is shown there.
  A missing piece is installed silently, per user where the vendor allows it.
- **Uninstall.** The exe copies itself into the install folder and writes
  `HKCU\...\Uninstall\KleiKodesh` with `UninstallString = "<self> --uninstall"`.

## Architecture
```
installer-rs/
  Cargo.toml                 windows-rs, xz2, serde
  images/                    logos (embedded; the svg files are the source of ui/art.rs)
  src/ui/                    the window: Win32 + GDI, no logic beyond the screens
  src/
    main.rs                  CLI args → mode (install/manage/uninstall/silent update)
    products/                one module per product, all with the same trait:
      word_addin.rs            detect · install · remove · repair
      kitvei_app.rs
      typing_tutor.rs
    payload.rs               read embedded archive, per-product sections, hash check
    prereqs.rs               .NET 4.8 / VSTO / WebView2 checks + silent bootstrap
    running_apps.rs          detect and close Word / KH service / KH app before file swaps
    registry.rs              HKCU only: add-in keys, uninstall entry, file associations
    shortcuts.rs             Start menu / desktop (IShellLink via windows-rs)
    plan.rs                  the selected products turn into an ordered step list; progress comes from steps
  build.rs                   embeds icon, manifest (asInvoker, PerMonitorV2, UTF-8)
```
Key rules:
- **One step list.** The UI only shows what the plan produces. The same plan runs silently for `--update`.
- **Per-product payload sections.** Selecting fewer products extracts less. Updates can skip unchanged sections (hash compare).
- **Transactional.** Every step has an undo. A failure rolls back to the previous working install.
- **Logs** go to a file beside the app (install folder), never elsewhere.

## Screens
The agreed design is the page in `Build/installer-mockup` (`node serve.js`); the window is `src/ui/pages.rs`.
Every screen is a title, a list of flat rows and a bottom bar. Light or dark follows Windows until the moon button is pressed.

First install, in this order:
1. **Parts**: the four parts with a tick each. Without Word the add-in row is greyed and says why.
2. **A Microsoft component is missing** (only then): .NET Framework 4.8 or the VSTO runtime, before anything is written.
3. **Progress**: one bar and the current step. Word being open is asked about here.
4. **Library** (only with Kitvei Hakodesh): a library already on this computer (Otzaria, Zayit, Pardes), a download, or a file.
   The size is read from the server. The download is done by the Kitvei service in the background; the catalog page shows it.
5. **Options**: saved only on Finish (`Action::SaveOptions`). The allowed sites have a page of their own.
6. **Done**: a row that opens each installed part.

Installed already: **Update** (what is new, parts, options, clean install) or **Change** (parts, options, repair, remove) opens the
same pages. **Remove** offers the indexes and folders that stand outside the install folder, each with its path.

`src/ui/scenes.rs` + `--shot` make a picture of every screen.

## Build and CI
- `cargo build --release --target x86_64-pc-windows-msvc`, static CRT (`+crt-static`), one exe.
- `release.yml`: build the payloads (VSTO, KH app, service AOT, tutor `dist`) → pack the sections → append them to the exe → sign → upload.
  The NSIS step and the WPF installer csproj go away once the new installer is at parity.
- The existing self-update flow switches to `KleiKodeshSetup.exe --update --silent`.

## Phases
1. Skeleton: Slint window with the KH theme, RTL, light/dark, all screens on fake data.
2. Payload format + packer (a Rust bin run in CI) + streaming extraction.
3. Typing tutor product (simplest, end to end).
4. Kitvei Hakodesh standalone app product.
5. Word add-in product (prereqs, VSTO registration, close Word, service handling).
6. Manage / repair / uninstall / silent update.
7. Switch CI to the new installer. Retire NSIS and the WPF installer.

## Decisions (2026-11-18)
- **Typing tutor host:** its own app window, with no extra exe. The single-file `dist/index.html` is copied next to the app, and a shortcut runs `msedge --app=file:///…/index.html`, so it works offline. Edge's silent PWA install needs admin policy, so it is not used.
- **Existing installs:** the new installer takes over the current `HKCU\...\Uninstall\KleiKodesh` entry by overwriting it in place. There is no migration code for persisted data.
- **Signing:** keep the current self-signed certificate flow (`Update-SigningCertificate`). It signs the setup exe and the tutor exe.
