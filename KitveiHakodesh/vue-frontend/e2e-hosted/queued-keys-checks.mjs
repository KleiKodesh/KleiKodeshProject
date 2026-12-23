/**
 * Keys typed fast do what the same keys typed slowly do: a caret move pressed while a key before it is still being made
 * (useFastDocViewEditor moveInTurn) stops where the browser's own arrow stops, beside links and fields the file's text does not
 * count and note marks too. Random key sequences, each typed twice in the same text: waiting after every key, and without a wait.
 */
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const mark = (type) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`
const field = `${mark('begin')}<w:r><w:instrText xml:space="preserve"> PAGEREF target \\h </w:instrText></w:r>${mark('separate')}${run('7')}${mark('end')}`
const PARTS = {
  L: `<w:hyperlink w:anchor="target">${run('Title ')}${field}</w:hyperlink>`,      // a contents entry: not in the file's text
  P: `<w:hyperlink w:anchor="target">${field}</w:hyperlink>`,                      // a page number alone in its link
  S: `<w:fldSimple w:instr=" PAGE ">${run('3')}</w:fldSimple>`,                    // a page number, no link
  A: `<w:hyperlink w:anchor="target">${run('li')}${run('nk')}</w:hyperlink>`,      // an ordinary link: its text counts
  N: '<w:r><w:footnoteReference w:id="1"/></w:r>',
}
// (a note mark right against a link that is not counted has no place of its own between them: never typed here)
const SHAPES = ['see L now', 'abLcd', 'L tail', 'head L', 'one LL two', 'aPb', 'x P y', 'aSb', 'one A two', 'abNcd', 'N ab L N', 'a L b A c', 'ראש L סוף', 'אב P גד N ה', 'L']
const KEYS = ['ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'Control+ArrowLeft', 'Control+ArrowRight', 'Home', 'End', 'x', 'y', 'Backspace', 'Delete', 'Enter']

/** mulberry32: the same sequences for the same seed. */
function randomOf(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FIXED = [
  { shape: 'see L now', steps: 5, keys: ['x', 'ArrowLeft', 'ArrowLeft', 'y'] },
  { shape: 'see L now', steps: 5, keys: ['x', 'ArrowLeft', 'ArrowLeft', 'ArrowRight', 'y'] },
  { shape: 'see L now', steps: 0, keys: ['x', 'End', 'ArrowLeft', 'y'] },
  { shape: 'see L now', steps: 0, keys: ['x', 'End', 'Control+ArrowLeft', 'y'] },
  { shape: 'N ab L N', steps: 0, keys: ['x', 'Delete', 'z'] },
  { shape: 'N ab L N', steps: 5, keys: ['x', 'Control+ArrowRight', 'ArrowRight', 'Delete', 'Enter', 'End', 'ArrowLeft', 'z'] },
]

/** The cases of `seed`: a paragraph, the arrows to the first place, the keys. */
export function queuedKeyCases(seed, count) {
  const random = randomOf(seed), pick = (list) => list[Math.floor(random() * list.length)]
  return [...FIXED, ...Array.from({ length: Math.max(0, count - FIXED.length) }, () => ({
    shape: pick(SHAPES), steps: Math.floor(random() * 8),
    // a letter first: the keys after it wait their turn; one last: it shows where the caret is
    keys: ['x', ...Array.from({ length: 2 + Math.floor(random() * 6) }, () => pick(KEYS)), 'z'],
  }))]
}

/** The .docx parts with each case's text twice, between paragraphs "=n a=" / "=n b=". */
export function queuedKeysDocument(cases) {
  const relationships = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', main = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
  const paragraph = (content, isHebrew) => `<w:p>${isHebrew ? '<w:pPr><w:bidi/></w:pPr>' : ''}${content}</w:p>`
  const shapeXml = (shape) => shape.split(/([LPSAN])/).map((part) => PARTS[part] ?? (part ? run(part) : '')).join('')
  const body = cases.flatMap((one, index) => ['a', 'b'].flatMap((copy) => [paragraph(run(`=${index}${copy}=`)), paragraph(run('up')), paragraph(run('up up')), paragraph(shapeXml(one.shape), /[א-ת]/.test(one.shape)), paragraph(run('lo lo')), paragraph(run('lo'))])).join('')
  const note = (id, type, text) => `<w:footnote${type ? ` w:type="${type}"` : ''} w:id="${id}"><w:p>${text}</w:p></w:footnote>`
  return {
    '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="${main}.footnotes+xml"/></Types>`,
    '_rels/.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relationships}/footnotes" Target="footnotes.xml"/></Relationships>`,
    'word/document.xml': `${HEAD}<w:document ${W}><w:body>${body}<w:p><w:bookmarkStart w:id="0" w:name="target"/>${run('=end=')}<w:bookmarkEnd w:id="0"/></w:p><w:sectPr/></w:body></w:document>`,
    'word/footnotes.xml': `${HEAD}<w:footnotes ${W}>${note(-1, 'separator', '<w:r><w:separator/></w:r>')}${note(0, 'continuationSeparator', '<w:r><w:continuationSeparator/></w:r>')}${note(1, '', run('the note'))}</w:footnotes>`,
  }
}

