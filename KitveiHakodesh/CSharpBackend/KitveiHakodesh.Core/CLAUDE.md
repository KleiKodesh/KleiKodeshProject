# KitveiHakodesh.Core - rules for this project

Full plan: `../MIGRATION-PLAN.md`. This is what binds *this* project.

## 1. NATIVE AOT (the service publishes AOT, all of Core goes through ILC)

- **No Dapper** - raw ADO (`CreateCommand` / `ExecuteReader`).
- No `Activator.CreateInstance`, `Type.GetType`, `Expression.Compile`, `MakeGenericType`,
  `Assembly.Load`, `dynamic`, `Emit`. Serialization source-generated only.
- Host-only code (Office Interop, Word COM) lives in `KitveiHakodeshLib/Common` (net48).
- Keep `IsAotCompatible` on.

## 2. MessagePack is the only wire format

Models carry `[MessagePackObject(keyAsPropertyName: true)]`, serialized directly by both
transports, no mapping layer. **Never decode MessagePack and re-encode as JSON** (or back).
JSON only where a human reads it (config, data files, logs).

## 3. Core knows nothing about its callers

- No service, `KitveiHakodeshLib`, transport, HTTP or WebView2 types.
- Files via `Common/AppFileLocator` only (no injection, no environment variables).
- No app UI; only native OS pickers (`LocalFiles/Native*Picker.cs`, owner HWND, `NativeDialogDpiScope`).
- Return data or throw; never swallow errors into `Debug.WriteLine`.
- Public surface is set by production callers, never by tests.

## 4. Logic in FtsLib, data in Core

FtsLib never opens `seforim.db`; Core never re-implements engine algorithms (search, ranking,
snippets, merging, index state). Trap: *engine algorithm + one corpus query* - the query is
Core's, the algorithm FtsLib's.

## 5. Layers (HARD RULE, user 2026-11-26)

Three kinds of file; nothing of one kind in a file of another:
1. **SQL strings: ONE file** `SeforimDb/SeforimDbSqlStrings.cs`. No inline SQL anywhere.
2. **SQL calls: ONE file** `SeforimDb/SeforimDbQueries.cs`. Connect, bind, run, read rows into
   plain data. No decisions (rules, grouping, ordering, caching, staleness, schema reasoning).
3. **Thinking files**: everything else; call (2), never hold SQL, a connection or a reader.

Flow: SQL strings -> SQL calls -> logic -> simple CLI-like API -> service (transport) -> UI.
The UI displays; it never builds queried data (grouping, ordering, joining) - that is Core's.

- **Goal:** Core = a CLI-shaped wrapper for seforim.db, all in `SeforimDb/`, knowing nothing of
  service or UI.
- **Public surface = a few simple commands** (`GetCommentaryList`, `GetBookSummaries`, ...):
  plain data in and out, the work done in one call.
- **Lists are windowed**: one command returns the THIN list (ids, order, counts); a separate
  batched command returns details for the rows the window asks for (`stores/bookSummaries.ts`).
- Derived data (tree order etc.) goes in the companion DB `seforim-db-companion.db` (schema
  `companion`), never DDL in seforim.db (it would move the schema version and rebuild indexes).
  The companion is for SMALL derived data with a big gain (user 2026-12-08): never a copy of a big
  table (e.g. the 7M-row link table as an index substitute).
- Small DBs (dictionary, HebrewBooks catalog) may keep SQL consts atop their queries file.
- **One strings file and one queries file PER DATABASE, never mixed** (user 2026-11-29): the seforim
  files hold only seforim.db SQL (its companion sidecar included). Other databases (dictionary,
  HebrewBooks catalog, user notes/annotations, local-files index) keep their own SQL files.
- Known violations to clean up: [LAYER-AUDIT.md](LAYER-AUDIT.md).

## 6. Naming

Any developer knows the file at a glance. Full subject (`SeforimDb`, not `Seforim`); conventional
words (`Models`, `Options`, `Factory`, `Provider`); no `*Service` suffix; split by JOB, not noun.

## 7. Target net10.0-windows only

No net48 leg (hosts reach Core through `KitveiHakodesh.ServiceClient`).
`InvariantGlobalization=true`: always pass `Ordinal`/`Invariant` to string compares.

## 8. One copy of everything

One `Dictionary.db`, one `HebrewBooksCatalog.db`, Content in Core's csproj only. A consumer
needing a copy is a delivery problem, not a copy to create.

## 9. Encoding

UTF-8 without BOM. Never PowerShell `Get-Content`/`Set-Content` on source (corrupts Hebrew).
