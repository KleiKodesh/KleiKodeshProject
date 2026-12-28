/**
 * Keys beside text a paragraph shows and the file's text does not count (a tracked insertion, a content control), with a real browser's own
 * typing, in both views (notebook-scenario.mjs runs it on a notebook written with NESTED_NOTEBOOK's parts). An arrow goes over it once, a key
 * edits the text on the caret's side of it, a delete key never takes it, and in the file it stays as it was written.
 */
import { BREAK_NOTEBOOK } from './break-checks.mjs'

const run = (text) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const INSERTION = `<w:p>${run('ab')}<w:ins w:id="7" w:author="A" w:date="2026-01-01T00:00:00Z">${run(' new')}</w:ins>${run(' cd')}</w:p>`
const CONTROL = `<w:p>${run('ab')}<w:sdt><w:sdtPr><w:id w:val="8"/></w:sdtPr><w:sdtContent>${run(' new')}</w:sdtContent></w:sdt>${run(' cd')}</w:p>`
const SHOWN = 'ab new cd', LAST = 'last'
export const NESTED_NOTEBOOK = {
  '[Content_Types].xml': BREAK_NOTEBOOK['[Content_Types].xml'],
  '_rels/.rels': BREAK_NOTEBOOK['_rels/.rels'],
  'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run('first')}</w:p>${INSERTION}${CONTROL}<w:p>${run(LAST)}</w:p><w:sectPr/></w:body></w:document>`,
}
/** The paragraph's text with one letter for the nested text, and as it is shown. */
const NESTED = '#', HELD = `ab${NESTED} cd`, shownOf = (held) => held.replace(NESTED, ' new')
/** In the text before it, right before it, right behind it, in the text behind it. */
const PLACES = [1, 2, 3, 5]
/** What each key leaves at a place: paragraphs. */
const KEYS = {
  X: (at) => [`${HELD.slice(0, at)}X${HELD.slice(at)}`],
  Backspace: (at) => [HELD[at - 1] === NESTED ? HELD : HELD.slice(0, at - 1) + HELD.slice(at)],
  Delete: (at) => [HELD[at] === NESTED ? HELD : HELD.slice(0, at) + HELD.slice(at + 1)],
  'Control+Backspace': (at) => [{ 1: `b${NESTED} cd`, 2: `${NESTED} cd`, 3: HELD, 5: `ab${NESTED} d` }[at]],
  Enter: (at) => [HELD.slice(0, at), HELD.slice(at)],
}

