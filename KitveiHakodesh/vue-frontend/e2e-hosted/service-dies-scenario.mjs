/**
 * `service-dies` scenario: the service ends as a crash ends it while the user types, and is started again. What was typed before, while it was gone and after it is back stands where it
 * was typed, in the page, in the other window and in the file; or the user is told, in plain words, which text was not kept.
 * In each case: letters `known` (the service has them), `taken` (the service has it, its answer is lost), `out` (sent, no answer: the service stands still), `waiting` (typed while that one is out), then it ends; `gone` is typed while
 * there is none, `back` once it is there again.
 */
import path from 'node:path'
import { readDocx, writeDocxParts } from './docx-files.mjs'
import { inWindowOfApp } from './windows-of-app.mjs'

const CASES = [
  { name: 'letters waiting, more typed while it is gone', out: 'A', waiting: 'BC', gone: 'DE', back: 'F' },
  { name: 'nothing waiting, typed while it is gone', known: 'A', gone: 'BCD', back: 'E' },
  { name: 'letters waiting, nothing typed till it is back', out: 'A', waiting: 'BC', back: 'DE' },
  { name: 'letters it had, one out, more while it is gone', known: 'AB', out: 'C', gone: 'DE', back: 'F' },
  { name: 'letters it had, nothing typed till it is back', known: 'AB', back: 'CD' },
  { name: 'only waiting', out: 'A', waiting: 'BC' },
  { name: 'only typed while it is gone', gone: 'ABC' },
  { name: 'a letter it has, its answer lost', taken: 'A' },
  { name: 'a letter it has, its answer lost, dies at once', taken: 'A', soon: true },
  { name: 'a letter it has, its answer lost, letters waiting', taken: 'A', waiting: 'BC' },
  { name: 'letters it had, one its answer lost, more waiting, typed while it is gone and after', known: 'AA', taken: 'A', waiting: 'A', gone: 'BA', back: 'A' },
]
const textOf = (i) => `alfa beta gama delta ${i}`
const AT = 9      // behind "beta"

