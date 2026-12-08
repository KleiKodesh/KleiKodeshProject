# calendar-rs

The standalone Kitvei Hakodesh calendar: a small native Windows program (Win32 and GDI) that shows the month, zmanim and
the daily learning, without the main app. It is two files: a tiny launcher (`kleikodesh-calendar.exe`) and
`kleikodesh_calendar.dll` (the window, the Hebrew calendar, the zmanim and their data: one copy of the code), which the Kitvei Hakodesh
service loads too - the installer puts one copy in the install root. The only things it shares with the main app are the
daily-learning log (`לימוד יומי.csv`, in the folder the user picked) and the Windows reminders.

| Crate | What |
|---|---|
| `luach` | The Hebrew calendar: dates, holidays, parasha, omer, molad, Shabbat Mevarchim, fasts. A port of the parts of hebcal (`@hebcal/hdate`, `@hebcal/core`, GPL-2.0-or-later) the calendar widget uses, the daily-learning cycles of `@hebcal/learning` (BSD-2-Clause), plus the widget's own choices of what to show (`luach/src/day.rs`, `learning.rs`, after `vue-frontend/src/features/hebrew-calendar/useWeeklyView.ts`, `MonthlyView.vue`, `hebrewCalendarLearning.ts`), and the app's daily-learning list (`home_learning.rs`, after `features/home/homeDailyLearningItems.ts`: the labels and places the shared learning log is written with). |
| `learning-log` | The daily-learning log shared with the app (`לימוד יומי.csv`, its folder in the app's registry value `KitveiHakodesh\DailyLearning\LogFolder`): a port of Core's `DailyLearning/DailyLearningLog.cs` and `HebrewDates.cs`. |
| `reminders` | The calendar reminders shared with the app: Windows scheduled notifications under its id (`KleiKodesh.KitveiHakodesh`), no file of their own; a port of Core's `Reminders/WindowsReminders.cs`. On Windows, CI checks the notification XML against Core's own (`reminders/tests/fixtures/cs`). |
| `types` | What the library hands out (month cells, week rows, the day's zmanim, learning lines, the settings' pickers) as serde types, and the civil-date arithmetic: the one crate the program and the library both compile in. |
| `core` | The library (rlib): `model.rs` (ports of the widget's logic over `luach` and `kleikodesh-zmanim`) behind `api::call` (MessagePack in and out, maps with named fields). The methods (`month`, `week`, `day`, `learning`, `labels`, `hebrew_parts`, `from_hebrew`, `hebrew_months`, `year_label`, `place_picker`, `search_places`, `communities`, `opinions`, `toggle_opinion`, `disclaimer`) are listed in `core/src/api.rs`. `src/zman_labels.rs` (the app's he/hebrewCalendar.json labels; CI checks it) and `src/countries.rs` (Node's Intl country names) come from `core/gen-names.mjs`. |
| `dll` | `kleikodesh_calendar.dll`: `core` + `app` behind a C API: `kk_calendar_call(method, args, args_len, &answer_len)`, `kk_calendar_free(answer, answer_len)`, `kk_calendar_version()`, and `kk_calendar_run()` (the window). |
| `launcher` | `kleikodesh-calendar.exe`: the icon, version and manifest (`build.rs`), loads `kleikodesh_calendar.dll` from the folder above it (the install root), else its own folder, and calls `kk_calendar_run`; tells the user when the DLL is missing. |
| `app` | The window (rlib, plain Win32: GDI draws the window, the settings and reminders use Windows' own controls; `--shot <folder>` saves screenshots for CI): the month grid or the week view (candle lighting, havdalah, fasts, omer, molad), month and year pickers in the header, the picked day's zmanim (place, community and lines as in the app's zmanim settings) and daily learning (marks in the shared log, reviews), Windows reminders for the day. A click on a learning line opens it in Kitvei Hakodesh: `kitveihakodeshapp://daily-learning/<cycle>?date=YYYY-MM-DD` over the app's open-request pipe when it is running, else `כתבי הקודש.exe <link>` (beside the calendar or one folder up). Its own settings: `calendar-settings.json` beside the exe. It calls `core` in-process (`src/model.rs`); `src/ui/icons.rs` (the widget's Fluent icons, the Excel glyph and the Kitvei Hakodesh logo as SVG paths) from `app/gen-icons.mjs`. |

## Parity with the app

### The learning log

`learning-log/tests/fixtures/cs` builds Core's own `DailyLearningLog.cs` and `HebrewDates.cs` (nothing else
of Core) and runs `scenario.txt` (made by `gen-scenario.py`: marks, reviews, Excel / LibreOffice saves,
lock files, moves, Hebrew dates); `cargo test` runs the same steps through the Rust and compares every
answer and every byte of the file with `log-reference.txt`. CI re-makes that reference from the C# (so a
change in Core fails until the Rust follows), with every day of 1583-2239 for the dates.

```bash
cd KitveiHakodesh/calendar-rs/learning-log/tests/fixtures
python3 gen-scenario.py
dotnet run -c Release --project cs -- scenario.txt "$TMPDIR/lw" log-reference.txt
```

### The calendar

`luach/tests/fixtures/luach-gen.mjs` writes what the widget shows for each day, from hebcal itself; `cargo test`
checks every string against it. The committed `luach-reference.json` is a sample (every day of 5787,
every 211th day of 1800-2400); GitHub Actions (`.github/workflows/calendar-rs.yml`) checks every day of
1800-2400, in Israel and abroad, on Linux and Windows.

- The fixtures folder pins the hebcal versions of `vue-frontend/package-lock.json`; CI fails when they differ.
  After a hebcal update: bump `luach/tests/fixtures/package.json`, `npm install`, `node gen-he-po.mjs`,
  `node gen-learning-data.mjs`, `node luach-gen.mjs`, `cargo test`.
- `luach/src/he_po.rs` (hebcal's Hebrew strings) and `learning_data.rs` (the learning tables: mishnayot,
  Mishneh Torah, Kitzur, Chofetz Chaim, Shemirat HaLashon) are generated by `gen-he-po.mjs` and `gen-learning-data.mjs`; CI
  checks they are current.
- One deliberate difference: on Yom Kippur Katan the widget shows hebcal's fast-end time (with its own
  sunset, not the zmanim library's) where the day's name belongs; here the name is shown.
- Times are never taken from hebcal: candle lighting, havdalah and fast start / end come from
  kleikodesh-zmanim, as in the widget.

```bash
cd KitveiHakodesh/calendar-rs
cargo test
```
