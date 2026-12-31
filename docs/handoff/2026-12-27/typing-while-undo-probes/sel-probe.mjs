/** Letters typed and deleted in the second paragraph, then a selection from the first to its end: what is selected 0..600 ms after. */
export async function runSelProbe({ page, check, waitFor, root }, writeDocxParts, path) {
  const file = path.join(root, 'sel.docx'), head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${['השורה הראשונה', 'השורה השנייה', 'השורה השלישית'].map((t) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
  })
  await page.evaluate((p) => window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: 'sel', localFileName: 'sel.docx', localFilePath: p }), file)
  await waitFor('rows', () => page.evaluate(() => document.body.innerText.includes('השלישית')))
  await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
  return file
}
export const probe = (writeDocxParts, path) => async (tools) => {
  const { page, check, waitFor, log } = tools
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await runSelProbe(tools, writeDocxParts, path)
  await page.locator('[data-test="edit-file-enable"]:visible').click()
  await waitFor('editing', () => page.evaluate(() => !!document.querySelector('[contenteditable="true"] [data-fast-doc-view-text-root]')))
  await page.waitForTimeout(800)
  const at = (text, offset) => page.evaluate(([text, offset]) => {
    const roots = [...document.querySelectorAll('[contenteditable="true"] [data-fast-doc-view-text-root]')].filter((one) => one.offsetParent !== null)
    for (const root of roots) { const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.data.includes(text)) { const r = document.createRange(); const o = Math.min(offset < 0 ? n.data.length : offset, n.data.length); r.setStart(n, o); r.setEnd(n, o); const b = r.getBoundingClientRect(); return { x: b.left, y: b.top + b.height / 2 } } }
  }, [text, offset])
  const selected = () => page.evaluate(() => String(getSelection()))
  for (const how of ['keys', 'mouse', 'script']) { const lost = []
    for (let k = 0; k < 40; k++) {
    let p = await at('השורה השנייה', -1)
    await page.mouse.click(p.x, p.y)
    await page.keyboard.press('End')
    await page.keyboard.type('ח')
    await page.waitForTimeout(250)
    const a = await at('השורה הראשונה', 5), b = await at('השורה השנייה', 12)
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(k % 8 * 15)
    if (how === 'script') await page.evaluate(() => {
      const nodes = []; const walk = document.createTreeWalker(document.querySelector('[contenteditable="true"]'), NodeFilter.SHOW_TEXT); for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n)
      const a = nodes.find((n) => n.data.includes('הראשונה')), b = nodes.find((n) => n.data.includes('השנייה')); getSelection().setBaseAndExtent(a, 5, b, b.data.length) })
    else if (how === 'keys') await page.keyboard.press('Shift+ArrowUp')
    else { await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x + 4, b.y); await page.mouse.up() }
    const now = await selected(); await page.waitForTimeout(500); const later = await selected()
    if (now !== later || !now) lost.push([k % 8 * 15, now, later])
    await page.keyboard.press('ArrowDown')
    }
    log(`SEL ${how}: ${lost.length} of 40 changed: ${JSON.stringify(lost.slice(0, 4))}`)
  }
  await check('x', async () => 'ok')
}
