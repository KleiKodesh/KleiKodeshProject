# dictionary/

Dictionary widget (features/widgets): opens in a floating window, not a tab. Queries two databases: `public/dictionary/KitveiHakodesh_dictionary.db` for the dictionary, and the main seforim DB for מצודת ציון, מלבי"ם באור המילות, and מחברת מנחם.

## Files

`DictionaryPage.vue` — page shell. Search input via `TopSearchBar`, debounces the query, calls `dictLookup` (one service call), passes `WordPageData` to `DictionaryWordPage`. Shows the spelling suggestions Core returns when no exact match is found. Manages zoom state via `useZoomHandler` — zoom is stored globally in `settingsStore.dictionaryZoom` (persisted to localStorage) and passed as `fontPx` to `DictionaryWordPage`.

`DictionaryWordPage.vue` — renders a looked-up word. Three sections stacked vertically:
- מחברת מנחם results (scrollable, capped height) — shown directly under the title
- Definitions — all sources merged into one grouped list, grouped by word form (nikud if present, else plain headword)
- קשורים — synonyms, related links, spelling variants

Source labels for מצודת ציון and מלבי"ם are links — a plain click opens the source book in a new tab at the matched line. מחברת מנחם (and the other special-source) entries open the same way from their label.

`dictionaryCache.ts` — LRU-disk-cached dictionary lookups (100 headwords). Stores full `WordPageData` per headword in `app-dict-cache` IDB. Repeated lookups of the same word skip all DB queries.

`dictionaryTypes.ts` — TypeScript types for the dictionary feature: `WordPageData` interface with headword, senses, radak, metzudat, malbim, menchem, aruch, links, synonyms, variants, and suggestion arrays.

## Data flow

The whole lookup is Core's (`CSharpBackend/KitveiHakodesh.Core/Dictionary/DictionaryWordLookup.cs`); the page sends the word once (`dictLookup`) and shows the answer. Word's thesaurus (desktop app only, `getWordSynonyms` in `bridge.ts`) adds synonyms on an exact hit.

- The dictionary, מצודת ציון and מלבי"ם go through shared tiers, exact → prefix → contains: the first tier where any of them answers is shown.
- מחברת מנחם, ספר הערוך and מיקרופדיה are exact-only and always asked (`DictionaryReferenceWorks.cs` parses their lines from seforim.db).
- Senses with `source_id = 7` (רד"ק) come back as `radak` and are shown with the seforim sources.
- Related words (synonyms, links, variants) only on an exact hit.

## DB Schema (dictionary DB)

`source_kind(id, name)` — 7 sources including רד"ק (id=7).

`link_kind(id, name, explanation)` — נרדף | כתיב | ראו_גם | ניגוד | נגזרת.

`word(id, headword UNIQUE)` — one row per distinct headword.

`sense(id, word_id → word, nikud, text, source_id → source_kind)` — all definitions and abbreviations; multiple rows per word, one per source.

`link(word_id → word, target_id → word, kind_id → link_kind)` — composite PK on all three columns.

## Reference works in seforim.db

The dictionary DB indexes their headwords as (book title, lineIndex) pointers; Core resolves titles to book ids (never hardcoded) and reads the pointed lines in one query. Each entry carries `bookId`, `lineId` and `lineIndex` for click navigation.

## Lookup scenarios

**Exact match** - `isExact: true`; related words are included. No suggestions.

**Prefix / contains match** - `isExact: false`; results shown as-is.

**No results** - the no-results bar shows `suggestions`: first the כתיב מלא forms that exist as headwords (`DictionaryKetivExpander.cs`: ו / י inserted between the stem's consonants, up to 40 forms checked in one query), else up to 8 headwords nearest by edit distance among those sharing the first 2-3 letters.

## Query layer

`src/webview-host/dictionaryDb.ts` - `dictLookup` (the page) and `dictAbbrevSenses` (the book-view abbreviation tooltip). No logic: Core does the work.

## Rebuild

`Misc/scripts/dictionary/import_radak_definitions.py` — imports clean definitions from ספר השרשים לרד"ק. Re-runnable.

`import/AddOtzariaAcronymsToDictionary.py` in the KitveiHakodeshDictionary repo (see `CSharpBackend/KitveiHakodesh.Core/Dictionary/README.md`) — imports ראשי תיבות from the Otzaria app's `Acronyms.json` asset as source `אוצריא - ראשי תיבות`, deduped against the existing ראשי תיבות sources. Re-runnable.
`Misc/scripts/dictionary/import_radak_roots.py` — imports 2,048 roots into a standalone `root_form` table (not used by the app directly).