/** Drives the keys; `savedXml` reads the file's document.xml, `saveAndReadXml` after a save. The notebook is shown, its text as written. */
export async function checkNestedKeys(page, waitFor, savedXml, saveAndReadXml) {
  // the body's own w:sectPr is a row too, the last one, drawn empty (DocxBodyBlockScanner.OnBodyChildStarted: kind Other): it holds no
  // paragraph, which is how the editor tells it (useFastDocViewEditor.ts kindDrawn). A paragraph a key adds is read, an empty one too
  const rows = () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')]
    .filter((root) => root.querySelector('p, h1, h2, h3, h4, h5, h6, .word-paragraph-block, td'))
    .map((root) => [root, root.closest('[data-index], .paged-block[data-block]')]).filter(([, row]) => row?.offsetParent)
    .map(([root, row]) => [Number(row.dataset.index ?? row.dataset.block), root.textContent.replace(/\u200b/g, '')]))
  const idle = () => waitFor('the editor idle', () => page.evaluate(() => window.__fastDocViewTest.state().editorIdle === true), 15_000)
  const reads = async (what, wanted) => {
    let got = null
    await idle()
    await waitFor(what, async () => { got = await rows(); return JSON.stringify(got) === JSON.stringify(wanted.map((text, index) => [index, text])) }, 10_000)
      .catch((error) => { throw new Error(`${error.message}: drawn ${JSON.stringify(got)}, want ${JSON.stringify(wanted)}`) })
  }
  const caret = () => page.evaluate(() => {
    const { focusNode, focusOffset } = getSelection()
    const element = focusNode?.nodeType === 1 ? focusNode : focusNode?.parentElement
    const root = element?.closest('[data-fast-doc-view-text-root]'), row = element?.closest('[data-index], .paged-block[data-block]')
    if (!root || !row) return null
    const before = document.createRange()
    before.setStart(root, 0); before.setEnd(focusNode, focusOffset)
    return { block: Number(row.dataset.index ?? row.dataset.block), offset: before.toString().replace(/\u200b/g, '').length }
  })
  /** The caret put there by a click and `steps` arrow keys, as a user does; `offset`: in the shown text. */
  const caretTo = async (block, steps, offset = steps) => {
    await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 10_000 })      // (it may lie over the text)
    const at = await page.evaluate((index) => {
      const root = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].find((one) => {
        const row = one.closest('[data-index], .paged-block[data-block]')
        return row?.offsetParent && Number(row.dataset.index ?? row.dataset.block) === index
      })
      const range = document.createRange(); range.selectNodeContents(root)
      const box = range.getBoundingClientRect()
      return { x: box.left + 3, y: box.top + box.height / 2 }
    }, block)
    await page.mouse.click(at.x, at.y)
    await page.keyboard.press('Home')
    for (let i = 0; i < steps; i++) await page.keyboard.press('ArrowRight')
    let got = null
    await waitFor('the caret', async () => { got = await caret(); return got?.block === block && got.offset === offset }, 10_000)
      .catch((error) => { throw new Error(`${error.message}: at ${JSON.stringify(got)}, want ${block}:${offset}`) })
  }

  const written = ['first', SHOWN, SHOWN, LAST]
  await idle()
  const opened = savedXml()
  if (opened !== NESTED_NOTEBOOK['word/document.xml']) throw new Error(`the file changed by being opened: ${opened}`)
  for (const pages of [false, true]) {
    const view = pages ? 'Pages view' : 'continuous view'
    await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), pages)
    await waitFor(view, () => page.evaluate((on) => [...document.querySelectorAll('.paged-block[data-block]')].some((one) => one.offsetParent) === on, pages), 30_000)
    await reads(view, written)
    // a plain paragraph takes the key: what the others below refuse is not a page that takes none
    await caretTo(3, 2); await page.keyboard.press('X')
    await reads(`${view}: a key in a plain paragraph`, ['first', SHOWN, SHOWN, 'laXst'])
    await page.keyboard.press('Backspace'); await reads(`${view}: Backspace in it`, written)
    for (const block of [1, 2])
      for (const at of PLACES)
        for (const [key, leaves] of Object.entries(KEYS)) {
          await caretTo(block, at, shownOf(HELD.slice(0, at)).length)
          await page.keyboard.press(key)
          const left = leaves(at), what = `${view}: ${key} at place ${at} of ${block}`
          await reads(what, written.flatMap((text, index) => index === block ? left.map(shownOf) : [text]))
          if (left[0] !== HELD) await page.keyboard.press('Control+z')
          await reads(`${what}, undone`, written)
        }
  }
  await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
  await waitFor('the continuous view', () => page.evaluate(() => ![...document.querySelectorAll('.paged-block[data-block]')].some((one) => one.offsetParent)), 30_000)
  await caretTo(3, LAST.length); await page.keyboard.press('Y')
  await reads('a key at the end', ['first', SHOWN, SHOWN, `${LAST}Y`])
  const saved = await saveAndReadXml()
  if (!saved.includes('Y</w:t>')) throw new Error(`the key is not in the file: ${saved}`)
  if (!saved.includes(INSERTION + CONTROL)) throw new Error(`the paragraphs are not as written: ${saved}`)
  if (saved.match(/<w:p[ >]/g).length !== written.length) throw new Error(`not ${written.length} paragraphs: ${saved}`)
  return `${2 * 2 * PLACES.length * Object.keys(KEYS).length} keys beside an insertion and a control: each on its side, the two as written in the file`
}
