/**
 * What an action of the notebook editor goes through, counted in the page: the calls to the service and the bytes they bring, the
 * blocks told as changed, the rows and pages drawn, the layout passes, the lists made whole. Counts, not times, so a run on any machine
 * says the same. The counting is laid around the browser's own functions and the page's parts from outside: the app holds none of it but
 * the hook that hands the parts over (FastDocViewPage.vue workParts).
 *
 * Counts:
 *   serviceCalls.<Op>, serviceBytes.<Op>  calls and reply bytes of each fastDocView operation
 *   toldCalls, toldBlocks    times the document told its views that blocks changed, and the blocks named (a changed block counts once each time)
 *   rowsDrawn                paragraphs whose HTML was put in (both views; the measuring copy is not among them)
 *   pagesBuilt               pages put into the document
 *   blocksMeasured           paragraphs put into the paginator's measuring copy
 *   layoutPasses             the paginator's passes
 *   pagedBlocksFetched, pagedBlocksDropped, pagedCacheWalks    the paginator's cache: blocks asked for, let go by an edit, times it was walked
 *   stripRows                page rows made again
 *   listItems                items of the number lists made (typed arrays of 256 items and more: weights, sums, sizes, note places)
 *   panelsRemade             contents panel lists made anew
 *   textsRead                text nodes read
 *   marksDrawn               highlight ranges put in (spelling, find)
 */
export function installWorkMeter() {
  if (window.__workMeter) return
  const counts = {}
  const meter = window.__workMeter = { counts, last: 0, inFlight: 0, lost: [] }
  const count = (name, n = 1) => { counts[name] = (counts[name] ?? 0) + n; meter.last = performance.now() }

  const send = window.fetch
  window.fetch = async function (input, init) {
    const op = /[?&]op=(fastDocView\w+)/.exec(typeof input === 'string' ? input : input?.url ?? '')?.[1]?.slice('fastDocView'.length)
    if (!op) return send.call(this, input, init)
    meter.inFlight++
    try {
      const reply = await send.call(this, input, init)
      count(`serviceCalls.${op}`)
      count(`serviceBytes.${op}`, (await reply.clone().arrayBuffer()).byteLength)
      return reply
    } finally { meter.inFlight-- }
  }

  // number lists made: by length or as a copy; a view over bytes already there makes nothing
  for (const name of ['Float64Array', 'Float32Array', 'Int32Array', 'Uint32Array']) {
    const counted = window[name] = new Proxy(window[name], {
      construct(target, args, made) {
        const list = Reflect.construct(target, args, made)
        if (list.length >= 256 && !(args[0] instanceof ArrayBuffer)) count('listItems', list.length)
        return list
      },
    })
    counted.prototype.constructor = counted      // slice, map and filter make theirs through it
  }

  const data = Object.getOwnPropertyDescriptor(CharacterData.prototype, 'data')
  Object.defineProperty(CharacterData.prototype, 'data', { ...data, get() { counts.textsRead = (counts.textsRead ?? 0) + 1; return data.get.call(this) } })
  if (window.Highlight) {
    const add = Highlight.prototype.add
    Highlight.prototype.add = function (range) { counts.marksDrawn = (counts.marksDrawn ?? 0) + 1; return add.call(this, range) }
  }

  const TEXT = '[data-fast-doc-view-text-root]', PAGE = '.paged-page', MEASURE = '.paged-measure', PANEL = '.fast-doc-view-toc-section .windowed-scroller'
  const all = (node, selector) => (node.matches(selector) ? 1 : 0) + node.querySelectorAll(selector).length
  new MutationObserver((changes) => {
    const drawn = new Set()
    for (const { target, addedNodes } of changes) {
      if (addedNodes.length === 0) continue
      const isMeasured = !!target.closest(MEASURE)
      if (!isMeasured && target.matches(TEXT)) drawn.add(target)
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue
        if (isMeasured) { const blocks = all(node, '.paged-block'); if (blocks) count('blocksMeasured', blocks); continue }
        if (node.matches(TEXT)) drawn.add(node)
        for (const one of node.querySelectorAll(TEXT)) drawn.add(one)
        const pages = all(node, PAGE), panels = all(node, PANEL)
        if (pages) count('pagesBuilt', pages)
        if (panels) count('panelsRemade', panels)
      }
    }
    if (drawn.size) count('rowsDrawn', drawn.size)
  }).observe(document.body, { childList: true, subtree: true })

  /** `made` runs around `part[name]`; a name that is gone is told (the check fails: a count that silently stays at 0 proves nothing). */
  const around = (part, name, made) => {
    const own = part?.[name]
    if (typeof own !== 'function') { meter.lost.push(name); return }
    part[name] = function (...args) { return made(() => own.apply(this, args), args, this) }
  }
  /** Lays the counting around the document shown now and its Pages view (each view, each document once). */
  meter.attach = () => {
    const { document: shown, paged } = window.__fastDocViewTest.workParts()
    if (!shown.__counted) {
      shown.__counted = true
      shown.onBlocksChanged((first, oldLast, newLast, _typedHere, _refetchOnly, changedBlocks) => {
        let blocks = Math.max(1, newLast - first + 1)
        if (changedBlocks) { blocks = 0; for (let i = 0; i < changedBlocks.length; i += 2) blocks += changedBlocks[i + 1] - changedBlocks[i] + 1 }
        count('toldCalls'); count('toldBlocks', blocks)
      })
    }
    if (!paged || paged.__counted) return
    paged.__counted = true
    around(paged.cache, 'fetch', (run, [, blocks]) => { count('pagedBlocksFetched', blocks); return run() })
    for (const name of ['splice', 'dropRange']) around(paged.cache, name, (run, _args, cache) => {
      const before = cache.entries.size
      const result = run()
      count('pagedCacheWalks')
      count('pagedBlocksDropped', Math.max(0, before - cache.entries.size))
      return result
    })
    around(paged, 'publishRows', (run) => { const result = run(); count('stripRows', paged.rowList.count); return result })
  }

  const passes = () => window.__fastDocViewTest.workParts().paged?.layout.passes ?? 0
  meter.start = () => {
    meter.attach()
    for (const name of Object.keys(counts)) delete counts[name]
    meter.passes = passes()
    meter.last = performance.now()
  }
  /** Nothing asked, drawn or laid out for `quiet` ms and the editor idle: the action is over, with what it does after a pause. */
  meter.isOver = (quiet) => {
    const pages = window.__fastDocViewTest.pagesState()
    if (meter.inFlight || window.__fastDocViewTest.state().editorIdle === false || (pages && (pages.dirtyBlocks > 0 || pages.hasLayoutWork))) meter.last = performance.now()
    return performance.now() - meter.last > quiet
  }
  meter.read = () => ({ ...counts, layoutPasses: passes() - meter.passes })
}
