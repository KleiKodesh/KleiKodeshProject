/**
 * Real keys beside a page or column break inside a paragraph (one character of its text), and at the top of a page, in
 * both views (notebook-scenario.mjs runs it on a notebook written with BREAK_NOTEBOOK's parts).
 */
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const run = (text, rtl) => `<w:r>${rtl ? '<w:rPr><w:rtl/></w:rPr>' : ''}<w:t>${text}</w:t></w:r>`
const breakRun = (type) => `<w:r><w:br w:type="${type}"/></w:r>`
const paragraph = (content, rtl = false) => `<w:p>${rtl ? '<w:pPr><w:bidi/></w:pPr>' : ''}${content}</w:p>`
/** The section of what comes before: its columns, going on on the same page. */
const sectionEnd = (columns, type = '') => `<w:p><w:pPr><w:sectPr>${columns === 1 ? '<w:footerReference w:type="default" r:id="rId1"/>' : ''}${type && `<w:type w:val="${type}"/>`}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:num="${columns}" w:space="400"/></w:sectPr></w:pPr></w:p>`
/** A paragraph that goes on over the pages' edges, its lines justified. */
const LONG = 'the quick brown fox jumps over the lazy dog and goes on. '.repeat(120)
/** After the block 'after': the long paragraph, two balanced columns with a column break alone between, then lines over pages. */
const LONG_BLOCK = 97, ENDS = 70
/** Among those lines: a paragraph with two page breaks in a row (shown as one, as LibreOffice), and one with a link. */
const JOINED = LONG_BLOCK + 7 + 40, LINKED = JOINED + 1
const FOOTER = 'the foot of the page'
export const BREAK_NOTEBOOK = {
  '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>`,
  'word/_rels/document.xml.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>`,
  'word/footer1.xml': `${HEAD}<w:ftr ${W}>${paragraph(run(FOOTER))}</w:ftr>`,
  '_rels/.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  'word/document.xml': `${HEAD}<w:document ${W}><w:body>${[
    paragraph(run('first')), paragraph(run('abcd') + breakRun('page') + run('efgh')),
    paragraph(run('אבגד', true) + breakRun('column') + run('הוזח', true), true),
    paragraph(breakRun('page')), paragraph(run('last')), ...Array.from({ length: 90 }, (_, i) => paragraph(run(`line ${i}`))),
    paragraph(run('tail') + breakRun('page')), paragraph(run('after')),
    `<w:p><w:pPr><w:jc w:val="both"/></w:pPr>${run(LONG)}</w:p>`, sectionEnd(1),
    paragraph(run('left 1')), paragraph(run('left 2')), paragraph(breakRun('column')), paragraph(run('right')), sectionEnd(2, 'continuous'),
    ...Array.from({ length: ENDS }, (_, i) => (i === 40 ? paragraph(run('jo') + breakRun('page') + breakRun('page') + run('in'))
      + paragraph(run('go:') + `<w:hyperlink w:anchor="there">${run('link')}</w:hyperlink>` + run(', on')) : '') + paragraph(run(`end ${i}`))),
  ].join('')}<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
}

/** Drives the keys (`only` 'edge': the selections over a page's edge, two breaks in a row and the link's edge alone); returns what was checked. The notebook is shown, its text as written; its text and view are left so. */
export async function checkBreakKeys(page, waitFor, only = null) {
  const isPages = () => page.evaluate(() => [...document.querySelectorAll('.paged-block[data-block][data-fast-doc-view-text-root]')].some((root) => root.offsetParent))
  const setView = async (pages) => {
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
    await waitFor(pages ? 'the Pages view' : 'the continuous view', async () => await isPages() === pages, 30_000)
  }
  // it reads the clipboard, which WebView2 asks the user about: allowed, as the user would
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const wasPages = await isPages()
  try { return await breakKeys(page, waitFor, setView, only) } finally { await setView(wasPages) }
}

