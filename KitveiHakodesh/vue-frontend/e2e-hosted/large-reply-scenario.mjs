/**
 * `large-reply` scenario of both rigs: an answer larger than the memory the host shares with the page (ServiceReplyBuffer.cs: 256 KB). The host
 * leaves it out of there and it comes as the ordinary message: drawn all the same, and the next answer that fits is read in its click's frame again.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'

const BUFFER = 256 * 1024, PARAGRAPHS = 6_000, LARGE = 3_000, LARGE_COUNT = 20
/** Paragraph `i`; those from LARGE on 20,000 letters each. */
const text = (i) => `שורה ${i} של טקסט${i >= LARGE && i < LARGE + LARGE_COUNT ? ' מילים לבדיקה'.repeat(1_540) : ''}`

export async function runLargeReply({ page, check, waitFor, root }) {
  const file = path.join(root, 'large-reply.docx')
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>${text(i)}</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  await check('large reply: a document open, the shared memory asked for', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete), 90_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await waitFor('rows', () => page.evaluate(() => /שורה \d/.test(document.querySelector('.fast-doc-view-scroller .windowed-scroller-row')?.textContent ?? '')), 30_000)
    // the jump is asked for in the click itself, as a heading of the side bar is; the sizes of the answers that come as messages are noted
    await page.evaluate(() => {
      const real = window.fetch.bind(window), rig = window.__largeReply = { sizes: [], to: null }
      window.fetch = async (...args) => { const answer = await real(...args); void answer.clone().arrayBuffer().then((bytes) => rig.sizes.push(bytes.byteLength), () => {}); return answer }
      document.addEventListener('pointerup', () => { if (rig.to !== null) void window.__fastDocViewTest.scrollToBlock(rig.to); rig.to = null })
    })
    return `${PARAGRAPHS} paragraphs`
  }, 180_000)

  /** A click that jumps to `block`: what came of it. */
  async function jump(block) {
    await page.waitForTimeout(800)
    const before = await page.evaluate((to) => { Object.assign(window.__largeReply, { sizes: [], to }); return { ...window.__khReplies } }, block)
    const box = await page.locator('.fast-doc-view-scroller:visible').boundingBox()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await waitFor(`paragraph ${block} drawn`, () => page.evaluate((wanted) => [...document.querySelectorAll('.fast-doc-view-scroller .windowed-scroller-row')].some((row) => row.textContent.startsWith(wanted)), text(block)), 20_000)
    await page.waitForTimeout(500)
    return page.evaluate((was) => ({ taken: window.__khReplies.taken - was.taken, missed: window.__khReplies.missed - was.missed, largest: Math.max(0, ...window.__largeReply.sizes) }), before)
  }
  const small = async (from) => {
    // (a busy machine's answer may miss one frame: one of five read there is enough to show that the way is open)
    const seen = []
    for (let i = 0; i < 5; i++) seen.push(await jump(from + i * 90))
    if (!seen.some((one) => one.taken > 0)) throw new Error(`no answer was read in its click's frame: ${JSON.stringify(seen)}`)
    return `${seen.filter((one) => one.taken > 0).length} of 5 read in the click's frame`
  }
  await check('large reply: answers that fit are read in the click\'s own frame', () => small(1_500))      // (far from the start: what stands near it is read when the document opens, and a jump there asks nothing)
  await check('large reply: one over 256 KB comes as the ordinary message, and is drawn', async () => {
    const seen = await jump(LARGE)
    if (seen.largest <= BUFFER) throw new Error(`the answer was no larger than the memory: ${JSON.stringify(seen)}`)
    if (seen.taken > 0 || seen.missed === 0) throw new Error(`it was not asked for in a click, or was read in the memory: ${JSON.stringify(seen)}`)
    return `${seen.largest} bytes`
  })
  await check('large reply: the next ones that fit are read in the frame again', () => small(4_200))
}
