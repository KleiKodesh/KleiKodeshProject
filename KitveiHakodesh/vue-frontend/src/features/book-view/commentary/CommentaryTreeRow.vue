<script setup lang="ts">
import { displayCommentaryLabel } from './commentaryLabelDisplay'
import { computed, inject } from 'vue'
import { commentaryLiveBookIdsKey } from './commentaryLiveBooks'
import { IconChevronDown20Regular } from '@iconify-prerendered/vue-fluent'
import type { CommentaryTreeRow } from './commentaryTreeTypes'
import type { CommentaryVisibilityItem } from '../bookViewTypes'

type SectionRow = Extract<CommentaryTreeRow, { kind: 'section' }>

/**
 * One row of the commentary filter tree: a section / subsection, or a book. The panel
 * flattens the tree into these rows (only under expanded nodes) for its windowed list.
 */
const props = defineProps<{
  row: CommentaryTreeRow
  /** The keyboard highlight is on this row. */
  highlighted: boolean
}>()

const emit = defineEmits<{
  'toggle-book': [item: CommentaryVisibilityItem]
  'toggle-section': [row: SectionRow]
  'toggle-expanded': [row: SectionRow]
  'navigate': []
}>()

const liveBookIds = inject(commentaryLiveBookIdsKey, null)
const isAbsent = (bookId: number) => liveBookIds?.value != null && !liveBookIds.value.has(bookId)

// Depth is shown by type weight/size/colour rather than indentation, matching
// the FTS results filter. This tree is capped at two node levels by its
// builder (section -> subsection -> book leaves), so rungs 0-1 cover it.
const rung = computed(() => (props.row.kind === 'section' ? Math.min(props.row.depth, 1) : 0))

// A category with nothing on the selected line is greyed like an absent book.
const sectionAbsent = computed(() =>
  props.row.kind === 'section' && props.row.leaves.length > 0 && props.row.leaves.every((item) => isAbsent(item.bookId)),
)
</script>

<template>
  <div
    v-if="row.kind === 'section'"
    class="row section-row"
    :class="[row.state, { expanded: row.expanded, absent: sectionAbsent, 'nav-active': highlighted }]"
    :data-rung="rung"
  >
    <button class="expander" :class="{ open: row.expanded }" @click.stop="emit('toggle-expanded', row)">
      <span class="expander-icon"><IconChevronDown20Regular /></span>
    </button>
    <button class="section-title" @click="emit('navigate')">
      {{ displayCommentaryLabel(row.label) }}
    </button>
    <button class="checkbox-col" @click.stop="emit('toggle-section', row)">
      <span class="check-mark">&#10003;</span>
      <span class="dash-mark">&#8211;</span>
    </button>
  </div>
  <div
    v-else
    class="row book-row"
    :class="{ unchecked: !row.item.isChecked, absent: isAbsent(row.item.bookId), 'nav-active': highlighted }"
  >
    <button class="book-title" @click="emit('navigate')">
      {{ row.item.bookTitle }}
    </button>
    <button class="checkbox-col" @click="emit('toggle-book', row.item)">
      <span class="check-mark">&#10003;</span>
    </button>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  flex-direction: row-reverse;
  align-items: stretch;
  height: 26px;
  flex-shrink: 0;
  white-space: nowrap;
  color: var(--text-primary);
  --expanded-row-bg: color-mix(in srgb, var(--active-bg) 55%, transparent);
  --expanded-row-hover-bg: color-mix(in srgb, var(--active-bg) 65%, var(--hover-bg));
}

.section-row { font-size: 12px; font-weight: 600; }

/* ── Type ladder ───────────────────────────────────────────────────────────
   Depth reads from weight/size/colour, not indentation, so the title keeps the
   full panel width. Only 700/600/400 are used — the renderer snaps in-between
   weights (500-600 render alike, 650-700 alike), so size and colour carry the
   finer steps. Rungs differ on two axes at once (weight AND size AND colour
   here), and 11px is the floor. Books stay the lightest thing in the tree. */
.section-row[data-rung="0"] .section-title {
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--text-primary);
}
.section-row[data-rung="1"] .section-title {
  font-size: 11.5px;
  font-weight: 600;
  color: color-mix(in srgb, var(--text-primary) 36%, var(--text-secondary));
}

.section-row.expanded {
  background: var(--expanded-row-bg);
}

.section-row.expanded:hover {
  background: var(--expanded-row-hover-bg);
}

/* font-weight pinned, not inherited: books are the ladder's lightest rung. */
.book-row { font-size: 11px; font-weight: 400; color: var(--text-secondary); }
/* The keyboard highlight (CommentaryTreePanel's input + list navigation). */
.row.nav-active { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
/* No content on the selected line: slightly greyed, still clickable. */
.book-row.absent .book-title,
.section-row.absent .section-title { opacity: 0.38; }

/* ── Expander button (left side in RTL) ── */
.expander {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  flex-shrink: 0;
  align-self: stretch;
  color: var(--text-secondary);
  padding: 0;
  margin: 0;
  border-radius: 0;
}

.expander:hover  { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.expander:active { transform: none !important; }

.expander-icon {
  display: flex;
  transition: transform 200ms ease;
}

.expander.open .expander-icon { transform: rotate(180deg); }
.expander :deep(svg) { width: 12px; height: 12px; }

/* ── Title button (middle, clickable for navigation) ── */
.section-title,
.book-title {
  flex: 1;
  min-width: 0;
  text-align: start;
  padding-inline-end: 8px;
  padding-inline-start: 8px;
  color: inherit;
  background: none;
  border: none;
  cursor: pointer;
  font-size: inherit;
  font-weight: inherit;
  font-family: inherit;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border-radius: 0;
}

.section-title:hover,
.book-title:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}


/* ── Checkbox column (right side in RTL) ── */
.checkbox-col {
  width: 28px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--accent-color);
  padding: 0;
  margin: 0;
  background: none;
  border: none;
  cursor: pointer;
  border-radius: 0;
}

.checkbox-col:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}

.checkbox-col:active { transform: none !important; }

.check-mark { display: none; }
.dash-mark  { display: none; }

.section-row.checked .checkbox-col .check-mark { display: block; }
.section-row.indeterminate .checkbox-col .dash-mark  { display: block; }
.book-row:not(.unchecked) .checkbox-col .check-mark { display: block; }

:global(:root.dark) .row {
  --expanded-row-bg: var(--active-bg);
  --expanded-row-hover-bg: color-mix(in srgb, var(--active-bg) 70%, var(--hover-bg));
}
</style>
