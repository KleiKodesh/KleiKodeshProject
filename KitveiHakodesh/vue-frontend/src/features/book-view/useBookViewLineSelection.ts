/**
 * Line selection state for the book view.
 *
 * Owns single-line selection and shift-click multi-select (range selection).
 * The anchor is set on each plain click; subsequent shift-clicks extend the
 * range from the anchor to the clicked line. A new plain click resets the anchor
 * and clears any existing range.
 *
 * Also derives selectedSectionLineIds — the ordered set of line IDs belonging to
 * the active TOC section. Manual multi-select takes priority over the TOC range.
 * selectedSectionLineRange is the same lines as an index range [fromIndex, toIndex).
 */
import { ref, computed, watch } from 'vue'
import type { LinesTable } from './lines/linesTable'
import { logged } from '@/utils/errorLog'

export function useBookViewLineSelection(
  lines: () => LinesTable,
  /** The section a heading line opens (the service's answer; null toIndex: to the end); null when no heading. */
  headingSection: (lineId: number) => Promise<{ fromIndex: number; toIndex: number | null } | null>,
  commentaryLineId: import('vue').Ref<number | null>,
  selectedLineId: import('vue').Ref<number | null>,
  /**
   * Fetches the IDS of the lines in [start, end) — no text. Lines load on demand, so a
   * range may have nothing yet; a section or a shift-click range needs ids only.
   */
  ensureLineIds: (start: number, end: number) => Promise<void>,
) {
  const manualSelectionAnchorLineId = ref<number | null>(null)
  const manualSelectionLineIds = ref<number[] | null>(null)
  // The index range manualSelectionLineIds was taken from.
  const manualSelectionRange = ref<{ fromIndex: number; toIndex: number } | null>(null)

  function clearManualSelection() {
    manualSelectionAnchorLineId.value = null
    manualSelectionLineIds.value = null
    manualSelectionRange.value = null
  }

  // The heading sections asked for so far (null: the line is no heading), and a version
  // the computeds below read so an answer that lands re-runs them.
  const headingSections = new Map<number, { fromIndex: number; toIndex: number | null } | null>()
  const headingSectionsAsked = new Set<number>()
  const headingSectionsVersion = ref(0)

  /**
   * The TOC section a heading line opens, as [fromIndex, toIndex); null when the line is no
   * heading - or while the service's answer is on its way (then the reader re-runs when it lands).
   */
  function headingSectionRange(lineId: number | null): { fromIndex: number; toIndex: number } | null {
    void headingSectionsVersion.value
    if (lineId == null || !lines().length) return null
    if (!headingSections.has(lineId)) {
      if (!headingSectionsAsked.has(lineId)) {
        headingSectionsAsked.add(lineId)
        void headingSection(lineId).then((section) => {
          if (headingSections.size >= 512) headingSections.delete(headingSections.keys().next().value!)
          headingSections.set(lineId, section)
          headingSectionsVersion.value++
        }, logged('useBookViewLineSelection: headingSection')).finally(() => headingSectionsAsked.delete(lineId))
      }
      return null
    }
    const section = headingSections.get(lineId)
    return section ? { fromIndex: section.fromIndex, toIndex: section.toIndex ?? lines().length } : null
  }

  /**
   * The ids of the lines in a section range. Lines load on demand (an unloaded line has
   * a negative id): until every line has its id this is null - the caller fetches the
   * ids - so useCommentary waits for the real ones.
   */
  function sectionLineIdsIn(range: { fromIndex: number; toIndex: number } | null): number[] | null {
    if (!range) return null
    const section = lines().idsIn(range.fromIndex, range.toIndex)
    if (!section.length || section.some((id) => id <= 0)) return null
    return section
  }

  /** The TOC section of the commentary line, as [fromIndex, toIndex); null when none. */
  const tocSectionRange = () => headingSectionRange(commentaryLineId.value)

  const selectedSectionLineIds = computed<number[] | null>(() => {
    // Manual multi-select takes priority over TOC-derived section range.
    if (manualSelectionLineIds.value != null) return manualSelectionLineIds.value
    return sectionLineIdsIn(tocSectionRange())
  })

  /**
   * The selection as one [fromIndex, toIndex) range, when it is one: a TOC section, or a
   * shift-click range. Known AT ONCE from the TOC - it does not wait for the section's
   * line ids, so the commentary loads the whole section in one go (by range) instead of
   * first the single line and then the section.
   */
  const selectedSectionLineRange = computed<{ fromIndex: number; toIndex: number } | null>(() =>
    manualSelectionLineIds.value != null ? manualSelectionRange.value : tocSectionRange(),
  )

  // The section's line ids, fetched (ids only) when a TOC section is selected.
  watch(
    () => {
      // Nothing to fetch into before the line table is sized; reading its length here
      // makes the watcher fire again when it arrives (restore can set the line first).
      if (!lines().length || manualSelectionLineIds.value != null) return null
      const range = tocSectionRange()
      return range ? ([range.fromIndex, range.toIndex] as const) : null
    },
    (range) => {
      if (range) void ensureLineIds(range[0], range[1]).catch(logged('useBookViewLineSelection: ensureLineIds'))
    },
  )

  /** Returns false when the click changed nothing (plain re-click on the selected line). */
  function onLineSelected(lineId: number, isShiftClick: boolean): boolean {
    // Plain click on the already-selected line is a no-op — but still set the
    // anchor, because selection can arrive here without a prior click (scroll
    // sync, session restore, commentary navigation) and a later shift-click
    // must range from this line.
    if (
      !isShiftClick &&
      manualSelectionLineIds.value == null &&
      selectedLineId.value === lineId &&
      commentaryLineId.value === lineId
    ) {
      manualSelectionAnchorLineId.value = lineId
      return false
    }

    if (isShiftClick && manualSelectionAnchorLineId.value != null) {
      const anchorId = manualSelectionAnchorLineId.value
      const anchorIndex = lines().indexOfId(anchorId)
      const clickedIndex = lines().indexOfId(lineId)
      if (anchorIndex != null && clickedIndex != null) {
        const fromIndex = Math.min(anchorIndex, clickedIndex)
        const toIndex = Math.max(anchorIndex, clickedIndex)
        const applyRange = () => {
          const rangeIds = lines().idsIn(fromIndex, toIndex + 1).filter((id) => id > 0)
          if (!rangeIds.length) return
          manualSelectionLineIds.value = rangeIds
          manualSelectionRange.value = { fromIndex, toIndex: toIndex + 1 }
          // commentaryLineId drives which line commentary loads for — keep the anchor
          // so the first load always comes from the anchor end of the range.
          commentaryLineId.value = anchorId
          selectedLineId.value = lineId
        }
        // The lines between the two ends may never have been scrolled through: their
        // ids (only) are fetched first.
        const complete = lines().idsIn(fromIndex, toIndex + 1).every((id) => id > 0)
        if (complete) applyRange()
        else void ensureLineIds(fromIndex, toIndex + 1).then(applyRange, () => {})
        return true
      }
    }

    // Plain click — reset anchor and clear any existing range selection.
    clearManualSelection()
    manualSelectionAnchorLineId.value = lineId
    selectedLineId.value = lineId
    commentaryLineId.value = lineId
    return true
  }

  return {
    manualSelectionAnchorLineId,
    manualSelectionLineIds,
    selectedSectionLineIds,
    selectedSectionLineRange,
    clearManualSelection,
    onLineSelected,
    headingSectionRange,
    sectionLineIdsIn,
  }
}
