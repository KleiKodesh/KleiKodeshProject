/**
 * `--work-count` scenario of the hosted rig: "a small change costs a small change" (root CLAUDE.md). Each ordinary action is made on a
 * document of 1,000 paragraphs and on one of 50,000, in the continuous and the Pages view, and what the page went through is counted
 * (work-count-meter.mjs). A count that is higher on the long document grows with it: the check fails. So does a count over its ceiling
 * (CEILINGS: work that is the same on both, and still more than the change).
 *
 * Today's failures stand in work-count-known.json with their row in the audit (P<n>: the page's, audit-overwork-page.md; K1: the blocks
 * after an Enter read again). The list only gets shorter: a line that no longer fails fails the run until it is taken out.
 *
 *   WORK <view> <action> <count> small=<n> big=<n> [row] OK | KNOWN | GROWS | OVER | FIXED
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeDocxParts } from './notebook-scenario.mjs'
import { installWorkMeter } from './work-count-meter.mjs'

const SIZES = { small: 1_000, big: 50_000 }
/** What a count may be more on the long document: a tenth, and this many. */
const ALLOWANCE = { serviceCalls: 2, serviceBytes: 4_000, toldCalls: 1, toldBlocks: 5, rowsDrawn: 10, pagesBuilt: 3, blocksMeasured: 60, layoutPasses: 3,
  pagedBlocksFetched: 60, pagedBlocksDropped: 60, pagedCacheWalks: 2, stripRows: 10, listItems: 1_000, panelsRemade: 0, textsRead: 400, marksDrawn: 20 }
/** The most an action may take on any document: [action, view or *, count, most]. */
const CEILINGS = [
  ['letter', '*', 'toldCalls', 1], ['enter', '*', 'toldCalls', 1], ['join', '*', 'toldCalls', 1],
  ['letter', 'flow', 'rowsDrawn', 1], ['enter', 'flow', 'rowsDrawn', 3], ['join', 'flow', 'rowsDrawn', 3],
  ['enter', 'pages', 'pagesBuilt', 2], ['join', 'pages', 'pagesBuilt', 2],
  ['letter', '*', 'panelsRemade', 0], ['enter', '*', 'panelsRemade', 0], ['save', '*', 'panelsRemade', 0],
  ['save', '*', 'rowsDrawn', 0], ['save', '*', 'toldCalls', 0], ['styleRename', '*', 'toldCalls', 0], ['styleRename', '*', 'rowsDrawn', 0],
  ['replaceAll', 'pages', 'pagedCacheWalks', 2],
]

const LINES = 5, TABLE_AT = 6, LIST_AT = 7, WORD = 'sample', RARE = 'rarely'
const textOf = (i) => `שורה ${String(i).padStart(5, '0')} של טקסט רגיל ${WORD} text לבדיקה${i % 10 === 5 ? ` ${RARE}` : ''}`
const middleOf = (paragraphs) => paragraphs / 2 + 1

