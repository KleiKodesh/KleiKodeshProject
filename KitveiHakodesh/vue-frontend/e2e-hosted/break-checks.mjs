/**
 * Real keys beside a page or column break inside a paragraph (one character of its text), and at the top of a page, in
 * both views (notebook-scenario.mjs runs it on a notebook written with BREAK_NOTEBOOK's parts).
 */
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const run = (text, rtl) => `<w:r>${rtl ? '<w:rPr><w:rtl/></w:rPr>' : ''}<w:t>${text}</w:t></w:r>`
const breakRun = (type) => `<w:r><w:br w:type="${type}"/></w:r>`
const paragraph = (content, rtl = false) => `<w:p>${rtl ? '<w:pPr><w:bidi/></w:pPr>' : ''}${content}</w:p>`
export const BREAK_NOTEBOOK = {
  '[Content_Types].xml': `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  '_rels/.rels': `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  'word/document.xml': `${HEAD}<w:document ${W}><w:body>${[
    paragraph(run('first')), paragraph(run('abcd') + breakRun('page') + run('efgh')),
    paragraph(run('אבגד', true) + breakRun('column') + run('הוזח', true), true),
    paragraph(breakRun('page')), paragraph(run('last')), ...Array.from({ length: 90 }, (_, i) => paragraph(run(`line ${i}`))),
  ].join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
}

/** Drives the keys; returns what was checked. The notebook is shown, its text as written, and is left so. */
export async function checkBreakKeys(page, waitFor) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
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
  /** A click on the text node `text` in the copy a page shows, then Home / End: the caret at its line's start or end. */
  const caretIn = async (text, offset) => {
    const place = () => page.evaluate((wanted) => {
      for (const root of document.querySelectorAll('[data-fast-doc-view-text-root]')) {
        if (!root.closest('[data-index], .paged-block[data-block]')?.offsetParent) continue
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.data !== wanted) continue
          const range = document.createRange(); range.selectNode(node)
          const box = range.getBoundingClientRect(), body = root.closest('.paged-page-body')?.getBoundingClientRect()
          if (body && (box.left < body.left - 2 || box.left >= body.right || box.top < body.top - 2 || box.bottom > body.bottom + 2)) continue
          // by the text's own line: a page draws a paragraph whole, its other lines hidden beside the page
          const host = root.closest('[contenteditable="true"]'), view = host.getBoundingClientRect()
          host.scrollTop += box.top - view.top - view.height / 2
          const shown = range.getBoundingClientRect()
          return { x: shown.left + shown.width / 2, y: shown.top + shown.height / 2 }
        }
      }
      return null
    }, text)
    await place()
    await sleep(300)      // scrolled there, the pages around drawn
    const placed = await place()
    if (!placed) throw new Error(`no page shows ${JSON.stringify(text)}`)
    await page.mouse.click(placed.x, placed.y)
    await page.keyboard.press(offset === 0 ? 'Home' : 'End')
    await sleep(100)
  }
  const press = async (...keys) => { for (const key of keys) { await page.keyboard.press(key); await sleep(40) } }
  const undone = async (block, want) => { await press('Control+z'); await reads('undone', block, want) }

  for (const pages of [false, true]) {
    const view = pages ? 'Pages view' : 'continuous view'
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
    await waitFor(view, () => page.evaluate((on) => !!document.querySelector('.paged-block[data-block][data-fast-doc-view-text-root]') === on, pages), 30_000)
    await reads(view, 1, 'abcd|efgh'); await reads(view, 2, 'אבגד|הוזח')
    for (const [block, before, after, forward, back] of [[1, 'abcd', 'efgh', 'ArrowRight', 'ArrowLeft'], [2, 'אבגד', 'הוזח', 'ArrowLeft', 'ArrowRight']]) {
      await caretIn(before, 4); await press(forward, 'X')
      await reads(`${view}: ${forward} over the break, a key`, block, `${before}|X${after}`)
      await press('Backspace'); await reads(`${view}: Backspace`, block, `${before}|${after}`)
      await press(back, 'X'); await reads(`${view}: ${back} back over it, a key`, block, `${before}X|${after}`)
      await press('Backspace'); await reads(`${view}: Backspace`, block, `${before}|${after}`)
      await caretIn(after, 0); await press('Backspace'); await reads(`${view}: Backspace over the break`, block, before + after)
      await undone(block, `${before}|${after}`)
      await caretIn(before, 4); await press('Delete'); await reads(`${view}: Delete over the break`, block, before + after)
      await undone(block, `${before}|${after}`)
    }
    await caretIn('last', 0); await press('Backspace')
    await reads(`${view}: Backspace after a break alone in its paragraph`, 3, '|last')
    await press('Control+z'); await reads('undone', 4, 'last'); await reads('undone', 3, '|')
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
  const previous = `line ${Number(top.text.slice(5)) - 1}`
  await caretIn(top.text, 0); await press('ArrowLeft', 'X')
  await reads('Pages view: Left from a page\'s first line, a key', top.block - 1, `${previous}X`)
  await press('Backspace'); await reads('Backspace', top.block - 1, previous)
  await caretIn(top.text, 0); await press('Shift+ArrowLeft', 'Delete')
  await reads('Pages view: Shift+Left from a page\'s first line, Delete', top.block - 1, previous + top.text)
  await undone(top.block, top.text)
  await caretIn(top.text, 0); await press('Backspace')
  await reads('Pages view: Backspace at a page\'s first line', top.block - 1, previous + top.text)
  await undone(top.block, top.text)
  return 'arrows, keys, Backspace, Delete and undo beside a break in both directions and views; a page\'s first line'
}
