# toc

Table of Contents display and navigation for the book view. Handles TOC tree rendering, search, and scroll tracking.

## Components

**BookViewTocTree.vue** - main TOC panel component. Renders the primary TOC and alternate TOC structures in a split pane. Handles TOC search and section selection.

**BookViewTocTreeSection.vue** - individual TOC section renderer. Displays a hierarchical tree of TOC entries with search filtering and click navigation.

## Composables

**useBookViewToc.ts** - loads TOC entries and alternate structures for a book. Builds an entry-id-to-breadcrumb path map. Use `getActiveTocEntry` and `getTocPath` rather than computing paths manually.

## Utilities

**titleRoot.ts** - what the TOC's root adds to the book's title (nothing: the root is left out); the service's paths use the same rule (`SeforimDbTitleRoot.cs`), and `titleRoot.cases.json` tests both.

**tocSearchUtils.ts** - generic segment-aware search tree for hierarchical node lists. `SegmentSearchTree` matches query words as an ordered subsequence across ancestor path segments. Re-exports `SegmentSearchTree` as `SearchableTree` for backward compatibility.

## Imports

Import from this subfolder:

```typescript
import BookViewTocTree from './toc/BookViewTocTree.vue'
import { useToc } from './toc/useBookViewToc'
import { SearchableTree } from './toc/tocSearchUtils'
```
