/**
 * `--format-two-windows` scenario of the hosted rig: a format the page draws at the key (useFastDocViewEditor.ts drawFormatHere) while the same document is edited in a second
 * window: letters of the other window waiting before and behind it, a selection there, a format drawn there too, a format whose text the other window took out (refused), undone
 * from the other window. Real keys in both windows; the edits are held back (`__fdvEditGate`), so that what crosses, crosses. Then the same in random order.
 * Paragraphs put in and taken out above a format on its way, refused then, or changing nothing. After each: both windows show what the service draws, every letter is beside
 * the word it was typed at, and the format is on its word alone. Then, frame by frame, that a format right after an Enter is drawn once and stays.
 */
import path from 'node:path'
import { writeDocxParts } from './docx-files.mjs'
import { addShownDifferently } from './shown-differently.mjs'
import { inWindowOfApp } from './windows-of-app.mjs'

const PARAGRAPHS = 10, ROUNDS = Number(process.env.FORMAT_WINDOWS_ROUNDS || 60), SEED = Number(process.env.FORMAT_WINDOWS_SEED || 5)
/** Every third paragraph is Hebrew, right to left (of one direction each: a click at a word's edge between two directions may be on either side of the line). */
const isHebrew = (block) => block % 3 === 1
const WORDS = 5, wordsOf = (block) => isHebrew(block) ? ['ספר', 'פרק', 'דבר', 'מקום', 'זמן'] : ['alfa', 'beta', 'gama', 'delta', 'omega']
/** Its last word is no other paragraph's: found by it, whatever its number is by then. */
const endOf = (block) => isHebrew(block) ? `סוף${'אבגדהוזחטי'[block]}` : `end${'abcdefghij'[block]}`
/** What is typed in a paragraph: `letters` (A to Z), or the Hebrew ones in their place. */
const typedIn = (block, letters) => isHebrew(block) ? [...letters].map((one) => String.fromCharCode(0x5d0 + one.charCodeAt(0) - 65)).join('') : letters
/** Its edit fails (the gate below). */
const REFUSED = 'Control+Shift+Equal'
const FORMATS = { [REFUSED]: 'raised', 'Control+b': 'bold', 'Control+i': 'italic', 'Control+u': 'underline' }

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const paragraph = (i) => `<w:p>${isHebrew(i) ? '<w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr>' : '<w:r>'}<w:t xml:space="preserve">${wordsOf(i).join(' ')} ${endOf(i)}</w:t></w:r></w:p>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${Array.from({ length: PARAGRAPHS }, (_, i) => paragraph(i)).join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

/** In each window: the rows, and where the mouse is pressed for a place in them. */
const helpers = () => {
  const row = (block) => document.querySelector(`[data-index="${block}"] [data-fast-doc-view-text-root]`)
  const place = (root, offset) => {
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node = texts.nextNode()
    for (; node && offset > node.length; node = texts.nextNode()) offset -= node.length
    return [node, offset]
  }
  window.__rigAt = (end) => Number([...document.querySelectorAll('[data-index]')].find((one) => one.querySelector('[data-fast-doc-view-text-root]')?.textContent.endsWith(end))?.dataset.index ?? -1)
  window.__rigHtml = (block) => row(block)?.innerHTML ?? null
  /** Where the mouse is pressed to stand at `offset` of a paragraph: the edge of the letter `beside` it (-1 before, 0 after). */
  window.__rigPoint = (block, offset, beside) => {
    const root = row(block), range = document.createRange()
    root.scrollIntoView({ block: 'nearest' })
    range.setStart(...place(root, offset + beside + 1))
    range.setStart(range.startContainer, range.startOffset - 1)
    range.setEnd(...place(root, offset + beside + 1))
    const box = range.getBoundingClientRect()
    return { x: beside < 0 === (getComputedStyle(range.startContainer.parentElement).direction === 'ltr') ? box.right - box.width / 4 : box.left + box.width / 4, y: box.top + box.height / 2 }
  }
}

export async function runFormatTwoWindows({ page, check, waitFor, root, log, connectAgain }) {
  const file = path.join(root, 'format-two-windows.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const openTab = () => page.evaluate((p) => {
    const title = p.split(/[\\/]/).pop()
    return window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title, localFileName: title, localFilePath: p, windowKey: '' }).id
  }, file)
  const ready = (what) => waitFor(what, async () => { const now = await state(); return now?.isIndexComplete && now.blockCount >= PARAGRAPHS && now.editorIdle === true }, 60_000)
  let isOpen = false
  await check('format in two windows: the document open for editing in both', async () => {
    const first = await openTab()
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await ready('the document open for editing')
    // (as held-enter-scenario.mjs: a tab not shown has no view, so each hook is taken once its view is there to stay)
    await page.evaluate(() => { window.__firstHook = window.__fastDocViewTest })
    await openTab()
    await waitFor('the second view', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__firstHook), 60_000)
    await page.evaluate(() => { const { tabStore } = window.__khTest; window.__firstHook = window.__fastDocViewTest; tabStore.moveTabToWindow(tabStore.tabs.at(-1).id, null) })
    await waitFor('the view in the second window', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__firstHook), 60_000)
    await ready('its text to edit')
    await page.evaluate(() => window.__fastDocViewTest.setPagesView(false))
    await page.evaluate((id) => { window.__hooks = [null, window.__fastDocViewTest]; window.__khTest.tabStore.activeTabId = id }, first)
    await waitFor('the first tab shown again', () => page.evaluate(() => !!window.__fastDocViewTest && window.__fastDocViewTest !== window.__hooks[1]), 60_000)
    await ready('its text to edit')
    await page.evaluate(() => { window.__hooks[0] = window.__fastDocViewTest; window.__fastDocViewTest.setPagesView(false) })
    await waitFor('the rows', () => page.evaluate((count) => document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]').length >= count, PARAGRAPHS), 30_000)
    await addShownDifferently(page, [160, 330, 700])
    isOpen = true
  })
  if (!isOpen) return

  await inWindowOfApp({ connectAgain, waitFor }, 'the second window', () => !!document.querySelector('[data-fast-doc-view-text-root]'), async (other) => {
    const windows = [page, other]
    for (const one of windows) await one.evaluate(helpers)
    await waitFor('the rows there', () => other.evaluate((count) => document.querySelectorAll('[data-index] [data-fast-doc-view-text-root]').length >= count, PARAGRAPHS), 30_000)
    /** What the document holds: each word with what was typed right after it, and its look; `null`: taken out. */
    let words = Array.from({ length: PARAGRAPHS }, (_, block) => wordsOf(block).map((word) => ({ word, typed: '', bold: false, italic: false, underline: false, isGone: false })))
    const textOf = (block) => `${words[block].map(({ word, typed, isGone }) => (isGone ? '' : word) + typed).join(' ')} ${endOf(block)}`
    /** Not shown yet when both windows said they were settled: [where, ms, what]. */
    const late = []
    /** Every edit waits from now on (REFUSED: it fails in its turn, held or not). */
    const hold = () => page.evaluate(() => { window.__rigHeld = new Promise((go) => { window.__rigAnswer = go }) })
    const letGo = () => page.evaluate(() => { window.__rigHeld = undefined; window.__rigAnswer?.() })
    await page.evaluate(() => { window.__fdvEditGate = async (action) => { if (window.__rigHeld) await window.__rigHeld; if (action.action === window.__rigRefused) { window.__rigRefused = null; throw new Error('refused by the test') } if (action.vertAlign !== undefined) throw new Error('refused by the test') } })
    const settled = async () => {
      let quiet = 0
      await waitFor('both windows settled', async () => {
        const isQuiet = await page.evaluate(() => window.__hooks.every((one) => { const now = one.state(); return now.editorIdle === true && now.isSaved !== null && !now.asksUnderWay && !now.unacknowledgedDraws && !now.editorPendingInputs }))
        quiet = isQuiet ? quiet + 1 : 0
        return quiet >= 3
      }, 30_000, 50)
    }
    /** The number a window has for a paragraph now; -1: not drawn there. */
    const rowOf = (at, block) => windows[at].evaluate((end) => window.__rigAt(end), endOf(block))
    /** A word selected in a window by what stands there now; `atEnd`: the caret after it and what is typed there. False: the window does not have it. */
    const select = async (at, block, index, atEnd = false, tries = 3) => {
      const { word } = words[block][index]
      // (by its end each time, never by a number looked up before: the other window's Enter moves the rows between two looks)
      const html = await windows[at].evaluate((end) => window.__rigHtml(window.__rigAt(end)), endOf(block))
      const text = html === null ? '' : await page.evaluate((h) => new DOMParser().parseFromString(h, 'text/html').body.textContent, html)
      const from = text.indexOf(word)
      if (from < 0) return false
      const end = from + word.length + /^[^ ]*/.exec(text.slice(from + word.length))[0].length
      const press = async (offset, beside) => {
        const point = await windows[at].evaluate(([end, o, side]) => { try { return window.__rigPoint(window.__rigAt(end), o, side) } catch { return null } }, [endOf(block), offset, beside])      // (null: its row was drawn again since the look)
        if (point) await windows[at].mouse.click(point.x, point.y)
        return !!point
      }
      if (atEnd) {
        if (!await press(end, -1) && tries > 1) return select(at, block, index, atEnd, tries - 1)
        const stands = await windows[at].evaluate(() => { const { focusNode, focusOffset } = getSelection(), before = document.createRange(); const own = focusNode.parentElement.closest('[data-fast-doc-view-text-root]') ?? focusNode; before.selectNodeContents(own); before.setEnd(focusNode, focusOffset); return [String(before), own.textContent] })
        if (!stands[0].endsWith(text.slice(from, end)) || !stands[1].endsWith(endOf(block))) {
          if (tries > 1) return select(at, block, index, atEnd, tries - 1)      // (its row was drawn again between the look and the click)
          throw new Error(`the mouse put the caret after "${stands[0]}", not "${text.slice(from, end)}", in window ${at + 1}`)
        }
      }
      else {
        await press(from, 0)
        await windows[at].keyboard.down('Shift')
        await press(from + word.length, -1)
        await windows[at].keyboard.up('Shift')
        const now = await selected(at)
        if (now !== word && tries > 1) return select(at, block, index, atEnd, tries - 1)
        if (now !== word) throw new Error(`the mouse selected "${now}", not "${word}", in window ${at + 1}`)
      }
      await windows[at].waitForTimeout(40)
      return true
    }
    const selected = (at) => windows[at].evaluate(() => String(getSelection()))
    const format = async (at, block, index, key) => {
      if (!await select(at, block, index)) return false
      await windows[at].keyboard.press(key)
      return true
    }
    const type = async (at, block, index, letters) => {
      if (!await select(at, block, index, true)) return false
      await windows[at].keyboard.type(typedIn(block, letters))
      words[block][index].typed += typedIn(block, letters)
      return true
    }
    /** The caret at a paragraph's start, by the mouse, then a key there: Enter puts an empty paragraph above it, Backspace takes one out. */
    const atStart = async (at, block, key) => {
      const look = () => windows[at].evaluate((end) => { try { return window.__rigPoint(window.__rigAt(end), 0, 0) } catch { return null } }, endOf(block))
      let point = await look()
      for (let tries = 0; !point && tries < 20; tries++) { await windows[at].waitForTimeout(20); point = await look() }      // (its row is being drawn again)
      if (!point) throw new Error(`no paragraph "${endOf(block)}" in window ${at + 1}`)
      const { x, y } = point
      await windows[at].mouse.click(x, y)
      await windows[at].waitForTimeout(40)
      await windows[at].keyboard.press(key)
    }
    /** Both windows show what the service draws; `model`: the text and the looks are what was done. */
    const compare = async (what, model = true, isAgain = false) => {
      await settled()
      const blocks = (await state()).blockCount
      const shown = await Promise.all(windows.map((one) => one.evaluate((count) => Array.from({ length: count }, (_, b) => window.__rigHtml(b)), blocks)))
      const wrong = await page.evaluate(async ([shown, count]) => {
        const text = (html) => new DOMParser().parseFromString(html ?? '', 'text/html').body.textContent, wrong = [], theirs = []
        for (let b = 0; b < count; b++) {
          const html = await window.__hooks[0].blockFromService(b)
          theirs.push(html)
          shown.forEach((rows, at) => {
            if (text(rows[b]) !== text(html)) wrong.push(`window ${at + 1}, paragraph ${b}: "${text(rows[b])}", the service "${text(html)}"`)
            else if (!/<\w/.test(html ?? '') || !/<\w/.test(rows[b] ?? '')) { if ((rows[b] ?? '') !== (html ?? '')) wrong.push(`window ${at + 1}, block ${b}: ${JSON.stringify([rows[b], html])}`) }      // (a block with nothing in it)
            else { const differs = window.__rigShownDifferently(rows[b], html); if (differs) wrong.push(`window ${at + 1}, paragraph ${b} looks otherwise: ${JSON.stringify({ differs, mine: rows[b], theirs: html })}`) }
          })
        }
        return { wrong, theirs }
      }, [shown, blocks])
      const problems = wrong.wrong
      const lettersOf = (htmls) => page.evaluate((htmls) => htmls.map((html) => {
          const holder = document.createElement('div')
          holder.innerHTML = html ?? ''
          document.body.append(holder)
          const letters = [], texts = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
          for (let node = texts.nextNode(); node; node = texts.nextNode()) {
            const { fontWeight, fontStyle } = getComputedStyle(node.parentElement)
            let isUnderlined = false
            for (let one = node.parentElement; one !== holder; one = one.parentElement) isUnderlined ||= getComputedStyle(one).textDecorationLine.includes('underline')
            for (const letter of node.data) letters.push([letter, Number(fontWeight) >= 600, fontStyle === 'italic', isUnderlined])
          }
          holder.remove()
          return letters
        }), htmls)
      const looks = await lettersOf(wrong.theirs)
      for (const [at, rows] of shown.entries()) for (const [b, letters] of (await lettersOf(rows)).entries()) {
        const other = letters.findIndex((one, i) => JSON.stringify(one) !== JSON.stringify(looks[b][i]))
        if (other >= 0) problems.push(`window ${at + 1}, paragraph ${b}, letter ${other}: ${JSON.stringify(letters[other])}, the service ${JSON.stringify(looks[b][other])}`)
      }
      if (model) {
        for (const block of words.keys()) {
          const letters = looks.find((one) => one.map(([letter]) => letter).join('').endsWith(endOf(block))) ?? []
          const text = letters.map(([letter]) => letter).join('')
          if (text !== textOf(block)) { problems.push(`paragraph ${block}: "${text}", expected "${textOf(block)}"`); continue }
          for (const { word, isGone, bold, italic, underline } of words[block]) {
            if (isGone) continue
            const from = text.indexOf(word), bad = letters.slice(from, from + word.length).find(([, b, i, u]) => b !== bold || i !== italic || u !== underline)
            if (bad) problems.push(`paragraph ${block}, "${word}": ${JSON.stringify(bad)}, expected ${JSON.stringify({ bold, italic, underline })}`)
          }
        }
      }
      if (problems.length > 0 && !isAgain) {
        // late, or so for good
        const from = Date.now()
        for (let isRight = false; !isRight;) {
          try { await compare(`${what}, and still ${Date.now() - from} ms later`, model, true); isRight = true } catch (error) { if (Date.now() - from > 1500) throw error }
        }
        late.push([what, Date.now() - from, problems[0]])
        problems.length = 0
      }
      if (problems.length > 0) throw new Error(`${what}: ${problems.slice(0, 4).join('; ')}`)
    }
    const drawnAtKey = (at, block, index, key) => windows[at].evaluate(([b, word, look]) => {
      const holder = document.querySelector(`[data-index="${window.__rigAt(b)}"] [data-fast-doc-view-text-root]`), texts = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
      for (let node = texts.nextNode(); node; node = texts.nextNode()) if (node.data.includes(word)) {
        const { fontWeight, fontStyle, verticalAlign } = getComputedStyle(node.parentElement)
        return look === 'raised' ? verticalAlign !== 'baseline' : look === 'bold' ? Number(fontWeight) >= 600 : look === 'italic' ? fontStyle === 'italic' : node.parentElement.outerHTML.includes('underline')
      }
      return null
    }, [endOf(block), words[block][index].word, FORMATS[key]])
    const toggled = (block, index, key) => { words[block][index][FORMATS[key]] = !words[block][index][FORMATS[key]] }
    const step = (name, work) => check(`format in two windows: ${name}`, async () => { try { return await work() } finally { await letGo() } }, 120_000)

    await step('letters typed in the other window wait before the word, then it is formatted here', async () => {
      await hold()
      await type(1, 0, 0, 'XY')
      await format(0, 0, 2, 'Control+b')
      toggled(0, 2, 'Control+b')
      await page.waitForTimeout(60)
      if (!await drawnAtKey(0, 0, 2, 'Control+b')) throw new Error('not drawn at the key')
      await letGo()
      await compare('after')
      if (await selected(0) !== 'gama') throw new Error(`selected here: "${await selected(0)}"`)
    })
    await step('a format is made, then letters typed in the other window before its word: it stays selected here, and the next format is over it', async () => {
      await type(1, 0, 0, 'Z')
      await compare('typed there')
      if (await selected(0) !== 'gama') throw new Error(`selected here: "${await selected(0)}"`)
      await page.keyboard.press('Control+i')
      toggled(0, 2, 'Control+i')
      await compare('formatted again')
      if (await selected(0) !== 'gama') throw new Error(`selected here after the second: "${await selected(0)}"`)
      await page.keyboard.press('Control+i')
      toggled(0, 2, 'Control+i')
      await compare('and back')
    })
    await step('formatted here, then letters typed in the other window before the word and right after it', async () => {
      await hold()
      await format(0, 1, 2, 'Control+i')
      toggled(1, 2, 'Control+i')
      await type(1, 1, 0, 'KL')
      await type(1, 1, 2, 'M')
      await page.waitForTimeout(60)
      await letGo()
      await compare('after')
    })
    await step('a selection in the other window stays on its word, and what is typed over it goes there', async () => {
      await select(1, 2, 3)
      await hold()
      await format(0, 2, 3, 'Control+b')
      toggled(2, 3, 'Control+b')
      await format(0, 2, 1, 'Control+Shift+Period')
      await letGo()
      await compare('after')
      if (await selected(1) !== 'delta') throw new Error(`selected there: "${await selected(1)}"`)
      await other.keyboard.type('Q')
      Object.assign(words[2][3], { isGone: true, typed: 'Q' })
      await compare('typed over it')
    })
    await step('both windows format in one paragraph, words apart and the same word', async () => {
      await hold()
      await format(0, 3, 1, 'Control+b')
      toggled(3, 1, 'Control+b')
      await format(1, 3, 3, 'Control+u')
      toggled(3, 3, 'Control+u')
      await format(1, 3, 1, 'Control+i')
      toggled(3, 1, 'Control+i')
      await letGo()
      await compare('after')
    })
    await step('the word is taken out in the other window, then formatted here: refused, and nothing drawn stays', async () => {
      await hold()
      await select(1, 4, 2)
      await other.keyboard.press('Delete')
      words[4][2].isGone = true
      await format(0, 4, 2, 'Control+b')
      await format(0, 4, 4, 'Control+i')
      toggled(4, 4, 'Control+i')
      await letGo()
      await compare('after')
      await format(0, 4, 0, 'Control+u')
      toggled(4, 0, 'Control+u')
      await type(1, 4, 1, 'Z')
      await compare('edited after it')
    })
    await step('undone from the other window, one step after the other, and all of it made again', async () => {
      const before = words
      for (let i = 0; i < 24; i++) { await other.keyboard.press('Control+z'); await compare(`undo ${i + 1}`, false) }
      words = Array.from({ length: PARAGRAPHS }, (_, block) => wordsOf(block).map((word) => ({ word, typed: '', bold: false, italic: false, underline: false, isGone: false })))
      await compare('all undone')
      for (let i = 0; i < 24; i++) { await page.keyboard.press('Control+y'); await compare(`redo ${i + 1}`, false) }
      words = before
      await compare('all made again')
    })
    for (const [what, key, back] of [['added', 'Enter', 'Backspace'], ['taken out', 'Backspace', 'Enter']]) {
      await step(`a paragraph ${what} above in the other window, waiting; then a format drawn here is refused, and one is made`, async () => {
        if (key === 'Backspace') { await atStart(1, 0, 'Enter'); await compare('a paragraph more') }
        await hold()
        await atStart(1, 0, key)
        await select(0, 5, 1)
        await page.keyboard.press(REFUSED)
        await page.waitForTimeout(60)
        if (!await drawnAtKey(0, 5, 1, REFUSED)) throw new Error('not drawn at the key')
        await format(0, 6, 3, 'Control+b')
        toggled(6, 3, 'Control+b')
        await format(1, 7, 0, REFUSED)
        await letGo()
        await compare('after')
        if (back === 'Backspace') { await atStart(0, 0, back); await compare('as it was') }
      })
      await step(`a paragraph ${what} above and a word formatted in the other window, waiting; the same format drawn here changes nothing`, async () => {
        const index = key === 'Enter' ? 0 : 4
        if (key === 'Backspace') { await atStart(1, 0, 'Enter'); await compare('a paragraph more') }
        await hold()
        await atStart(1, 0, key)
        await format(1, 6, index, 'Control+i')
        await format(0, 6, index, 'Control+i')
        toggled(6, index, 'Control+i')
        await page.waitForTimeout(60)
        if (!await drawnAtKey(0, 6, index, 'Control+i')) throw new Error('not drawn at the key')
        await letGo()
        await compare('after')
        if (back === 'Backspace') { await atStart(0, 0, back); await compare('as it was') }
      })
    }
    for (const [what, key, refuse] of [
      ['a cut the clipboard refuses', 'Control+x', () => page.evaluate(() => { const { clipboard } = navigator; window.__rigClipboard ??= { write: clipboard.write.bind(clipboard), writeText: clipboard.writeText.bind(clipboard) }; clipboard.write = clipboard.writeText = async () => { throw new DOMException('refused by the test', 'NotAllowedError') } })],
      ['a cut the service refuses', 'Control+x', () => page.evaluate(() => { window.__rigRefused = 'replace' })],
      ['a paste the service refuses', 'Control+v', () => page.evaluate(async () => { await navigator.clipboard.writeText('new'); window.__rigRefused = 'replace' })],
    ]) await step(`${what}, over paragraphs, behind a format and the other window's Enter that wait: the text stays, the letters typed behind it go after it`, async () => {
      await hold()
      await atStart(1, 0, 'Enter')
      await select(0, 5, 1)
      const to = await page.evaluate(([b, end]) => window.__rigPoint(b, end, -1), [await rowOf(0, 7), (await page.evaluate((b) => window.__rigHtml(b), await rowOf(0, 7)).then((html) => html.replace(/<[^>]*>/g, ''))).indexOf(words[7][3].word) + words[7][3].word.length])
      await page.keyboard.down('Shift')
      await page.mouse.click(to.x, to.y)
      await page.keyboard.up('Shift')
      await page.waitForTimeout(40)
      const isOn = !words[5][1].underline
      await page.keyboard.press('Control+u')
      for (const [block, from, last] of [[5, 1, 4], [6, 0, 4], [7, 0, 3]]) for (let index = from; index <= last; index++) words[block][index].underline = isOn
      await refuse()
      await page.keyboard.press(key)
      await page.keyboard.type(typedIn(7, 'EF'))
      await page.waitForTimeout(60)
      await letGo()
      words[7][3].typed = typedIn(7, 'EF') + words[7][3].typed
      await compare('after')
      await page.keyboard.type(typedIn(7, 'G'))
      words[7][3].typed = typedIn(7, 'EFG') + words[7][3].typed.slice(2)
      await compare('one letter more')
      await page.evaluate(() => { if (window.__rigClipboard) Object.assign(navigator.clipboard, window.__rigClipboard) })
      await atStart(0, 0, 'Backspace')
      await compare('as it was')
    })
    await step('a paragraph joined, or cut into, in the other window, then a word of it formatted here: made', async () => {
      const block = 6, refusedOnes = []
      let count = 0
      const endPoint = async (at, b, index) => {
        const html = await windows[at].evaluate((end) => window.__rigHtml(window.__rigAt(end)), endOf(b)), text = html.replace(/<[^>]*>/g, ''), { word, typed } = words[b][index]
        return windows[at].evaluate(([end, offset]) => window.__rigPoint(window.__rigAt(end), offset, -1), [endOf(b), text.indexOf(word) + word.length + typed.length])
      }
      const joins = {
        'joined to the one before': () => atStart(1, block, 'Backspace'),
        'the next one joined to it': () => atStart(1, block + 1, 'Backspace'),
        'cut from the one before into it': async () => {
          await select(1, block - 1, 3)
          const to = await endPoint(1, block, 0)
          await other.keyboard.down('Shift')
          await other.mouse.click(to.x, to.y)
          await other.keyboard.up('Shift')
          await other.waitForTimeout(40)
          await other.keyboard.press('Delete')
        },
      }
      const { word } = words[block][2]
      /** The word's look in the file. */
      const lookInFile = async (look) => {
        const blocks = (await state()).blockCount
        return page.evaluate(async ([blocks, before, word, look]) => {
          for (let b = 0; b < blocks; b++) {
            const holder = document.createElement('div')
            holder.innerHTML = await window.__hooks[0].blockFromService(b) ?? ''
            // (paragraph 6 is the only one of its kind near it: the word next to what tells it, joined or not)
            if (!holder.textContent.includes(before)) continue
            document.body.append(holder)
            const texts = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT), at = holder.textContent.lastIndexOf(word, holder.textContent.indexOf(before))
            let passed = 0, is = null
            for (let node = texts.nextNode(); node; passed += node.length, node = texts.nextNode()) if (at >= passed && at < passed + node.length) {
              const { fontWeight, fontStyle } = getComputedStyle(node.parentElement)
              is = look === 'bold' ? Number(fontWeight) >= 600 : fontStyle === 'italic'
              break
            }
            holder.remove()
            return is
          }
          return null
        }, [blocks, endOf(block), word, look])
      }
      const whole = (await state()).blockCount
      for (const [what, join] of Object.entries(joins)) for (const key of ['Control+b', 'Control+i']) for (const wait of ['held', 8, 25, 44]) {
        const wanted = !words[block][2][FORMATS[key]]
        await select(0, block, 2)
        if (wait === 'held') await hold()
        await join()
        if (wait !== 'held') await page.waitForTimeout(wait)
        await page.keyboard.press(key)
        await page.waitForTimeout(60)
        await letGo()
        const name = `${what}, ${key}, ${wait}`
        await compare(name, false)
        if ((await state()).blockCount !== whole - 1) throw new Error(`${name}: ${(await state()).blockCount} paragraphs, not ${whole - 1}`)
        count++
        const isMade = await lookInFile(FORMATS[key]) === wanted
        if (!isMade) refusedOnes.push(name)
        for (let undone = isMade ? 2 : 1; undone > 0; undone--) { await other.keyboard.press('Control+z'); await settled() }
        await compare(`${name}, undone`)
      }
      if (refusedOnes.length > 0) throw new Error(`${refusedOnes.length} of ${count} not made: ${refusedOnes.join('; ')}`)
      return `${count} made`
    })
    await step('a format right after an Enter is drawn once, and stays, frame by frame', async () => {
      let frames = 0
      for (const [key, look] of [['Control+e', 'textAlign'], ['Control+b', 'fontWeight'], ['Control+r', 'textAlign']]) for (let time = 0; time < 6; time++) {
        await select(0, 8, 1, true)
        await page.keyboard.press('End')
        await page.waitForTimeout(60)
        await page.evaluate(([end, look]) => {
          const seen = window.__rigSeen = []
          window.__rigWatch = true
          const watch = () => {
            if (!window.__rigWatch) return
            const root = document.querySelector(`[data-index="${window.__rigAt(end)}"] [data-fast-doc-view-text-root]`), texts = root && document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
            const node = texts?.nextNode()
            seen.push(node ? getComputedStyle(look === 'textAlign' ? root.querySelector('p, h1, h2') : node.parentElement)[look] : null)
            requestAnimationFrame(watch)
          }
          requestAnimationFrame(watch)
        }, [endOf(8), look])
        await waitFor('a frame before the keys', () => page.evaluate(() => window.__rigSeen.length > 1), 5000, 10)
        // the paragraph after an Enter in it: its text goes down with the caret, and the format is over that
        await page.keyboard.press('Home')
        await page.keyboard.press('Enter')
        if (key === 'Control+b') await page.keyboard.press('Shift+End')
        await page.keyboard.press(key)
        await page.waitForTimeout(400)
        const seen = await page.evaluate(() => { window.__rigWatch = false; return window.__rigSeen })
        const changes = seen.filter((one, i) => one !== null && one !== seen[i - 1])
        frames += seen.length
        if (changes.length !== 2) throw new Error(`${key}, time ${time + 1}: ${changes.join(' -> ')} in ${seen.length} frames`)
        await compare(`${key}, time ${time + 1}`, false)
        for (let i = 0; i < 2; i++) { await page.keyboard.press('Control+z'); await settled() }
      }
      await compare('undone')
      return `${frames} frames`
    })
    await step(`${ROUNDS} rounds in random order`, async () => {
      let seed = SEED, done = 0, refused = 0
      const random = (n) => { seed = (Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9) >>> 0; return Math.floor(seed / 2 ** 32 * n) }
      for (let round = 0; round < ROUNDS; round++) {
        const used = new Set(), told = []
        if (random(4)) await hold()
        for (let count = 2 + random(5); count > 0; count--) {
          const at = random(2), block = 5 + random(3), index = random(WORDS), one = words[block][index], name = `${block}.${index}`
          const kind = random(13)
          if (kind === 10) {
            const above = await rowOf(at, 0), isAdded = above === 0 || (above < 3 && random(2) === 0)
            await atStart(at, 0, isAdded ? 'Enter' : 'Backspace')
            told.push(`${at + 1}: a paragraph ${isAdded ? 'more' : 'less'}`)
          } else if (kind > 10) {
            if (!await format(at, block, index, REFUSED)) continue
            told.push(`${at + 1}: refused ${name}`)
            refused++
          } else if (kind < 5) {
            const key = Object.keys(FORMATS)[1 + random(3)]
            if (used.has(`${name} ${key}`)) continue
            used.add(`${name} ${key}`)
            if (!await format(at, block, index, key)) continue
            told.push(`${at + 1}: ${FORMATS[key]} ${name}`)
            if (!one.isGone) toggled(block, index, key)
          } else if (kind < 9 && !one.isGone) {
            if (used.has(`${name} typed`)) continue
            used.add(`${name} typed`)
            const letters = String.fromCharCode(65 + random(26), 65 + random(26)).slice(random(2))
            if (!await type(at, block, index, letters)) throw new Error(`round ${round}: no "${one.word}" in window ${at + 1}`)
            told.push(`${at + 1}: ${letters} after ${name}`)
          } else if (kind === 9 && !one.isGone && !one.typed && !used.has(`${name} typed`)) {
            // (its own letters only; what is typed there would be anybody's)
            used.add(`${name} typed`)
            if (!await select(at, block, index)) throw new Error(`round ${round}: no "${one.word}" in window ${at + 1}`)
            await windows[at].keyboard.press('Delete')
            told.push(`${at + 1}: out ${name}`)
            one.isGone = true
          }
          done++
          if (random(5) === 0) await letGo()
        }
        await letGo()
        try { await compare(`round ${round} (seed ${SEED})`) } catch (error) { throw new Error(`${error.message}; done in it: ${told.join(', ')}`) }
      }
      return `${done} edits, ${refused} of them refused`
    })
    log(`two windows: ${late.length} times shown later than both windows said they were settled${late.map(([what, ms, first]) => `; ${what}: ${ms} ms, ${first}`).join('')}`)
  })
}
