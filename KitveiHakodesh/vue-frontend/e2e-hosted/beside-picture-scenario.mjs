/**
 * `beside-picture` scenario of both rigs: a paragraph that holds only a picture. The caret comes to it by an arrow from the paragraph before or behind, a letter, a while later two more: they
 * stand in the order typed, and one Backspace takes the last. In both views, left to right and right to left, the picture's run with a font of its own (L) and without (P). (A letter put into such a
 * run was in the picture itself, not shown, and the caret before it at the next drawing: "hig" for "ghi".)
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
/** `from`: paragraph and end the caret is put at, `keys`: from there to the picture (> forward in the text, < back), `is`: the paragraph then, P the picture. */
const WAYS = [
  { from: [0, 'End'], keys: ['>'], is: 'ghP' }, { from: [0, 'End'], keys: ['>', '>'], is: 'Pgh' }, { from: [2, 'Home'], keys: ['<'], is: 'Pgh' }, { from: [2, 'Home'], keys: ['<', '<'], is: 'ghP' },
]
/** Between the letters: the first is answered long before the next, or not at all. */
const GAPS = [0, 40, 400, 1_000]
const LOOK = '<w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr>'

export async function runBesidePicture({ page, check, waitFor, root }) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const picture = '<w:r><w:drawing><wp:inline><wp:extent cx="381000" cy="381000"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdPixel"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="381000" cy="381000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
  const write = (file, texts, isRtl) => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdPixel" Type="${rel}/image" Target="media/pixel.png"/></Relationships>`,
    'word/media/pixel.png': Buffer.from(PIXEL, 'base64'),
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${rel}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${texts.map((text) => `<w:p><w:pPr>${isRtl ? '<w:bidi/>' : ''}</w:pPr>${text === 'P' ? picture : text === 'L' ? picture.replace('<w:r>', `<w:r>${LOOK}`) : `<w:r>${isRtl ? '<w:rPr><w:rtl/></w:rPr>' : ''}<w:t>${text}</w:t></w:r>`}</w:p>`).join('')}</w:body></w:document>`,
  })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const settled = async () => {
    await page.waitForTimeout(180)      // (a letter the page drew is sent 100 ms after the last one)
    await waitFor('the edits made', async () => { const now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 30_000, 10)
  }
  /** The paragraph as the service has it. */
  const textNow = (block) => page.evaluate(async (block) => {
    const box = document.createElement('div')
    box.innerHTML = await window.__fastDocViewTest.blockFromService(block)
    for (const image of box.querySelectorAll('img')) image.replaceWith('P')
    return box.textContent.replace(/[\u200b\u200e\u200f]/g, '').trim()
  }, block)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const keyboard = await page.context().newCDPSession(page)
  /** A letter's key press (Playwright knows no Hebrew keys). */
  const type = async (key) => { for (const type of ['keyDown', 'keyUp']) await keyboard.send('Input.dispatchKeyEvent', { type, key, ...(type === 'keyDown' && { text: key }) }) }
  for (const isRtl of [false, true]) {
    const [g, h, i] = isRtl ? 'זחט' : 'ghi', words = isRtl ? ['אבגד', 'הווה'] : ['alfa', 'beta'], name = isRtl ? 'right to left' : 'left to right'
    // three paragraphs of its own for each time: only the first letter comes to a row nothing was done in
    const times = [false, true].flatMap((isPages) => WAYS.flatMap((way) => GAPS.flatMap((gap) => ['P', 'L'].map((picture) => ({ ...way, gap, isPages, picture }))))), texts = times.flatMap(({ picture }) => [words[0], picture, words[1]])
    let isOpen = false
    await check(`beside a picture: a document ${name}`, async () => {
      const file = path.join(root, `beside-picture-${isRtl}.docx`)
      write(file, texts, isRtl)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => (await state())?.editorIdle === true, 60_000)
      if (await textNow(1) !== 'P') throw new Error(`the picture's paragraph reads ${await textNow(1)}`)
      isOpen = true
    }, 90_000)
    if (!isOpen) continue
    for (const isPages of [false, true]) await check(`beside a picture: letters one after the other, ${isPages ? 'Pages' : 'continuous'} view, ${name}`, async () => {
      await page.evaluate((on) => window.__fastDocViewTest.setPagesView(on), isPages)
      await waitFor('the view', async () => { const now = await page.evaluate(() => window.__fastDocViewTest.pagesState()); return isPages ? (now?.mountedPages ?? 0) > 0 : now === null }, 30_000, 20)
      const wrong = []
      for (const [index, { from: [paragraph, end], keys, is, gap, picture, isPages: isIts }] of times.entries()) {
        if (isIts !== isPages) continue
        const first = index * 3, row = page.locator(`[data-index="${first + paragraph}"]:visible, .paged-page:not([data-retiring]) .paged-block[data-block="${first + paragraph}"]:visible`).first()
        await page.evaluate((block) => window.__fastDocViewTest.scrollToBlock(block), first)
        await row.click()
        await page.keyboard.press(end)
        await page.waitForTimeout(150)
        for (const key of keys) await page.keyboard.press((key === '>') === isRtl ? 'ArrowLeft' : 'ArrowRight')
        await page.waitForTimeout(150)
        await type(g)
        await page.waitForTimeout(gap)
        await type(h)
        await type(i)
        await page.waitForTimeout(gap)
        await page.keyboard.press('Backspace')
        await settled()
        const now = [], wanted = [words[0], is.replace('g', g).replace('h', h), words[1]].join('|')
        for (const block of [0, 1, 2]) now.push(await textNow(first + block))
        if (now.join('|') !== wanted) wrong.push(`${keys.join(' ')} from paragraph ${paragraph}, ${picture}, ${gap} ms: ${now.join('|')}, wanted ${wanted}`)
        if ((await state()).blockCount !== texts.length) throw new Error(`${(await state()).blockCount} blocks; ${wrong.join('; ')}`)
      }
      if (wrong.length) throw new Error(`${wrong.length} of ${times.length / 2} wrong:\n      ${wrong.join('\n      ')}`)
      return `${times.length / 2} times`
    }, 170_000)
  }
}
