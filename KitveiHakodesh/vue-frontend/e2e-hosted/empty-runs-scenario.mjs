/**
 * `--empty-runs` scenario of the hosted rig: a word of a bigger size deleted at each place of its paragraph, all of a paragraph deleted, an Enter after it, and a letter
 * typed there. What the page draws in the key's first frame, the service not having answered, is as high and looks as what the service draws after it (WordEmptyRunHtml.cs).
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'
import { addShownDifferently } from './shown-differently.mjs'

const BIG = '<w:sz w:val="40"/><w:szCs w:val="40"/>', run = (text, look = '') => `<w:r>${look && `<w:rPr>${look}</w:rPr>`}${text && `<w:t xml:space="preserve">${text}</w:t>`}</w:r>`
const MARK = "its mark's look is in no HTML", RUN = 'the empty run is in no HTML'
/** [what, the paragraph's runs, its mark's look, the selection [from, to], the keys, why the page cannot draw the emptied paragraph, or the letter (RUN), at the key: the service's answer does then, and only that is checked]. */
const CASES = [
  ['a big word deleted at the start, a letter typed', run('big ', BIG) + run('small'), '', [0, 4], ['Delete', 'x']],
  ['a big word deleted in the middle, a letter typed', run('small ') + run('big ', BIG) + run('small'), '', [6, 10], ['Delete', 'x']],
  ['a big word deleted at the end, a letter typed', run('small ') + run('big', BIG), '', [6, 9], ['Delete', 'x']],
  ['all of a big paragraph deleted, a letter typed', run('big', BIG), '', [0, 3], ['Delete', 'x'], MARK],
  ['all of a big paragraph with a big mark deleted, a letter typed', run('big', BIG), BIG, [0, 3], ['Delete', 'x'], MARK],
  ['a big letter alone taken by Backspace, a letter typed', run('b', BIG), '', [1, 1], ['Backspace', 'x'], MARK],
  ['all of a paragraph of two looks deleted, a letter typed', run('big ', BIG) + run('bold', '<w:b/>'), '', [0, 8], ['Backspace', 'x'], MARK],
  // the paragraph Enter makes at a paragraph's end is as high as its mark (Word: scripts/word-emptied-runs-probe.ps1 "Enter beside the word")
  ['Enter after a big word at the end', run('small ') + run('big', BIG), '', [9, 9], ['Enter']],
  // (the look of the text goes on in the next line: LibreOffice ndtxt.cxx SwTextNode::CutImpl; docs/EDIT-FIDELITY.md)
  ['Enter after a bold word at the end, a letter typed', run('small ') + run('bold', '<w:b/>'), '', [10, 10], ['Enter', 'x']],
  ['Enter after a big word at the end, a letter typed', run('small ') + run('big', BIG), '', [9, 9], ['Enter', 'x']],
  ['Enter before a big word, a letter typed', run('small ') + run('big', BIG), '', [6, 6], ['Enter', 'x']],
  ['a letter typed where the file has an empty big run alone', run('', BIG), '', [0, 0], ['x']],
  ['a letter typed at the start, where the file has an empty big run', run('', BIG) + run('small'), '', [0, 0], ['x'], RUN],
  ['a letter typed where the file has an empty big run in the middle', run('small ') + run('', BIG) + run('small'), '', [6, 6], ['x']],
]