async function breakKeys(page, waitFor, setView, only) {
  const idle = () => waitFor('the editor idle', () => page.evaluate(() => window.__fastDocViewTest.state().editorIdle === true), 15_000)
  /** Every drawn copy of a block, a break as '|' (the document's own rows: another tab's are hidden). */
  const copies = (block) => page.evaluate((index) => [...document.querySelectorAll('[data-fast-doc-view-text-root]')]
    .filter((root) => { const row = root.closest('[data-index], .paged-block[data-block]'); return row && row.offsetParent !== null && Number(row.dataset.index ?? row.dataset.block) === index })
    .map((root) => {
      const copy = root.cloneNode(true)
      for (const mark of copy.querySelectorAll('.page-break, .column-break')) mark.replaceWith('|')
      for (const drawn of copy.querySelectorAll('[contenteditable="false"]')) drawn.remove()
      return copy.textContent.replace(/\u200b/g, '')
    }), block)
  const reads = async (what, block, want) => {
    let got = null
    await waitFor(what, async () => { got = await copies(block); return got.length > 0 && got.every((text) => text === want) }, 15_000)
      .catch((error) => { throw new Error(`${error.message}: block ${block} is ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) })
    await idle()
  }
  /** The caret, or the selection's moving end: its block, its place in the block's text and whether it is seen (on its page, in the window). */
  const caret = () => page.evaluate(() => {
    const selection = getSelection(), node = selection.focusNode, element = node?.nodeType === 1 ? node : node?.parentElement
    const root = element?.closest('[data-fast-doc-view-text-root]'), row = element?.closest('[data-index], .paged-block[data-block]')
    if (!root || !row) return null
    const before = document.createRange()
    before.setStart(root, 0); before.setEnd(node, selection.focusOffset)
    const text = document.createElement('div')
    text.append(before.cloneContents())
    for (const mark of text.querySelectorAll('.page-break, .column-break')) mark.replaceWith('|')
    for (const drawn of text.querySelectorAll('[contenteditable="false"]')) drawn.remove()
    // its line: a character beside it, or the line drawn for a paragraph's mark
    const range = document.createRange()
    const markLine = node.nodeType === 1 ? [node.childNodes[selection.focusOffset - 1], node.childNodes[selection.focusOffset]].find((one) => one?.classList?.contains('paged-mark-line'))
      : node.data === '' && node.previousSibling?.classList?.contains('paged-mark-line') ? node.previousSibling : null
    if (markLine) range.selectNode(markLine)
    else if (node.nodeType === 1 && node.childNodes[selection.focusOffset - 1]?.data) { const text = node.childNodes[selection.focusOffset - 1]; range.setStart(text, text.data.length - 1); range.setEnd(text, text.data.length) }
    else if (node.nodeType === 3 && node.data) { const from = Math.min(selection.focusOffset, node.data.length - 1); range.setStart(node, from); range.setEnd(node, from + 1) }
    else {
      // between two breaks: the text after them
      const after = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      after.currentNode = node.childNodes[selection.focusOffset] ?? node
      let text = after.nextNode()
      while (text && (!text.data || text.parentElement.closest('[contenteditable="false"]'))) text = after.nextNode()
      if (node.nodeType === 1 && text) { range.setStart(text, 0); range.setEnd(text, 1) } else range.selectNodeContents(root)
    }
    const box = range.getBoundingClientRect(), body = root.closest('.paged-page-body')?.getBoundingClientRect(), view = root.closest('[contenteditable="true"]').getBoundingClientRect()
    const isOn = (area) => box.left >= area.left - 2 && box.right <= area.right + 2 && box.top >= area.top - 2 && box.bottom <= area.bottom + 2
    return { block: Number(row.dataset.index ?? row.dataset.block), offset: text.textContent.replace(/\u200b/g, '').length, isSeen: (!body || isOn(body)) && box.bottom > view.top && box.top < view.bottom }
  })
  /** The caret lands at `offset` of `block`, seen. */
  const caretAt = async (what, block, offset) => {
    let got = null
    await waitFor(what, async () => { got = await caret(); return got?.block === block && got.offset === offset && got.isSeen }, 10_000)
      .catch((error) => { throw new Error(`${error.message}: the caret is ${JSON.stringify(got)}, want ${block}:${offset} seen`) })
  }
  /** A click on the text `text` of `block` in the copy a page shows, then Home / End: the caret at its line's start or end. */
  const caretIn = async (text, block, offset, isEnd) => {
    const place = () => page.evaluate(([wanted, index]) => {
      for (const root of document.querySelectorAll('[data-fast-doc-view-text-root]')) {
        const row = root.closest('[data-index], .paged-block[data-block]')
        if (!row?.offsetParent || Number(row.dataset.index ?? row.dataset.block) !== index) continue
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.data !== wanted) continue
          const range = document.createRange(); range.selectNode(node)
          const box = range.getBoundingClientRect(), body = root.closest('.paged-page-body')?.getBoundingClientRect()
          if (body && (box.left < body.left - 2 || box.left >= body.right || box.top < body.top - 2 || box.bottom > body.bottom + 2)) continue
          // by the text's own line: a page draws a paragraph whole, its other lines hidden beside the page
          const host = root.closest('[contenteditable="true"]'), view = host.getBoundingClientRect()
          if (box.top < view.top + 40 || box.bottom > view.bottom - 40) host.scrollTop += box.top - view.top - view.height / 2
          const shown = range.getBoundingClientRect()
          return { x: shown.left + shown.width / 2, y: shown.top + shown.height / 2 }
        }
      }
      return null
    }, [text, block])
    // scrolled there and still: the same place twice, the pages around drawn
    let placed = null
    await page.evaluate((index) => window.__fastDocViewTest.scrollToBlock(index), block)
    await waitFor(`a page that shows ${JSON.stringify(text)}`, async () => {
      const before = placed
      placed = await place()
      return !!before && !!placed && Math.abs(before.x - placed.x) < 1 && Math.abs(before.y - placed.y) < 1
    }, 15_000)
    await page.mouse.click(placed.x, placed.y)
    await waitFor(`a click on ${JSON.stringify(text)}`, async () => { const at = await caret(); return at?.block === block && at.offset >= offset - text.length && at.offset <= offset + text.length }, 10_000)
    await page.keyboard.press(isEnd ? 'End' : 'Home')
    await caretAt(`${isEnd ? 'End' : 'Home'} in ${JSON.stringify(text)}`, block, offset)
  }
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key) }
  const undone = async (block, want) => { await press('Control+z'); await reads('undone', block, want) }

  /** The long paragraph's last line on a page that does not end it: a point on it and one past its end, the paragraph's text before them. */
  const cutLine = () => page.evaluate((index) => {
    for (const block of document.querySelectorAll(`.paged-page .paged-block[data-block="${index}"]`)) {
      const body = block.closest('.paged-page-body'), area = body.getBoundingClientRect(), text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode()
      if (!block.offsetParent || !text) continue
      const range = document.createRange(); range.selectNodeContents(text)
      const lines = [...range.getClientRects()].filter((box) => box.width > 0 && box.left >= area.left - 2 && box.left < area.right && box.top >= area.top - 2 && box.bottom <= area.bottom + 2)
      const last = lines.at(-1)
      if (!last || last.bottom < area.bottom - 60) continue
      const host = block.closest('[contenteditable="true"]'), view = host.getBoundingClientRect()
      host.scrollTop += last.top - view.top - view.height / 2
      const shift = body.getBoundingClientRect().top - area.top
      return { x: last.left + 60, end: Math.min(last.right, area.right) - 1, y: last.top + last.height / 2 + shift }
    }
    return null
  }, LONG_BLOCK)
  const session = await page.context().newCDPSession(page)
  /** An IME writes `text` in two steps. */
  const compose = async (text) => {
    for (let to = 1; to <= text.length; to++) await session.send('Input.imeSetComposition', { text: text.slice(0, to), selectionStart: to, selectionEnd: to })
    await session.send('Input.insertText', { text })
  }
  /** At a link's end the composed text stands beside the link, as every typed letter does. */
  const composeAtLink = async (view) => {
    await caretIn('go:', LINKED, 0, false); await press(...Array(7).fill('ArrowRight')); await caretAt(`${view}: the end of the link`, LINKED, 7)
    await compose('xy'); await reads(`${view}: an IME at a link's end`, LINKED, 'go:linkxy, on')
    let links = null
    await waitFor(`${view}: what an IME wrote at a link's end beside the link`, async () => {
      links = await page.evaluate((index) => [...document.querySelectorAll(`[data-index="${index}"] a, .paged-block[data-block="${index}"] a`)].filter((one) => one.offsetParent).map((one) => one.textContent), LINKED)
      return links.length > 0 && links.every((text) => text === 'link')
    }, 10_000).catch((error) => { throw new Error(`${error.message}: the link is ${JSON.stringify(links)}`) })
    await undone(LINKED, 'go:link, on')
  }
  /** Selected over a page's edge inside one paragraph (drawn whole on both pages): the text selected, and it alone, is copied, cut, deleted, typed and composed over. */
  const OFF_TEXT = ['a drag to the footer', 'a drag to the gap']
  const selectionsOverAPage = async () => {
    await page.evaluate(() => {
      const clipboard = navigator.clipboard
      const real = window.__rigRealClipboard ??= { write: clipboard.write.bind(clipboard), writeText: clipboard.writeText.bind(clipboard) }
      clipboard.write = async (items) => {
        let text = null
        for (const item of items) if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text()
        await real.write(items)
        window.__copiedText = text
      }
      clipboard.writeText = async (text) => { await real.writeText(text); window.__copiedText = text }
    })
    /** The two ends of the selection in the long paragraph's text, in order, and whether they are on two pages. */
    const ends = () => page.evaluate((index) => {
      const range = getSelection().rangeCount ? getSelection().getRangeAt(0) : null
      const placeOf = (node, offset) => {
        const root = (node.nodeType === 1 ? node : node.parentElement)?.closest(`.paged-block[data-block="${index}"]`)
        if (!root) return null
        const before = document.createRange()
        before.setStart(root, 0); before.setEnd(node, offset)
        return { offset: before.toString().replace(/\u200b/g, '').length, page: root.closest('.paged-page') }
      }
      const start = range && placeOf(range.startContainer, range.startOffset), end = range && placeOf(range.endContainer, range.endOffset)
      return start && end && { from: start.offset, to: end.offset, isOverPages: start.page !== end.page }
    }, LONG_BLOCK)
    /** The drawn pages: how many have their foot, and how many have lost a part. */
    const pagesWhole = () => page.evaluate((foot) => {
      const pages = [...document.querySelectorAll('.paged-page:not([data-retiring]):not(.paged-page-loading)')].filter((one) => one.offsetParent && one.dataset.block !== undefined)
      return { pages: pages.length, broken: pages.filter((one) => !one.querySelector('.paged-page-body .paged-block')).length, feet: pages.filter((one) => one.textContent.includes(foot)).length }
    }, FOOTER)
    const select = async (how) => {
      await page.evaluate((index) => window.__fastDocViewTest.scrollToBlock(index), LONG_BLOCK)
      let line = null
      await waitFor('the page still', async () => { const before = line; line = await cutLine(); return !!before && !!line && Math.abs(before.y - line.y) < 1 }, 15_000)
      if (how === 'a drag') {
        const to = await page.evaluate(([index, y]) => {
          for (const block of document.querySelectorAll(`.paged-page .paged-block[data-block="${index}"]`)) {
            const area = block.closest('.paged-page-body').getBoundingClientRect()
            if (block.offsetParent && area.top > y) return { x: area.left + 150, y: area.top + 12 }
          }
          return null
        }, [LONG_BLOCK, line.y])
        if (!to) throw new Error('the page after the long paragraph\'s cut is not drawn')
        await page.mouse.move(line.x, line.y); await page.mouse.down(); await page.mouse.move((line.x + to.x) / 2, (line.y + to.y) / 2); await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up()
      } else if (OFF_TEXT.includes(how)) {
        // to the page's end: the nearest text to a point off the text, as LibreOffice
        const to = await page.evaluate(([x, y, inGap]) => {
          const page = document.elementFromPoint(x, y)?.closest('.paged-page'), area = page?.querySelector('.paged-page-body').getBoundingClientRect()
          return area && { x: area.right - 30, y: inGap ? page.getBoundingClientRect().bottom + 4 : area.bottom + 20 }
        }, [line.x, line.y, how.endsWith('gap')])
        await page.mouse.move(line.x, line.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 5 }); await page.mouse.up()
      } else {
        await page.mouse.click(line.x, line.y)
        if (how === 'Shift+ArrowDown') await press(how)
        else { await press('End', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft'); await press(...Array(8).fill(how)) }
      }
      let got = null
      await waitFor(`Pages view: ${how} over a page's edge`, async () => { got = await ends(); return got && got.isOverPages !== OFF_TEXT.includes(how) && got.to > got.from }, 10_000)
        .catch((error) => { throw new Error(`${error.message}: the selection is ${JSON.stringify(got)}`) })
      await idle()
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      return await ends()
    }
    const failed = []
    for (const how of ['Shift+ArrowDown', 'Shift+ArrowRight', 'a drag', ...OFF_TEXT]) {
      for (const [what, act, typed] of [['Ctrl+C', () => press('Control+c'), null], ['Ctrl+X', () => press('Control+x'), ''], ['a key', () => press('Q'), 'Q'], ['Delete', () => press('Delete'), ''], ['an IME', () => compose('xy'), 'xy']]) {
        const { from, to } = await select(how), name = `Pages view: ${what} on what ${how} selected over a page's edge`
        const before = await pagesWhole()
        if (before.feet < 2 || before.broken > 0) throw new Error(`the pages before ${name}: ${JSON.stringify(before)}`)
        await page.evaluate(async () => { await navigator.clipboard.writeText('nothing copied'); window.__copiedText = null })
        await act()
        try {
          if (what.startsWith('Ctrl')) {
            let copied = null
            await waitFor(name, async () => { copied = await page.evaluate(() => window.__copiedText ?? navigator.clipboard.readText()); return copied === LONG.slice(from, to) }, 5_000)
              .catch(async (error) => { throw new Error(`${error.message}: copied ${JSON.stringify(copied?.slice(0, 200))}, selected ${JSON.stringify(LONG.slice(from, to))}`) })
          }
          if (typed !== null) await reads(name, LONG_BLOCK, LONG.slice(0, from) + typed + LONG.slice(to)).catch((error) => { throw new Error(error.message.slice(0, 200)) })
          let now = null
          await waitFor(`${name}: the pages whole`, async () => { now = await pagesWhole(); return now.broken === 0 && now.feet === now.pages && now.pages >= 2 }, 10_000).catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(now)}, before ${JSON.stringify(before)}`) })
        } catch (error) { failed.push(error.message) }
        if (typed !== null) await undone(LONG_BLOCK, LONG)
        await press('ArrowLeft')
      }
    }
    if (failed.length > 0) throw new Error(failed.join('\n'))
  }

  const overAnEdge = async () => {
    await selectionsOverAPage()
    // two breaks in a row, shown as one: a press never stands still at the hidden one
    await caretIn('jo', JOINED, 2, true)
    for (const [key, offset] of [['ArrowRight', 4], ['ArrowRight', 5], ['ArrowLeft', 4], ['ArrowLeft', 2]]) { await press(key); await caretAt(`Pages view: ${key} at two breaks in a row`, JOINED, offset) }
    await press('X'); await reads('a key before the two breaks', JOINED, 'joX||in')
    await press('Backspace'); await reads('Backspace', JOINED, 'jo||in')
    for (const pages of [false, true]) {
      await setView(pages)
      await composeAtLink(pages ? 'Pages view' : 'continuous view')
    }
  }
  if (only === 'edge') {
    await setView(true)
    await page.evaluate((index) => window.__fastDocViewTest.scrollToBlock(index), LONG_BLOCK)
    await waitFor('the long paragraph cut by a page', async () => await cutLine() !== null, 30_000)
    await overAnEdge()
    return 'the selections over a page\'s edge'
  }

  for (const pages of [false, true]) {
    const view = pages ? 'Pages view' : 'continuous view'
    await setView(pages)
    await reads(view, 1, 'abcd|efgh'); await reads(view, 2, 'אבגד|הוזח')
    for (const [block, before, after, forward, back] of [[1, 'abcd', 'efgh', 'ArrowRight', 'ArrowLeft'], [2, 'אבגד', 'הוזח', 'ArrowLeft', 'ArrowRight']]) {
      await caretIn(before, block, 4, true); await press(forward); await caretAt(`${view}: ${forward} over the break`, block, 5)
      await press('X'); await reads(`${view}: a key after the break`, block, `${before}|X${after}`)
      await press('Backspace'); await reads(`${view}: Backspace`, block, `${before}|${after}`); await caretAt('Backspace', block, 5)
      await press(back); await caretAt(`${view}: ${back} back over the break`, block, 4)
      await press('X'); await reads(`${view}: a key before the break`, block, `${before}X|${after}`)
      await press('Backspace'); await reads(`${view}: Backspace`, block, `${before}|${after}`)
      await caretIn(after, block, 5, false); await press('Backspace'); await reads(`${view}: Backspace over the break`, block, before + after)
      await undone(block, `${before}|${after}`)
      await caretIn(before, block, 4, true); await press('Delete'); await reads(`${view}: Delete over the break`, block, before + after)
      await undone(block, `${before}|${after}`)
    }
    await caretIn('last', 4, 0, false); await press('Backspace')
    await reads(`${view}: Backspace after a break alone in its paragraph`, 3, '|last')
    await press('Control+z'); await reads('undone', 4, 'last'); await reads('undone', 3, '|')
  }
  // a break that ends its paragraph: the paragraph's mark has a line of its own, on the next page; a break alone in its
  // paragraph has the caret too
  await caretIn('last', 4, 0, false); await press('ArrowLeft'); await caretAt('Left to a break alone in its paragraph', 3, 0)
  await press('ArrowRight'); await caretAt('Right from it', 4, 0)
  const after = 5 + 90 + 1
  await caretIn('after', after, 0, false)
  for (const [key, block, offset] of [['ArrowLeft', after - 1, 5], ['ArrowLeft', after - 1, 4], ['ArrowRight', after - 1, 5], ['ArrowRight', after, 0], ['ArrowUp', after - 1, 5], ['ArrowUp', after - 1, 0], ['ArrowDown', after - 1, 5], ['ArrowDown', after, 0]]) {
    await press(key); await caretAt(`${key} beside a break that ends its paragraph`, block, offset)
  }
  // the first paragraph of a page the text ran over to: the page before holds it too, hidden
  const top = await page.evaluate(() => {
    const roots = [...document.querySelectorAll('.paged-block[data-fast-doc-view-text-root]')].filter((root) => root.offsetParent && /^line \d+$/.test(root.textContent))
    for (let i = 1; i < roots.length; i++) {
      const body = roots[i].closest('.paged-page-body').getBoundingClientRect(), box = roots[i].getBoundingClientRect()
      if (Math.abs(box.top - body.top) < 4 && Math.abs(box.left - body.left) < 4) return { block: Number(roots[i].dataset.block), text: roots[i].textContent }
    }
    return null
  })
  if (!top) throw new Error('no page starts with a line of the text')
  const previous = `line ${Number(top.text.slice(5)) - 1}`, end = previous.length, before = top.block - 1
  const atTop = () => caretIn(top.text, top.block, 0, false)
  for (const [key, block, offset] of [['ArrowLeft', before, end], ['ArrowRight', top.block, 0], ['ArrowUp', before, 0], ['ArrowDown', top.block, 0], ['Control+ArrowLeft', before, 5], ['Shift+ArrowRight', before, 6], ['PageUp', null, 0]]) {
    if (key === 'ArrowLeft' || key === 'Control+ArrowLeft') await atTop()
    await press(key)
    if (block !== null) await caretAt(`Pages view: ${key} at a page's edge`, block, offset)
    else await waitFor('Page Up over a page\'s edge', async () => { const at = await caret(); return at.isSeen && at.block < before - 5 }, 10_000)
  }
  await atTop(); await press('ArrowLeft', 'X')
  await reads('Pages view: Left from a page\'s first line, a key', before, `${previous}X`)
  await press('Backspace'); await reads('Backspace', before, previous)
  // the text a key selects is the text beside, and Delete takes that alone
  for (const [key, offset, left] of [['Shift+ArrowLeft', end, previous + top.text], ['Control+Shift+ArrowLeft', 5, `line ${top.text}`], ['Shift+ArrowUp', 0, top.text]]) {
    await atTop(); await press(key); await caretAt(`Pages view: ${key} from a page's first line`, before, offset)
    await press('Delete'); await reads(`Pages view: ${key} from a page's first line, Delete`, before, left)
    await undone(top.block, top.text); await reads('undone', before, previous)
  }
  await atTop(); await press('Backspace')
  await reads('Pages view: Backspace at a page\'s first line', before, previous + top.text)
  await undone(top.block, top.text)
  // End on a page's last line, its paragraph going on: the caret stays on that line (one place is this line's end and the
  // next page's first), drawn there; so does a click past the line's end
  /** The selection's moving end: its place, and whether the browser's own box of a line's end there is on the page. */
  const lineEnd = () => page.evaluate(() => {
    const selection = getSelection(), range = document.createRange()
    range.setStart(selection.focusNode, selection.focusOffset)
    const box = range.getClientRects()[0], body = selection.focusNode?.parentElement?.closest('.paged-page-body')?.getBoundingClientRect()
    return { offset: selection.focusOffset, right: box && body ? body.right - box.left : null, y: box ? (box.top + box.bottom) / 2 : null, isOn: !!box && !!body && box.top >= body.top - 2 && box.bottom <= body.bottom + 2 && box.left < body.right + 30 }
  })
  await page.evaluate((index) => window.__fastDocViewTest.scrollToBlock(index), LONG_BLOCK)
  await waitFor('the long paragraph cut by a page', async () => await cutLine() !== null, 30_000)
  for (const how of ['End', 'Shift+End', 'click']) {
    let line = null
    await waitFor('the page still', async () => { const before = line; line = await cutLine(); return !!before && !!line && Math.abs(before.y - line.y) < 1 }, 15_000)
    if (how === 'click') await page.mouse.click(line.end + 20, line.y)
    else { await page.mouse.click(line.x, line.y); await press(how) }
    let got = null
    await waitFor(`Pages view: ${how} at the end of a page's last line`, async () => { got = await lineEnd(); return got.isOn && got.right < 40 && Math.abs(got.y - line.y) < 12 }, 5000)
      .catch((error) => { throw new Error(`${error.message}: the line ${JSON.stringify(line)}, the caret ${JSON.stringify(got)}`) })
    await press('ArrowLeft')
  }
  await overAnEdge()
  // the document's last line down and its first line up: to that line's end and start (VS Code cursorMoveOperations.ts vertical)
  const lastBlock = LONG_BLOCK + 7 + 2 + ENDS - 1, lastText = `end ${ENDS - 1}`
  for (const key of ['ArrowDown', 'Shift+ArrowDown', 'PageDown', 'Shift+PageDown']) {
    await caretIn(lastText, lastBlock, 0, false); await press(key); await caretAt(`Pages view: ${key} on the document's last line`, lastBlock, lastText.length)
  }
  for (const key of ['ArrowUp', 'Shift+ArrowUp', 'PageUp', 'Shift+PageUp']) {
    await caretIn('first', 0, 5, true); await press(key); await caretAt(`Pages view: ${key} on the document's first line`, 0, 0)
  }
  // a column break alone in its paragraph, in balanced columns with a section after them on the same page: every line after it
  // is on a page (the line drawn for the caret there takes no room)
  const seen = new Set()
  await page.evaluate((index) => window.__fastDocViewTest.scrollToBlock(index), LONG_BLOCK + 2)
  await waitFor('every line after the columns on a page', async () => {
    for (const text of await page.evaluate(() => [...document.querySelectorAll('.paged-page .paged-block')].filter((block) => {
      const area = block.closest('.paged-page-body')?.getBoundingClientRect(), box = block.getClientRects()[0]
      return block.offsetParent && box && area && box.left >= area.left - 2 && box.left < area.right && box.top >= area.top - 2 && box.bottom <= area.bottom + 2
    }).map((block) => block.textContent))) seen.add(text)
    await page.evaluate(() => { const host = document.querySelector('.paged-page').closest('[contenteditable="true"]'); host.scrollTop += host.clientHeight / 2 })
    return seen.has(lastText)
  }, 30_000)
  const lost = Array.from({ length: ENDS }, (_, i) => `end ${i}`).filter((text) => !seen.has(text))
  if (lost.length > 0) throw new Error(`on no page after the columns: ${lost.join(', ')}`)
  // a selection grown at its end shows that end, not its start
  await caretIn('line 0', 5, 0, false)
  await page.keyboard.down('Shift')
  try { for (let i = 0; i < 80; i++) await page.keyboard.press('ArrowDown') } finally { await page.keyboard.up('Shift') }
  await press('Shift+End'); await caretAt('Shift+Down to line 80', 85, 7)
  await press('Shift+ArrowRight'); await caretAt('Shift+Right at a paragraph\'s end, far from the selection\'s start', 86, 0)
  await press('ArrowLeft')
  // scrolled away, a word's step (alone or selecting) brings the caret back into view
  for (const [key, offset] of [['Control+ArrowRight', 4], ['Control+Shift+ArrowRight', 4], ['Control+ArrowLeft', 0], ['Control+Shift+ArrowLeft', 0]]) {
    await caretIn('line 20', 25, 0, false)
    if (offset === 0) { await press('Control+ArrowRight'); await caretAt('a word on', 25, 4) }
    await page.evaluate(() => { const host = document.querySelector('.paged-page').closest('[contenteditable="true"]'); host.scrollTop += host.clientHeight * 1.5 })
    await waitFor('the caret scrolled away', async () => (await caret())?.isSeen === false, 10_000)
    await press(key); await caretAt(`Pages view: ${key} after scrolling away`, 25, offset)
  }
  await press('ArrowLeft')
  return 'arrows, keys, Backspace, Delete and undo beside a break in both directions and views; moves and selections over a page\'s edge, a line\'s end there, the document\'s first and last line, the caret always seen'
}