/** Types every case both ways in the open document, `idle()` telling that no key is waiting. Returns the cases whose texts differ. */
export async function checkQueuedKeys(page, idle, cases, { until = Infinity } = {}) {
  /** The paragraphs of one case's copy as drawn: a link or field in brackets, a note mark as "^". */
  const read = (index, copy) => page.evaluate(([from]) => {
    // (the Pages view draws a block on each page it touches, the hidden rest of a page too: one of each block)
    const byBlock = new Map()
    for (const row of document.querySelectorAll('[data-fast-doc-view-text-root]')) {
      const block = Number(row.closest('[data-index]')?.dataset.index ?? row.dataset.block)
      if (row.offsetParent !== null && !byBlock.has(block)) byBlock.set(block, row)
    }
    const rows = [...byBlock.keys()].sort((a, b) => a - b).map((block) => byBlock.get(block))
    const first = rows.findIndex((row) => row.textContent.includes(from))
    if (first < 0) return null
    const texts = []
    for (const row of rows.slice(first + 1)) {
      if (/=\d+[ab]=|=end=/.test(row.textContent)) return texts.join('|')
      const clone = row.cloneNode(true)
      for (const one of clone.querySelectorAll('.note-reference')) one.replaceWith('^')
      for (const one of clone.querySelectorAll('a[data-link-goes-on]')) one.remove()      // a link is an <a> for each of its runs
      for (const one of clone.querySelectorAll('a')) one.replaceWith(`[${one.textContent.trim()}]`)
      for (const one of clone.querySelectorAll('[data-field]')) one.replaceWith('#')
      texts.push(clone.textContent.replace(/[\u200b\n]/g, ''))
    }
    return null
  }, [`=${index}${copy}=`])
  const settled = async () => { for (let i = 0; i < 400; i++) { if (await idle()) return; await page.waitForTimeout(5) } throw new Error('the editor is not idle') }
  /** As a user's next key: the editor idle, the last move's selectionchange run and the page drawn. */
  const rested = async () => { await settled(); await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))); await settled() }
  /** A click on the paragraph holding `text`: on the copy that shows it (the Pages view draws a page's hidden rest too). */
  const clickOn = async (text) => {
    for (let tries = 0; tries < 80; tries++) {
      const point = await page.evaluate(async (text) => {
        for (const row of [...document.querySelectorAll('[data-fast-doc-view-text-root]')].filter((row) => row.textContent.includes(text))) {
          row.scrollIntoView({ block: 'center' })
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          const range = document.createRange()
          range.selectNodeContents(row)
          const box = range.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2
          if (row.isConnected && box.width > 0 && row.contains(document.elementFromPoint(x, y))) return { x, y }
        }
        return null
      }, text)
      if (point) { await page.mouse.click(point.x, point.y); return true }
      await page.waitForTimeout(25)
    }
    return false
  }
  /** The caret's paragraph and how many drawn characters are before it there. */
  const caretAt = () => page.evaluate(() => {
    const { focusNode, focusOffset } = getSelection(), row = (focusNode?.nodeType === Node.TEXT_NODE ? focusNode.parentElement : focusNode)?.closest('[data-fast-doc-view-text-root]')
    if (!row) return null
    const range = document.createRange()
    range.setStart(row, 0)
    range.setEnd(focusNode, focusOffset)
    return `${row.textContent.replace(/\d/g, '')} ${range.toString().length}`
  })
  /** The caret `steps` arrows into the case's paragraph; the place it is at. */
  const start = async (index, copy, steps) => {
    if (!await clickOn(`=${index}${copy}=`)) return null
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'Home', ...Array(steps).fill('ArrowRight')]) { await page.keyboard.press(key); await rested() }
    return caretAt()
  }
  const type = async (index, copy, one, isSlow, from, expected) => {
    // the same place for both (a message the last case's keys gave may still have the document drawn again: once more)
    let at = await start(index, copy, one.steps)
    for (let tries = 0; from !== undefined && at !== from && tries < 5; tries++) { await page.waitForTimeout(200); at = await start(index, copy, one.steps) }
    for (const key of one.keys) { await page.keyboard.press(key); if (isSlow) await rested() }
    await rested()
    // (a paragraph typed in may be drawn once more from the service's answer after the editor is idle: read when it stays the same)
    let text = await read(index, copy)
    for (let tries = 0, same = 0; tries < 40 && same < 4 && (expected === undefined || text !== expected); tries++) {
      await page.waitForTimeout(50)
      const now = await read(index, copy)
      same = now === text ? same + 1 : 0
      text = now
    }
    return { at, text }
  }
  const wrong = []
  let checked = 0, skipped = 0
  for (const [index, one] of cases.entries()) {
    if (Date.now() > until) break
    const first = await start(index, 'a', one.steps), other = await start(index, 'b', one.steps)
    if (first === null || other === null) { skipped++; continue }      // (the keys of the case before went over into this one's first line)
    const slow = await type(index, 'a', one, true, first), fast = await type(index, 'b', one, false, slow.at, slow.text)
    // (the slow keys went on into the next case's first line: nothing to tell the two copies apart by)
    if (slow.text === null || slow.text.includes('=')) { skipped++; continue }
    checked++
    if (slow.text !== fast.text) wrong.push({ ...one, keys: one.keys.join(' '), slow: slow.text, fast: fast.text, ...(slow.at === fast.at ? {} : { from: [slow.at, fast.at] }) })
  }
  return { checked, skipped, wrong }
}
