import path from 'node:path'
import { writeDocxParts, readDocx } from '/home/user/KleiKodeshProject/KitveiHakodesh/vue-frontend/e2e-hosted/docx-files.mjs'
const run = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`, p = (inner, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${inner}</w:p>`
const chr = (t) => `<w:r><w:fldChar w:fldCharType="${t}"/></w:r>`, code = (t) => `<w:r><w:instrText xml:space="preserve">${t}</w:instrText></w:r>`
const SECT = '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
const field2 = p(run('field one ') + chr('begin') + code(' QUOTE "a" ') + chr('separate') + run('inside')) + p(run('still in') + chr('end') + run(' tail'))
const BODY = [p(run('alpha words')), p(run('section last'), SECT), p(run('after section')), field2, p(run('plain after field')),
  p(run('tracked ') + `<w:del w:id="7" w:author="a" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>gone</w:delText></w:r></w:del>` + run('rest')), p(run('plain after tracked')),
  p(run('page ') + chr('begin') + code(' PAGE ') + chr('separate') + run('1') + chr('end') + run(' done')), p(run('plain after page')),
  p(run('before control')), `<w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>${p(run('locked control'))}</w:sdtContent></w:sdt>`, p(run('after control')), p(run('omega words'))].join('')
export async function runRefused({ page, waitFor, root, check }) {
  const file = path.join(root, 'refused.docx'), head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const write = () => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${BODY}</w:body></w:document>` })
  write()
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await page.evaluate((f) => window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: 'refused', localFileName: 'refused.docx', localFilePath: f }), file)
  await waitFor('rows', () => page.evaluate(() => document.body.innerText.includes('alpha words')), 60000)
  await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
  await page.locator('[data-test="edit-file-enable"]:visible').click()
  await waitFor('editing', () => page.evaluate(() => !!document.querySelector('[contenteditable="true"] [data-fast-doc-view-text-root]')))
  await page.waitForTimeout(800)
  const idle = () => waitFor('idle', () => page.evaluate(() => window.__fastDocViewTest?.state()?.editorIdle !== false), 30000)
  const select = (from, a, to = from, b = a) => page.evaluate(([from, a, to, b]) => {
    const find = (t) => { for (const r of document.querySelectorAll('[contenteditable="true"] [data-fast-doc-view-text-root]')) { const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.includes(t)) return n } throw new Error('not drawn ' + t) }
    const x = find(from), y = find(to); x.parentElement.closest('[contenteditable="true"]').focus(); getSelection().setBaseAndExtent(x, a < 0 ? x.data.length : a, y, b < 0 ? y.data.length : b)
  }, [from, a, to, b])
  const shown = () => page.evaluate(() => [...document.querySelectorAll('[contenteditable="true"] .windowed-scroller-row')].map((r) => r.textContent.trim()))
  const toasts = () => page.evaluate(() => [...document.querySelectorAll('[class*="toast"]')].map((t) => t.textContent.trim()).filter(Boolean))
  await page.evaluate(() => { window.__told = []; new MutationObserver((records) => { for (const r of records) for (const n of [...r.addedNodes, r.type === 'characterData' ? r.target.parentElement : null]) { const t = n?.closest?.('[class*="toast"]') ?? n?.querySelector?.('[class*="toast"]') ?? n?.parentElement?.closest?.('[class*="toast"]'); if (t) window.__told.push(t.textContent.trim()) } }).observe(document.body, { subtree: true, childList: true, characterData: true }) })
  const CASES = [
    ['backspace after a section', ['after section', 0], ['Backspace']], ['delete before a section end', ['section last', -1], ['Delete']],
    ['delete over a section end', ['section last', 4, 'after section', 5], ['Delete']], ['type over a section end', ['section last', 4, 'after section', 5], ['q']],
    ['backspace inside a 2-paragraph field', ['still in', 0], ['Backspace']], ['enter inside a 2-paragraph field', ['still in', 3], ['Enter']], ['letter inside a 2-paragraph field', ['still in', 3], ['q']],
    ['delete one end of a field', ['still in', 3, 'plain after field', 5], ['Delete']], ['delete the other end', ['after section', 5, 'field one', 5], ['Delete']],
    ['delete over a tracked deletion', ['tracked', 3, 'plain after tracked', 5], ['Delete']], ['delete from a tracked deletion backwards', ['plain after field', 5, 'rest', 2], ['Delete']],
    ['join to a tracked deletion', ['plain after tracked', 0], ['Backspace']], ['delete over a page field', ['page ', 2, 'plain after page', 5], ['Delete']],
    ['backspace after a locked control', ['after control', 0], ['Backspace']], ['letter in a locked control', ['locked control', 3], ['q']], ['delete over a locked control', ['before control', 3, 'after control', 5], ['Delete']],
  ]
  for (const [name, at, keys] of CASES) {
    try {
      await select(...at); await page.waitForTimeout(350)
      await page.evaluate(() => { window.__toasts = []; window.__fdvEditGate = new Promise((go) => { window.__go = go }) })
      for (const key of keys) await page.keyboard.press(key)
      const drawn = await shown()
      await page.keyboard.type('XY'); await page.waitForTimeout(200); await page.keyboard.type('Z')
      const before = await shown()
      await page.evaluate(() => { window.__fdvEditGate = undefined; window.__go() })
      await page.waitForTimeout(700); await idle()
      const told = await page.evaluate(() => (window.__toasts ?? []).splice(0)), after = await shown()
      console.log(`CASE ${name}: drawnAtOnce=${JSON.stringify(drawn) !== JSON.stringify(before) || 1} letters drawn=${before.join('|').includes('XYZ')} kept=${/X/.test(after.join())}${/Y/.test(after.join())}${/Z/.test(after.join())} toasts=${JSON.stringify(told.map((t) => t.replace('לא ניתן לערוך כאן פסקה זו (יש בה מספור, שדה או תוכן מיוחד אחר). כדי לשנות אותה, פתחו את המחברת ב-Word.', 'CANNOT')))}`)
      console.log('     now: ' + after.filter((t) => /X|Y|Z/.test(t)).join(' | '))
    } catch (e) { console.log(`CASE ${name}: ERROR ${e.message.slice(0, 200)}`) }
    for (let i = 0; i < 8 && await page.locator('[data-test="ribbon-undo"]').first().isEnabled().catch(() => false); i++) { await page.keyboard.press('Control+z'); await page.waitForTimeout(200) }
    await page.waitForTimeout(6300)
    const left = await shown(); if (/[XYZ]/.test(left.join())) console.log('     NOT CLEAN ' + left.join('|'))
  }
}