/** Headings, notes and rare words stand as thick in both documents, so what follows the document follows its length. */
function writeDocument(file, scratch, paragraphs) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const base = middleOf(paragraphs)
  let notes = 0
  const paragraph = (properties, text, isNoted = false) => `<w:p><w:pPr>${properties}<w:bidi/></w:pPr><w:r><w:t>${text}</w:t></w:r>${isNoted ? `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${++notes}"/></w:r>` : ''}</w:p>`
  const row = `<w:tr>${'<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>cell</w:t></w:r></w:p></w:tc>'.repeat(3)}</w:tr>`
  const table = `<w:tbl><w:tblPr><w:bidiVisual/><w:tblW w:w="9000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="3000"/>'.repeat(3)}</w:tblGrid>${row.repeat(3)}</w:tbl>`
  const body = Array.from({ length: paragraphs }, (_, i) => {
    const at = i - base
    if (at >= 0 && at < LINES) return paragraph('<w:pStyle w:val="Own1"/>', textOf(i))
    if (at === TABLE_AT) return table
    if (at >= LIST_AT && at < LIST_AT + 3) return paragraph('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', textOf(i))
    if (i % 50 === 20) return paragraph('<w:pStyle w:val="Heading1"/>', `כותרת ${i}`)
    return paragraph('', textOf(i), i % 25 === 12)
  }).join('')
  const levels = [0, 1, 2].map((level) => `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${level + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('')
  const names = ['document', 'styles', 'numbering', 'footnotes']
  const part = (name) => `<Override PartName="/word/${name}.xml" ContentType="${type}.${name === 'document' ? 'document.main' : name}+xml"/>`
  const note = (id, kind, content) => `<w:footnote ${kind}w:id="${id}"><w:p><w:r>${content}</w:r></w:p></w:footnote>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${names.map(part).join('')}</Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.slice(1).map((name, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/${name}" Target="${name}.xml"/>`).join('')}</Relationships>`,
    'word/styles.xml': `${head}<w:styles ${w}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style><w:style w:type="paragraph" w:customStyle="1" w:styleId="Own1"><w:name w:val="Own 1"/><w:basedOn w:val="Normal"/><w:qFormat/></w:style></w:styles>`,
    'word/numbering.xml': `${head}<w:numbering ${w}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${levels}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    'word/footnotes.xml': `${head}<w:footnotes ${w}>${note(-1, 'w:type="separator" ', '<w:separator/>')}${note(0, 'w:type="continuationSeparator" ', '<w:continuationSeparator/>')}${Array.from({ length: notes }, (_, i) => note(i + 1, '', `<w:t>הערה ${String(i + 1).padStart(5, '0')}</w:t>`)).join('')}</w:footnotes>`,
    'word/document.xml': `${head}<w:document ${w}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }, scratch)
}

/** In our page: the selection put where an action starts. */
function installHands() {
  const rows = () => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].filter((text) => !text.closest('.paged-measure') && text.offsetParent !== null)
    .map((text) => { const row = text.closest('[data-index], .paged-block[data-block]'); return row && { text, index: Number(row.dataset.index ?? row.dataset.block) } }).filter(Boolean)
  const textOf = (index) => rows().find((row) => row.index === index)?.text
  const place = (element, offset) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let last = null
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement.closest('[contenteditable="false"]')) continue
      last = node
      if (offset <= node.length) return [node, offset]
      offset -= node.length
    }
    return last ? [last, last.length] : [element, 0]
  }
  window.__workHands = {
    isDrawn: (index) => !!textOf(index),
    bringUp: (index) => textOf(index)?.scrollIntoView({ block: 'center' }),
    /** A caret, or a selection from [block, offset, cell?] to `to`; offset 'mark': right after the block's note mark; Infinity: its end. */
    select(from, to = from) {
      const of = ([block, offset, cell]) => {
        const text = textOf(block)
        if (!text) throw new Error(`block ${block} is not drawn`)
        if (offset === 'mark') { const mark = text.querySelector('.note-reference'); return [mark.parentNode, [...mark.parentNode.childNodes].indexOf(mark) + 1] }
        return place(cell === undefined ? text : text.querySelectorAll('td')[cell], offset === 'end' ? Infinity : offset)
      }
      document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])').focus({ preventScroll: true })
      getSelection().setBaseAndExtent(...of(from), ...of(to))
    },
  }
}