export async function runServiceDies({ page, check, waitFor, root, log, holdService, serviceDies, connectAgain }) {
  if (!serviceDies) throw new Error('service-dies: this rig does not end the service')
  const file = path.join(root, 'service-dies.docx')
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const write = (file, texts) => writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${texts.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
  })
  write(file, CASES.map((_, i) => textOf(i)))
  // (it goes by itself once a call is answered, and may come back: neither is waited for)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click({ timeout: 2000 }).catch(() => {}), { noWaitAfter: true })
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const shown = (block) => page.evaluate((block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)?.textContent ?? '', block)
  const saved = () => readDocx(file).paragraphs

  await check('service dies: a document open for editing', async () => {
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete && now.editorIdle === true }, 60_000)
    // (the page takes up its tab's own view as it comes, after its editor says it is idle: a view set sooner is gone again)
    await waitFor('its text drawn', () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null)), 30_000)
    await page.evaluate(() => {
      window.__fastDocViewTest.setPagesView(false)
      window.__told = []
      new MutationObserver((records) => { for (const { addedNodes } of records) for (const node of addedNodes) { const text = node.querySelector?.('.toast-text')?.textContent ?? (node.matches?.('.toast-text') ? node.textContent : null); if (text) window.__told.push(text.trim()) } }).observe(document.body, { childList: true, subtree: true })
    })
    await waitFor('the rows', async () => (await shown(CASES.length - 1)) !== '', 30_000)
  })
  for (const [block, { name, known = '', taken = '', soon = false, out = '', waiting = '', gone = '', back = '' }] of CASES.entries()) await check(`service dies: ${name}`, async () => {
    const type = async (letters) => { for (const one of letters) { await page.keyboard.press(one); await page.waitForTimeout(30) } }
    const whole = known + taken + out + waiting + gone + back, was = textOf(block), wanted = was.slice(0, AT) + whole + was.slice(AT)
    await page.evaluate(([block, offset]) => {
      window.__told = []
      const root = document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`), text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode()
      root.closest('[contenteditable="true"]').focus()
      getSelection().collapse(text, offset)
    }, [block, AT])
    await page.waitForTimeout(500)
    await type(known)
    if (known) await page.waitForTimeout(1_500)
    if (taken) {
      await page.evaluate((letter) => {
        if (!window.__realFetch) {
          window.__realFetch = window.fetch
          window.fetch = async (input, init) => {
            let isIt = false
            try { const body = new TextDecoder('latin1').decode(init?.body); isIt = !!window.__cut && body.includes('fastDocViewEdit') && body.includes('text') && body.includes(window.__cut) && !body.includes('flush') } catch { /* no body */ }
            if (!isIt) return window.__realFetch(input, init)
            window.__cut = null
            window.__taken = (await window.__realFetch(input, init)).status
            await new Promise((go) => { window.__lose = go })
            throw new TypeError('Failed to fetch')
          }
        }
        window.__taken = null
        window.__cut = letter
      }, taken)
      await type(taken)
      await waitFor('the letter taken', () => page.evaluate(() => window.__taken !== null), 10_000, 5)
    }
    if (out) { holdService(true); await type(out); await page.waitForTimeout(1_200) }
    await type(waiting)
    if (taken && !soon) await page.waitForTimeout(1_200)
    await serviceDies(async () => { if (taken) await page.evaluate(() => window.__lose()); await type(gone); await page.waitForTimeout(300) })
    if (back) { await page.waitForTimeout(back.length > 1 ? 50 : 3_000); await type(back) }
    let now = null
    await waitFor('the edits made', async () => { now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 60_000)
    await page.waitForTimeout(1_000)
    const seen = await shown(block)
    await page.keyboard.press('Control+s')
    await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
    await page.waitForTimeout(500)
    const [inFile, told] = [saved()[block], await page.evaluate(() => window.__told)]
    log(`${name}: page "${seen}", file "${inFile}", told ${JSON.stringify(told)}`)
    if (seen !== wanted || inFile !== wanted) throw new Error(`wanted "${wanted}", the page "${seen}", the file "${inFile}", told ${JSON.stringify(told)}`)
    return `"${whole}"`
  }, 120_000)
  // an edit that takes text or changes its look, the service ending with no answer to it, whether it had made it or not: made once, nothing told, and the caret where the edit leaves it
  const WAS = ['one', 'alfa beta', 'three']
  const TAKES = [
    { name: 'a letter over two selected', keys: ['Shift+ArrowRight', 'Shift+ArrowRight', 'Z'], right: ['one', 'alfa ZYta', 'three'] }, { name: 'Ctrl+Delete', keys: ['Control+Delete'], right: ['one', 'alfa Y', 'three'] },
    { name: 'Backspace before the first letter', at: 0, keys: ['Backspace'], right: ['oneYalfa beta', 'three'] }, { name: 'a Backspace', keys: ['Backspace'], right: ['one', 'alfaYbeta', 'three'] },
    { name: 'bold', keys: ['Shift+ArrowRight', 'Control+b'], right: ['one', 'alfa Yeta', 'three'], isBold: true }, { name: 'an undo', before: 'X', keys: ['Control+z'], right: ['one', 'alfa Ybeta', 'three'] },
    { name: 'an Enter', keys: ['Enter'], right: ['one', 'alfa ', 'Ybeta', 'three'] },
  ]
  for (const isMade of [true, false]) for (const [index, { name, at = 5, before, keys, right, isBold }] of TAKES.entries()) await check(`service dies: ${name}, which it ${isMade ? 'had made' : 'never had'}, its answer lost`, async () => {
    const file = path.join(root, `service-dies-${isMade}-${index}.docx`)
    write(file, WAS)
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete && now.editorIdle === true }, 60_000)
    const row = page.locator('[data-index="1"]:visible [data-fast-doc-view-text-root]').first()
    await waitFor('its text drawn', () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null)), 30_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await row.waitFor({ timeout: 10_000 })
    await row.click({ position: { x: 3, y: 5 } })
    await page.keyboard.press('Home')
    for (let i = 0; i < at; i++) await page.keyboard.press('ArrowRight')
    if (before) await page.keyboard.press(before)
    await page.waitForTimeout(1_500)
    await page.evaluate((isMade) => {
      window.__told = []
      const real = window.fetch
      window.__taken = window.__lose = null
      window.fetch = async (input, init) => {
        let isIt = false
        try { const body = new TextDecoder('latin1').decode(init?.body); isIt = window.__taken === null && body.includes('fastDocViewEdit') && !/flush|start|History/.test(body) } catch { /* no body */ }
        if (!isIt) return real(input, init)
        window.__taken = 0
        if (isMade) window.__taken = (await real(input, init)).status
        await new Promise((go) => { window.__lose = go })
        window.fetch = real
        throw new TypeError('Failed to fetch')
      }
    }, isMade)
    for (const key of keys) await page.keyboard.press(key)
    await waitFor('the edit on its way', () => page.evaluate(() => !!window.__lose), 10_000, 5)
    await serviceDies(async () => { await page.evaluate(() => { window.__lose(); window.__lose = null }); await page.waitForTimeout(300) })
    await waitFor('the edit made', async () => { const now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 60_000)
    await page.waitForTimeout(500)
    await page.keyboard.press('Y')
    await page.waitForTimeout(1_000)
    const seen = await page.locator('[data-index]:visible [data-fast-doc-view-text-root]').allTextContents()
    await page.keyboard.press('Control+s')
    await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
    await page.waitForTimeout(500)
    const { paragraphs, documentXml } = readDocx(file), told = await page.evaluate(() => window.__told)
    log(`${name}: file ${JSON.stringify(paragraphs)}, told ${JSON.stringify(told)}`)
    if (JSON.stringify(paragraphs) !== JSON.stringify(right) || JSON.stringify(seen) !== JSON.stringify(right) || told.length > 0) throw new Error(`wanted ${JSON.stringify(right)}, the page ${JSON.stringify(seen)}, the file ${JSON.stringify(paragraphs)}, told ${JSON.stringify(told)}`)
    if (isBold && !/<w:b\/>/.test(documentXml)) throw new Error('not bold')
    return 'made once'
  }, 120_000)
  // longer than the app waits for it (20 s)
  const rows = () => page.locator('[data-index]:visible [data-fast-doc-view-text-root]').allTextContents()
  const caretInTwo = async (name) => {
    const file = path.join(root, name)
    write(file, ['one', 'two', 'three'])
    await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete && now.editorIdle === true }, 60_000)
    await page.evaluate(() => { window.__fastDocViewTest.setPagesView(false); window.__told = [] })
    await waitFor('the rows', async () => (await rows()).length >= 3, 30_000)
    await page.locator('[data-index="1"]:visible [data-fast-doc-view-text-root]').first().click({ position: { x: 3, y: 5 } })
    await page.keyboard.press('End')
    await page.waitForTimeout(300)
    return file
  }
  const typeFive = async () => { for (const key of ['Q', 'R', 'Enter', 'S', 'T']) { await page.keyboard.press(key); await page.waitForTimeout(40) } }
  await check('service dies: away for 25 s: what was typed meanwhile stays, and is made once it is back', async () => {
    const file = await caretInTwo('service-dies-long.docx')
    const right = JSON.stringify(['one', 'twoQR', 'ST', 'three'])
    let during = ''
    await serviceDies(async () => {
      await typeFive()
      await page.waitForTimeout(25_000)
      during = JSON.stringify(await rows())
    }, true)
    await waitFor('the edits made', async () => { const now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 60_000)
    const after = JSON.stringify(await rows()), told = await page.evaluate(() => window.__told)
    await page.keyboard.press('Control+s')
    await waitFor('the save', async () => (await state())?.isSaved === true, 20_000)
    const inFile = JSON.stringify(readDocx(file).paragraphs)
    if (during !== right || after !== right || inFile !== right || told.length) throw new Error(`wanted ${right}, while it was away ${during}, after ${after}, the file ${inFile}, told ${JSON.stringify(told)}`)
    return 'made once'
  }, 120_000)
  for (const at of ['fastDocViewOpen', 'fastDocViewEdit']) await check(`service dies: ended again as the file is opened again, at its ${at}: what was typed is made once, nothing told`, async () => {
    const file = await caretInTwo(`service-dies-again-${at}.docx`), right = JSON.stringify(['one', 'twoQR', 'ST', 'three'])
    // (from the first end on: the app has it back within 60 ms, and the page may open the file again before all five keys are pressed)
    let again = null, isOpened = false
    const endAgain = (request) => {
      if (again) return
      if (request.url().includes('op=fastDocViewOpen')) isOpened = true
      if (isOpened && request.url().includes(`op=${at}`)) again = serviceDies()
    }
    page.on('request', endAgain)
    try {
      await serviceDies(typeFive)
      await waitFor('the service ended again', async () => again !== null, 20_000, 5)
      await again
    } finally { page.off('request', endAgain) }
    await waitFor('the edits made', async () => { const now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 60_000)
    await page.waitForTimeout(500)
    await page.keyboard.press('Control+s')
    await waitFor('the save', async () => (await state())?.isSaved === true, 20_000)
    const seen = JSON.stringify(await rows()), inFile = JSON.stringify(readDocx(file).paragraphs), told = await page.evaluate(() => window.__told)
    if (seen !== right || inFile !== right || told.length) throw new Error(`wanted ${right}, the page ${seen}, the file ${inFile}, told ${JSON.stringify(told)}`)
    return 'made once'
  }, 120_000)
  // a close does not wait for a service that may never come: what could not be put in the document is told, the tab stays open
  await check('service dies: a tab closed while it is away for long tells what is lost, and does not hang', async () => {
    await caretInTwo('service-dies-close.docx')
    let toldAfter = 0
    await serviceDies(async () => {
      await typeFive()
      await page.waitForTimeout(22_000)
      if ((await page.evaluate(() => window.__told)).length) throw new Error('told before the close')
      const from = Date.now()
      await page.evaluate(() => { const { tabStore } = window.__khTest; tabStore.closeTab(tabStore.activeTabId) })
      await waitFor('the lost edits told', () => page.evaluate(() => window.__told.length > 0), 8_000)
      toldAfter = Date.now() - from
    }, true)
    return `told after ${toldAfter} ms: ${JSON.stringify(await page.evaluate(() => window.__told))}, open: ${await page.evaluate(() => window.__khTest.tabStore.tabs.some((tab) => tab.title === 'service-dies-close.docx'))}`
  }, 120_000)
  // 26 keys, letters, Enters and Backspaces by chance, the service ended at a random moment among them and away for a while: all of it stands, and undo and redo go back and forth over it
  const ROUNDS = Number(process.env.SERVICE_DIES_ROUNDS || 20), FROM = Number(process.env.SERVICE_DIES_FROM || 0)
  await check('service dies: at a random moment while the user types: every key made once, in its place, undone and made again', async () => {
    const wrong = []
    for (let round = FROM; round < FROM + ROUNDS; round++) {
      let seed = (round + 1) * 7919 + 13
      const next = () => (seed = seed * 16807 % 2147483647) / 2147483647, oneOf = (all) => all[Math.floor(next() * all.length)]
      const file = path.join(root, `service-dies-keys-${round}.docx`), was = ['one', 'alfa beta', 'three', 'four', 'five'], isPaged = round % 2 === 1
      write(file, was)
      await page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p }) }, file)
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete && now.editorIdle === true }, 60_000)
      await waitFor('its text drawn', () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root]')].some((one) => one.offsetParent !== null)), 30_000)
      await page.evaluate((isPaged) => { window.__fastDocViewTest.setPagesView(isPaged); window.__told = [] }, isPaged)
      const row = page.locator(isPaged ? '.paged-page:not([data-retiring]) .paged-block[data-block="1"]:visible' : '[data-index="1"]:visible [data-fast-doc-view-text-root]').first()
      await row.waitFor({ timeout: 15_000 })
      await page.waitForTimeout(300)
      await row.click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(300)
      const text = was.slice(), states = [JSON.stringify(text)], keys = []
      for (let block = 1, offset = 5; keys.length < 26;) {
        const chance = keys.length > 2 ? next() : 1
        if (chance < 0.1) { keys.push('Enter'); text.splice(block, 1, text[block].slice(0, offset), text[block].slice(offset)); block++; offset = 0 }
        else if (chance < 0.24) {
          keys.push('Backspace')
          if (offset > 0) { text[block] = text[block].slice(0, offset - 1) + text[block].slice(offset); offset-- }
          else { offset = text[block - 1].length; text.splice(block - 1, 2, text[block - 1] + text[block]); block-- }
        } else { const key = oneOf([...'QWERTYUIOPASDFGHJKL']); keys.push(key); text[block] = text[block].slice(0, offset) + key + text[block].slice(offset); offset++ }
        states.push(JSON.stringify(text))
      }
      const gap = [0, 15, 30, 60][round % 4], endsAt = Math.floor(next() * Math.max(60, 23 * gap)), away = oneOf([0, 100, 400, 900, 1_500, 3_000])
      const typing = (async () => { for (const key of keys) { await page.keyboard.press(key); if (gap) await page.waitForTimeout(gap) } })()
      await page.waitForTimeout(endsAt)
      await serviceDies(async () => { await page.waitForTimeout(away) })
      await typing
      const rest = async () => { await waitFor('the edits made', async () => { const now = await state(); return now?.editorIdle === true && !now.editorPendingInputs && !now.unacknowledgedDraws }, 60_000); await page.waitForTimeout(500) }
      const seen = () => page.evaluate((isPaged) => JSON.stringify([...document.querySelectorAll(isPaged ? '.paged-page:not([data-retiring]) .paged-block[data-block]' : '[data-index] [data-fast-doc-view-text-root]')]
        .filter((one) => one.offsetParent !== null).map((one) => one.textContent.replace(/\u200b/g, ''))), isPaged)
      const press = async (key, times) => { for (let i = 0; i < times; i++) { await page.keyboard.press(key); await page.waitForTimeout(30) } await rest() }
      await rest()
      const right = states.at(-1), typed = await seen(), told = await page.evaluate(() => window.__told.slice()), bad = []
      await press('Control+z', 1)
      const undone = await seen()
      await press('Control+z', 30)
      const allUndone = await seen()
      await press('Control+y', 31)
      const redone = await seen()
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
      await page.waitForTimeout(300)
      const inFile = JSON.stringify(readDocx(file).paragraphs)
      if (typed !== right) bad.push(`shown ${typed}`)
      if (!states.includes(undone) || undone === right) bad.push(`one undo ${undone}`)
      if (allUndone !== states[0]) bad.push(`all undone ${allUndone}`)
      if (redone !== right) bad.push(`made again ${redone}`)
      if (inFile !== right) bad.push(`the file ${inFile}`)
      if (bad.length) wrong.push(`${round}, ${isPaged ? 'Pages' : 'continuous'} view, ${gap} ms apart, ended at ${endsAt}, away ${away}: ${keys.join(' ')}: wanted ${right}, ${bad.join(', ')}, told ${JSON.stringify(told)}`)
    }
    if (wrong.length) throw new Error(`${wrong.length} of ${ROUNDS} wrong:\n      ${wrong.join('\n      ')}`)
    return `${ROUNDS} times`
  }, 560_000)
  await check('service dies: a window that only reads the file finds it first: both go on, and a letter over two selected is made', async () => {
    const name = 'service-dies-read', file = path.join(root, `${name}.docx`)
    write(file, [...WAS, ...Array.from({ length: 900 }, (_, i) => `line ${i}`)])
    const open = () => page.evaluate((p) => { const title = p.split(/[\\/]/).pop(); return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id }, file)
    const drawn = () => waitFor('its text drawn', () => page.evaluate(() => [...document.querySelectorAll('[data-fast-doc-view-text-root], .fast-doc-view-block-text')].some((one) => one.offsetParent !== null)), 30_000)
    const reads = await open()
    await waitFor('the index', async () => (await state())?.isIndexComplete, 60_000)
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await page.waitForTimeout(700)
    await page.evaluate((id) => { window.__khTest.tabStore.moveTabToWindow(id, null) }, reads)
    return await inWindowOfApp({ connectAgain, waitFor }, 'the reader\'s window', `() => document.title.includes('${name}') && !!document.querySelector('.fast-doc-view-block-text, .paged-block')`, async (other) => {
      await open()
      await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
      await waitFor('its text to edit', async () => { const now = await state(); return now?.isIndexComplete && now.editorIdle === true }, 60_000)
      await drawn()
      await page.evaluate(() => { window.__fastDocViewTest.setPagesView(false); window.__told = [] })
      const row = page.locator('[data-index="1"]:visible [data-fast-doc-view-text-root]').first()
      await row.click({ position: { x: 3, y: 5 } })
      await page.keyboard.press('Home')
      await page.keyboard.press('X')
      await page.waitForTimeout(1_500)
      // (selected before it ends; while it is gone the reader scrolls to rows it has not read, and then the letter is typed)
      await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Shift+ArrowRight')
      await page.waitForTimeout(300)
      // (a wheel does not reach the window over a second connection)
      const scrollTo = (top) => other.evaluate((top) => { let at = document.querySelector('.fast-doc-view-block-text'); while (at && !/auto|scroll/.test(at.ownerDocument.defaultView.getComputedStyle(at).overflowY)) at = at.parentElement; at.scrollTop = top }, top)
      // (the letter's edit comes to the service after the reader's read)
      await page.evaluate(() => {
        const real = window.fetch
        window.fetch = async (input, init) => {
          let isIt = false
          try { const body = new TextDecoder('latin1').decode(init?.body); isIt = body.includes('fastDocViewEdit') && !/flush|start|History/.test(body) } catch { /* no body */ }
          if (isIt) { window.fetch = real; await new Promise((go) => setTimeout(go, 3_000)) }
          return real(input, init)
        }
      })
      await serviceDies(async () => {
        await scrollTo(15_000)      // (the list grows as its end comes near)
        await page.waitForTimeout(200)
        await page.keyboard.press('Z')
        await page.waitForTimeout(200)
      })
      await waitFor('the rows the reader scrolled to', () => other.evaluate(() => [...document.querySelectorAll('.fast-doc-view-block-text')].some((one) => /^line 1\d\d/.test(one.textContent))), 20_000)
      await waitFor('the letter shown', () => page.evaluate(() => document.body.textContent.includes('XZfa')), 10_000)
      await page.waitForTimeout(1_000)
      const right = ['one', 'XZfa beta', 'three']
      await scrollTo(0)
      let there = null
      // (the reader shows it once the edit, held back above, is made)
      await waitFor('the letter shown there', async () => (there = await other.evaluate(() => [0, 1, 2].map((at) => document.querySelector(`[data-index="${at}"] .fast-doc-view-block-text`)?.textContent.replace(/\u200b/g, '').trim() ?? '')))[1] === right[1], 15_000).catch(() => {})
      await page.keyboard.press('Control+s')
      await waitFor('the save', async () => (await state())?.isSaved === true, 20_000).catch(() => {})
      await page.waitForTimeout(500)
      const paragraphs = readDocx(file).paragraphs.slice(0, 3), told = await page.evaluate(() => window.__told)
      if (JSON.stringify(paragraphs) !== JSON.stringify(right) || JSON.stringify(there) !== JSON.stringify(right) || told.length > 0) throw new Error(`wanted ${JSON.stringify(right)}, the file ${JSON.stringify(paragraphs)}, the other window ${JSON.stringify(there)}, told ${JSON.stringify(told)}`)
      return 'made, and shown there'
    })
  }, 120_000)
}
