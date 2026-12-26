/**
 * `--field-typing` scenario of the hosted rig: a .docx whose body paragraphs hold fields, edited in the real desktop host in the
 * continuous and the Pages view: the caret goes over a number in one step, a click on either half of it stands on that side, letters are
 * typed on both sides, Backspace takes it alone, Enter splits beside it; a field that is text (ADDIN) loses its field to Backspace after it.
 * The saved file keeps the fields' codes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { readDocx, writeDocxParts } from './notebook-scenario.mjs'

const PARAGRAPHS = 400
/** A caption with a number, a paragraph with a field that is text, the first of a contents field over two paragraphs, a left to right caption. */
const CAPTION = 3, CITED = 5, CONTENTS = 7, LATIN = 10
const lineText = (i) => `שורה ${i}`

function writeDocument(file, scratch) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const run = (content) => `<w:r>${content}</w:r>`
  const text = (value) => run(`<w:t xml:space="preserve">${value}</w:t>`)
  const mark = (type) => run(`<w:fldChar w:fldCharType="${type}"/>`)
  const begin = (code) => `${mark('begin')}${run(`<w:instrText xml:space="preserve"> ${code} </w:instrText>`)}${mark('separate')}`
  const content = {
    [CAPTION]: `${text('איור ')}${begin('SEQ Figure \\* ARABIC')}${text('1')}${mark('end')}${text(' סוף')}`,
    [CITED]: `${text('ראה ')}${begin('ADDIN Cited')}${text('ספר')}${mark('end')}${text(' שם')}`,
    [CONTENTS]: `${begin('TOC \\o')}${text('תוכן א')}`,
    [CONTENTS + 1]: `${text('תוכן ב')}${mark('end')}`,
    [LATIN]: `${text('Figure ')}${begin('SEQ Latin \\* ARABIC')}${text('1')}${mark('end')}${text(' end')}`,
  }
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p>${i === LATIN ? '' : '<w:pPr><w:bidi/></w:pPr>'}${content[i] ?? text(lineText(i))}</w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  }, scratch)
}