export async function runEmptyRuns({ page, check, waitFor, root }) {
  const file = path.join(root, 'empty-runs.docx'), head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${CASES.map(([, runs, mark]) => `<w:p><w:r><w:t>between</w:t></w:r></w:p><w:p>${mark && `<w:pPr><w:rPr>${mark}</w:rPr></w:pPr>`}${runs}</w:p>`).join('')}<w:p><w:r><w:t>end</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
  })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await check('empty runs: a plain document open for editing', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('the rows', () => page.evaluate(() => document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]').length >= 20), 30_000)
    await addShownDifferently(page, [160, 330, 700])
    await page.evaluate(() => {
      window.__rigRow = (block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)
      // the look of each letter, which its place does not tell
      window.__rigLooks = (html) => {
        const holder = document.createElement('div'), looks = []
        holder.innerHTML = html
        const texts = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
        for (let node = texts.nextNode(); node; node = texts.nextNode()) for (const letter of node.data) {
          const of = (name) => { for (let up = node.parentElement; up !== holder; up = up.parentElement) if (up.style[name]) return up.style[name]; return '' }
          looks.push([letter, ...['fontWeight', 'fontStyle', 'textDecorationLine', 'fontSize', 'fontFamily'].map(of)].join(','))
        }
        return looks.join(' ')
      }
      window.__rigShown = (block) => { const row = window.__rigRow(block); return row && { html: row.innerHTML, height: row.getBoundingClientRect().height } }
    })
  })
  // from the last to the first: an Enter moves none that are still to come
  for (const [index, [what, , , [from, to], keys, later]] of [...CASES.entries()].reverse()) {
    await check(`empty runs: ${what}`, async () => {
      let block = 2 * index + 1
      await page.evaluate((block) => window.__rigRow(block)?.scrollIntoView({ block: 'center' }), block)
      await page.waitForTimeout(100)
      await page.evaluate(([block, from, to]) => {
        const row = window.__rigRow(block), walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT), texts = []
        for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node)
        const place = (offset, isEnd) => { for (const text of texts) { if (offset < text.length || offset === text.length && (isEnd || text === texts.at(-1))) return [text, offset]; offset -= text.length } return [row.firstElementChild, 0] }
        row.closest('[contenteditable="true"]').focus({ preventScroll: true })
        for (const type of ['mousedown', 'mouseup']) row.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
        getSelection().setBaseAndExtent(...place(from, from === to), ...place(to, true))
      }, [block, from, to])
      await page.waitForTimeout(100)
      const wrong = []
      for (const key of keys) {
        await page.evaluate((block) => {
          window.__fdvEditGate = new Promise((go) => { window.__rigAnswer = go })
          window.__rigFirst = null
          addEventListener('keydown', () => requestAnimationFrame(() => { window.__rigFirst = [window.__rigShown(block), window.__rigShown(block + 1)] }), { capture: true, once: true })
        }, block)
        await page.keyboard.press(key)
        await page.waitForTimeout(40)
        const first = await page.evaluate(() => window.__rigFirst)
        await page.evaluate(() => { window.__fdvEditGate = undefined; window.__rigAnswer() })
        await waitFor('the edit taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000, 20)
        await page.waitForTimeout(150)
        for (const next of key === 'Enter' ? [0, 1] : [0]) {
          const { theirs, now, differs, differsAfter } = await page.evaluate(async ([block, mine]) => {
            const theirs = await window.__fastDocViewTest.blockFromService(block)
            return { theirs, now: window.__rigShown(block), differs: mine && (window.__rigShownDifferently(mine.html, theirs) || window.__rigLooks(mine.html) !== window.__rigLooks(theirs)), differsAfter: window.__rigShownDifferently(window.__rigShown(block).html, theirs) }
          }, [block + next, first[next]])
          const mine = first[next]
          if (differsAfter) wrong.push(`${key}: after the answer ${now.html} | the service ${theirs}`)
          if (!(later && (later === RUN || !theirs.replace(/<[^>]*>/g, ''))) && (!mine || differs || Math.abs(mine.height - now.height) > 0.1)) wrong.push(`${key}${next ? ' (second half)' : ''}: at the key ${mine?.height} ${mine?.html} | after the answer ${now.height} ${now.html} | the service ${theirs}`)
          if (theirs.replace(/<[^>]*>/g, '') && /<span style="[^"]*"><\/span>/.test(theirs)) wrong.push(`${key}: the service draws an empty run: ${theirs}`)
          if (now.height < 10) wrong.push(`${key}: no line: ${now.html}`)
        }
        if (key === 'Enter') block++
      }
      if (wrong.length) throw new Error(wrong.join('\n      '))
      return `${keys.join(', ')}${later ? `; waits for the service: ${later}` : ''}`
    }, 60_000)
  }
}