export async function runWorkCount({ page, check, waitFor, root, log }) {
  const knownFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'work-count-known.json')
  const known = JSON.parse(fs.readFileSync(knownFile, 'utf8')).map((line) => ({ ...line, failed: 0, passed: [] }))
  // WORK_COUNT_ONLY=<regular expression>: while working on one action, only "<view> <action>" it matches (the known list is then not judged for the rest)
  const only = process.env.WORK_COUNT_ONLY ? new RegExp(process.env.WORK_COUNT_ONLY) : null
  const scratch = path.join(root, 'work-count-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  let made = 0, asked = 0
  const counted = {}      // '<view> <action>' -> { small: counts, big: counts }
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await page.evaluate(installWorkMeter)
  await page.evaluate(installHands)

  const over = (what, quiet = 1_500, timeout = 300_000) => waitFor(`${what} over`, () => page.evaluate((ms) => window.__workMeter.isOver(ms), quiet), timeout)
  const scrollTo = async (block) => {
    const isDrawn = () => page.evaluate((b) => window.__workHands.isDrawn(b), block)
    for (let i = 0; i < 5; i++) {
      await page.evaluate((b) => { void window.__fastDocViewTest.scrollToBlock(b) }, block)
      if (await waitFor(`block ${block} drawn`, isDrawn, 5_000).then(() => true, () => false)) break
    }
    await page.evaluate((b) => window.__workHands.bringUp(b), block)
    await page.waitForTimeout(300)
    await waitFor(`block ${block} drawn`, isDrawn, 15_000)
  }

  for (const [size, paragraphs] of Object.entries(SIZES)) {
    const file = path.join(root, `work-count-${size}.docx`)
    let opened = false
    await check(`work count: the ${paragraphs}-paragraph document open for editing`, async () => {
      writeDocument(file, scratch, paragraphs)
      await page.evaluate((p) => {
        const name = p.split(/[\\/]/).pop()
        window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
      }, file)
      await waitFor('the text', async () => ((await state())?.blockCount ?? 0) > 0, 90_000)
      await waitFor('the index', async () => { const now = await state(); return now.isIndexComplete && now.blockCount >= paragraphs }, 120_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
      await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
      // the contents panel open: what an edit does to it is counted too
      const contents = page.locator('.fast-doc-view-toc-section:visible').first()
      if (!await contents.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await page.locator('[data-test="ribbon-toc"]:visible').first().click()
      await contents.waitFor({ timeout: 15_000 })
      opened = true
      return `${(await state()).blockCount} blocks, ${(await state()).headingCount} headings, ${(await state()).footnoteCount} notes`
    }, 300_000)
    if (!opened) continue

    for (const view of ['flow', 'pages']) {
      const base = middleOf(paragraphs)
      let isReady = false
      await check(`work count: the ${view} view of ${paragraphs} paragraphs`, async () => {
        await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), view === 'pages')
        await waitFor(`the ${view} view`, async () => page.evaluate((on) => ((window.__fastDocViewTest.pagesState()?.mountedPages ?? 0) > 0) === on, view === 'pages'), 60_000)
        await page.evaluate(() => window.__workMeter.start())
        await over('the layout')
        await scrollTo(base)
        isReady = true
        const lost = await page.evaluate(() => window.__workMeter.lost)
        if (lost.length) throw new Error(`the paginator has no ${lost.join(', ')} any more: work-count-meter.mjs counts nothing there`)
        return `laid out, block ${base} shown`
      }, 420_000)
      if (!isReady) continue

      /** The action counted, from the press to the quiet after it. `places`: the selection it starts from. */
      const act = async (name, places, press) => {
        if (only && !only.test(`${view} ${name}`)) return
        asked++
        await check(`work count: ${view} ${name}, ${paragraphs} paragraphs`, async () => {
          if (places) { await scrollTo(places[0][0]); await page.evaluate((all) => window.__workHands.select(...all), places) }
          await over('what came before', 1_200)
          await page.evaluate(() => window.__workMeter.start())
          await press()
          await page.waitForTimeout(250)
          const isLate = await over(name, 1_500, 240_000).then(() => null, (error) => error)
          const counts = await page.evaluate(() => window.__workMeter.read());
          (counted[`${view} ${name}`] ??= {})[size] = counts
          if (isLate) throw new Error(`${isLate.message}; so far ${JSON.stringify(counts)}`)
          made++
          return JSON.stringify(counts)
        }, 700_000)
      }
      const key = (name) => () => page.keyboard.press(name)
      const focus = () => page.evaluate(() => document.querySelector('[contenteditable="true"]:has([data-fast-doc-view-text-root])').focus({ preventScroll: true }))
      const undo = (name) => act(name, null, async () => { await focus(); await page.keyboard.press('Control+z') })
      const part = (run) => () => page.evaluate(run)

      await act('letter', [[base, 8]], key('q'))
      await undo('undoLetter')
      await act('enter', [[base + 1, 8]], key('Enter'))
      await undo('undoEnter')
      await act('redoEnter', null, key('Control+y'))
      await undo('undoEnterAgain')
      await act('join', [[base + 2, 0]], key('Backspace'))
      await undo('undoJoin')
      await act('tableLetter', [[base + TABLE_AT, 2, 4]], key('q'))
      await act('listLevel', [[base + LIST_AT + 1, 'end']], key('Control+m'))
      await undo('undoListLevel')
      await act('bold', [[base, 0], [base + LINES - 1, 'end']], part(() => { const { editor } = window.__fastDocViewTest.workParts(); editor.applyRunFormat(editor.captureFormatTarget(), { bold: true }) }))
      await act('noteInsert', [[base + 3, 'end']], async () => { await page.keyboard.press('Control+Alt+f'); await page.waitForTimeout(1_500); await page.keyboard.press('Escape') })
      await act('noteDelete', [[base + 3, 'mark']], key('Backspace'))
      await act('styleRename', null, part(() => window.__fastDocViewTest.workParts().editor.changeOwnStyle(null, 'Own1', `Own ${Date.now()}`)))
      await act('styleChange', [[base, 0], [base, 5]], part(() => { const { editor } = window.__fastDocViewTest.workParts(); editor.updateParagraphStyle(editor.captureFormatTarget(), 'Own1', { format: { italic: true }, clear: false }) }))
      await act('save', null, part(() => window.__fastDocViewTest.workParts().save()))
      await act('replaceAll', [[base, 0]], async () => {
        await page.keyboard.press('Control+h')
        await page.locator('.fast-doc-view-main [data-test="find-input"]').first().fill(RARE)
        await page.locator('.fast-doc-view-main [data-test="replace-input"]').first().fill('seldom')
        await waitFor('the matches', async () => { const { search } = await state(); return search.resultsQuery === RARE && !search.isSearching && search.matchCount > 0 }, 60_000)
        await over('the search', 700)
        await page.evaluate(() => window.__workMeter.start())
        await page.locator('.fast-doc-view-main [data-test="replace-input"]').first().press('Control+Alt+Enter')
      })
      await page.locator('[data-test="find-close"]').first().click().catch(() => {})
      await undo('undoReplaceAll')      // (for the next view; it follows its matches, and is not judged)
    }
  }

  await check('work count: nothing grows with the document but what is known', async () => {
    const faults = []
    log(`CASES made ${made} of ${asked}`)
    if (made < asked || made === 0) faults.push(`only ${made} of ${asked} actions were counted to their end`)
    for (const [action, { small, big }] of Object.entries(counted)) {
      if (!small || !big) { faults.push(`${action}: counted on one document only`); continue }
      const [view, name] = action.split(' ')
      const followsItsMatches = /replaceAll/i.test(name)      // it changes a block in ten: only its ceilings are judged
      for (const count of [...new Set([...Object.keys(small), ...Object.keys(big)])].sort()) {
        const [a, b] = [small[count] ?? 0, big[count] ?? 0]
        const most = CEILINGS.find((one) => one[0] === name && (one[1] === '*' || one[1] === view) && one[2] === count)?.[3]
        const fault = !followsItsMatches && b > a * 1.1 + ALLOWANCE[count.split('.')[0]] ? 'GROWS' : most !== undefined && Math.max(a, b) > most ? 'OVER' : null
        const lines = known.filter((line) => (line.view === '*' || line.view === view) && (line.action === '*' || line.action === name) && line.count === count)
        for (const line of lines) if (fault) line.failed++; else line.passed.push(action)
        const row = lines.length ? ` [${lines.map((line) => line.row).join(' ')}]` : ''
        if (fault || lines.length || a || b) log(`WORK ${action} ${count} small=${a} big=${b}${most === undefined ? '' : ` most=${most}`}${row} ${fault ? (lines.length ? 'KNOWN' : fault) : lines.length ? 'FIXED' : 'OK'}`)
        if (fault && !lines.length) faults.push(`${action} ${count}: ${a} on 1,000 paragraphs, ${b} on 50,000${most === undefined ? '' : `, at most ${most}`}`)
      }
    }
    for (const line of known) {
      const told = `${line.row} ${line.view} ${line.action} ${line.count}`
      if (line.passed.length) faults.push(`${told}: no longer fails (${line.passed.join(', ')}) - take it out of work-count-known.json, or name the actions left`)
      else if (!line.failed && !only) faults.push(`${told}: nothing was counted there - take it out of work-count-known.json`)
    }
    if (faults.length) throw new Error(`${faults.length}:\n  ${faults.join('\n  ')}`)
    return `${Object.keys(counted).length} actions, ${known.length} known failures left`
  })
}