export async function runFieldTyping({ page, check, waitFor, root, consoleErrors }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'field-typing.docx')
  const scratch = path.join(root, 'field-typing-scratch')
  fs.mkdirSync(scratch, { recursive: true })
  writeDocument(file, scratch)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** Runs `read(root of the block's text, its argument)` in the page. */
  const inBlock = (block, read, argument) => page.evaluate(([index, source, value]) => {
    const row = [...document.querySelectorAll(`[data-index="${index}"], .paged-page:not([data-retiring]) .paged-block[data-block="${index}"]`)].find((one) => one.offsetParent !== null)
    if (!row) return null
    const textRoot = row.matches('[data-fast-doc-view-text-root]') ? row : row.querySelector('[data-fast-doc-view-text-root]') ?? row
    return new Function('root', 'value', `return (${source})(root, value)`)(textRoot, value)
  }, [block, read.toString(), argument])
  const textOf = (block) => inBlock(block, (root) => root.textContent.replace(/[\u200b\u200e\u200f]/g, ''))
  async function shows(block, expected) {
    const began = Date.now()
    let last = null
    await waitFor(`"${expected}" in paragraph ${block}`, async () => (last = await textOf(block)) === expected, 10_000, 20).catch((e) => { throw new Error(`${e.message}: drawn "${last}"`) })
    return Date.now() - began
  }
  const idle = () => waitFor('the edits taken in', async () => (await state())?.editorIdle !== false, 30_000)
  const frame = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  /** The block's element stays the same one for ten frames: what an undo draws again is drawn (a double click over a redraw is no double click). */
  const drawnStill = async (block) => {
    await idle()
    await waitFor(`paragraph ${block} drawn`, () => inBlock(block, async (root) => {
      const field = root.querySelector('.field-object')
      for (let i = 0; i < 10; i++) await new Promise((done) => requestAnimationFrame(done))
      return field.isConnected
    }), 10_000, 20)
  }
  /** Where the letters are on the screen: the middle of the field's box, or of the text's `at`-th letter. */
  const boxOf = (block, selector) => inBlock(block, (root, wanted) => { const box = root.querySelector(wanted).getBoundingClientRect(); return { left: box.left, width: box.width, y: box.top + box.height / 2 } }, selector)
  const home = async (block) => {
    const box = await inBlock(block, (root) => { const box = root.getBoundingClientRect(); return { left: box.left, right: box.right, y: box.top + 8, isRtl: getComputedStyle(root).direction === 'rtl' } })
    await page.mouse.click(box.isRtl ? box.right - 3 : box.left + 3, box.y)
    await page.keyboard.press('Home')
    await frame()
  }
  /** A double click in the middle of the block's number selects it; not: where the selection is, and whether the block's elements were made anew under the click. */
  const selectsNumber = async (block, when) => {
    const box = await inBlock(block, (root) => {
      const field = root.querySelector('.field-object')
      window.__clicked = { root, field }
      const box = field.getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    await page.mouse.dblclick(box.x, box.y)
    const read = () => page.evaluate(() => {
      const selection = getSelection()
      const end = (node, offset) => `${node?.nodeName} "${(node?.textContent ?? '').slice(0, 30)}" ${offset}`
      return { text: selection.toString().replace(/[\u200b\u200e\u200f]/g, ''), ends: `${end(selection.anchorNode, selection.anchorOffset)} .. ${end(selection.focusNode, selection.focusOffset)}`,
        made: `the paragraph's element ${window.__clicked.root.isConnected ? 'stayed' : 'was made anew'}, the number's ${window.__clicked.field.isConnected ? 'stayed' : 'was made anew'}` }
    })
    await frame()
    const first = await read()
    await page.waitForTimeout(300)      // a page laid out after the click must not take the selection away
    const later = await read()
    for (const [at, now] of [['at once', first], ['300 ms later', later]])
      if (now.text !== '1') throw new Error(`${when}, a double click on the number selects "${now.text}" ${at} (${now.ends}; ${now.made})`)
  }
  const press = async (key, times = 1) => { for (let i = 0; i < times; i++) await page.keyboard.press(key); await frame() }
  const undoTo = async (block, expected) => {
    for (let i = 0; i < 8 && (await textOf(block)) !== expected; i++) { await idle(); await page.keyboard.press('Control+z'); await idle(); await frame() }
    await shows(block, expected)
  }

  await check('field typing: a document with fields in its paragraphs open for editing', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 90_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await waitFor('editing', async () => await page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible').count() > 0, 30_000)
    await idle()
    await shows(CAPTION, 'איור 1 סוף')
    return `${(await state()).blockCount} blocks`
  }, 180_000)

  for (const pages of [false, true]) {
    const view = pages ? 'Pages view' : 'continuous view'
    await check(`field typing: ${view}, letters and keys at a number`, async () => {
      await page.evaluate((p) => window.__fastDocViewTest.setPagesView(p), pages)
      await waitFor(`the ${view}`, async () => {
        const shown = await page.evaluate(() => window.__fastDocViewTest.pagesState())
        return pages ? (shown?.mountedPages ?? 0) > 0 : shown === null
      }, 60_000)
      const times = []
      for (const [block, before, after, forward] of [[CAPTION, 'איור ', ' סוף', 'ArrowLeft'], [LATIN, 'Figure ', ' end', 'ArrowRight']]) {
        const whole = `${before}1${after}`
        await shows(block, whole)
        await home(block)
        await press(forward, before.length)
        await page.keyboard.type('x')
        times.push(await shows(block, `${before}x1${after}`))
        await press(forward)
        await page.keyboard.type('y')
        times.push(await shows(block, `${before}x1y${after}`))
        await press('Backspace', 2)
        await shows(block, `${before}x${after}`)
        await undoTo(block, whole)
        // Enter on both sides, each undone
        await home(block)
        await press(forward, before.length)
        await press('Enter')
        await shows(block, before)
        await shows(block + 1, `1${after}`)
        await undoTo(block, whole)
        await home(block)
        await press(forward, before.length + 1)
        await press('Enter')
        await shows(block, `${before}1`)
        await undoTo(block, whole)
      }
      return `drawn after ${times.join(', ')} ms`
    }, 180_000)

    await check(`field typing: ${view}, the mouse at a number`, async () => {
      for (const [block, before, after, isRtl] of [[CAPTION, 'איור ', ' סוף', true], [LATIN, 'Figure ', ' end', false]]) {
        for (const half of ['left', 'right']) {
          await idle()
          const box = await boxOf(block, '.field-object')
          await page.mouse.click(box.left + box.width * (half === 'left' ? 0.2 : 0.8), box.y)
          await frame()
          await page.keyboard.type('x')
          const isBefore = (half === 'right') === isRtl
          await shows(block, isBefore ? `${before}x1${after}` : `${before}1x${after}`)
          await undoTo(block, `${before}1${after}`)
        }
        await drawnStill(block)
        await selectsNumber(block, 'at rest')
        await press('Delete')
        await shows(block, before + after)
        await undoTo(block, `${before}1${after}`)
      }
      return 'both sides, both directions'
    }, 180_000)

    await check(`field typing: ${view}, a double click on a number right after an undo`, async () => {
      const wrong = []
      for (const pause of [0, 20, 60, 150]) {
        await drawnStill(LATIN)
        await home(LATIN)
        await page.keyboard.type('x')
        await shows(LATIN, 'xFigure 1 end')
        await page.keyboard.press('Control+z')
        await shows(LATIN, 'Figure 1 end')
        if (pause) await page.waitForTimeout(pause)
        await selectsNumber(LATIN, `${pause} ms after the undo is drawn`).catch((e) => wrong.push(e.message))
      }
      if (wrong.length) throw new Error(wrong.join('; '))
      return 'four times'
    }, 60_000)

    await check(`field typing: ${view}, a field that is text: typed in, then taken by Backspace after it`, async () => {
      await home(CITED)
      await press('ArrowLeft', 5)
      await page.keyboard.type('x')
      await shows(CITED, 'ראה סxפר שם')
      await press('ArrowLeft', 2)
      if (await inBlock(CITED, (root) => root.querySelectorAll('.range-field').length) !== 1) throw new Error('the field has no element of its own')
      await press('Backspace')
      await waitFor('the field gone', async () => (await inBlock(CITED, (root) => root.querySelectorAll('.range-field').length)) === 0, 10_000, 20)
      await shows(CITED, 'ראה סxפר שם')
      await press('Backspace')
      await shows(CITED, 'ראה סxפ שם')
      await undoTo(CITED, 'ראה ספר שם')
      return 'ok'
    }, 120_000)

    await check(`field typing: ${view}, keys typed ahead after a field that is text: the letter, then the field, never the field's letters`, async () => {
      const fields = () => inBlock(CITED, (root) => root.querySelectorAll('.range-field').length)
      await idle()
      if (await fields() !== 1) throw new Error('the undo did not bring the field back')
      await home(CITED)
      await press('ArrowLeft', 7)
      // no wait between them: the second Backspace is asked before the first is drawn
      await Promise.all([page.keyboard.type('x'), page.keyboard.press('Backspace'), page.keyboard.press('Backspace')])
      await waitFor('the field gone', async () => await fields() === 0, 10_000, 20)
      await idle()
      await shows(CITED, 'ראה ספר שם')
      for (let i = 0; i < 6 && await fields() !== 1; i++) { await page.keyboard.press('Control+z'); await idle(); await frame() }
      await undoTo(CITED, 'ראה ספר שם')
      return 'ok'
    }, 60_000)

    await check(`field typing: ${view}, the first paragraph of a contents field is refused and the user told`, async () => {
      await home(CONTENTS)
      await page.keyboard.type('x')
      await waitFor('the notice', async () => await page.locator('.toast:visible').count() > 0, 10_000)
      await shows(CONTENTS, 'תוכן א')
      return await page.locator('.toast:visible').first().innerText()
    }, 60_000)
  }

  await check('field typing: the saved file keeps the fields', async () => {
    await home(CAPTION)
    await press('ArrowLeft', 6)
    await page.keyboard.type('ב')
    await shows(CAPTION, 'איור 1ב סוף')
    await idle()
    await page.keyboard.press('Control+s')
    let saved = null
    await waitFor('the save', async () => { try { saved = readDocx(file, scratch).documentXml } catch { return false } return saved.includes('ב סוף') || saved.includes('>ב<') }, 30_000, 500)
    for (const code of ['SEQ Figure \\* ARABIC', 'ADDIN Cited', 'TOC \\o', 'SEQ Latin \\* ARABIC']) if (saved.split(code).length !== 2) throw new Error(`the code "${code}" is not once in the file`)
    if (saved.split('w:fldCharType="begin"').length !== 5 || saved.split('w:fldCharType="end"').length !== 5) throw new Error('a field without its two ends')
    return 'four fields, whole'
  }, 60_000)

  await check('field typing: no console errors', async () => {
    const errors = consoleErrors.filter((e) => !/ResizeObserver loop completed|no seforim database is configured|no spell checking dictionary/.test(e))
    if (errors.length) throw new Error(errors.join(' | '))
    return 'none'
  })
}
