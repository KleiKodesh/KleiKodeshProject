/**
 * `--undo-redraw` scenario of the hosted rig: in plain paragraphs of a .docx, a letter or a Backspace undone at once (before the page
 * read the edited paragraph back), and undone and redone at once. The browser typed in the page itself, so the paragraph must be drawn
 * again from the file although its HTML is the one before the typing. The caret and a word being composed stay. Then an IME, a paste and
 * a second undo right behind an edit, a composition Chromium dropped, one begun over a selection, and another view's edit in the paragraph
 * typed or composed in.
 */
import path from 'node:path'
import { saveAndReadDocx, writeDocxParts } from './docx-files.mjs'

const PARAGRAPHS = 400
const lineText = (i) => `שורה ${i} מן הספר`
/** From the key to Ctrl+Z, ms: the paragraph is read back some 10 to 40 ms after a key. */
const PAUSES = [0, 5, 10, 15, 20, 30, 45, 70]

function writeDocument(file) {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t xml:space="preserve">${lineText(i)}</w:t></w:r></w:p>`).join('')
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/document.xml': `${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  })
}

export async function runUndoRedraw({ page, check, waitFor, root }) {
  const state = () => page.evaluate(() => window.__fastDocViewTest?.state() ?? null)
  const file = path.join(root, 'undo-redraw.docx')
  writeDocument(file)
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())

  /** Runs `read(the block's text element, its argument)` in the page. */
  const inBlock = (block, read, argument) => page.evaluate(([index, source, value]) => {
    const row = [...document.querySelectorAll(`[data-index="${index}"], .paged-page:not([data-retiring]) .paged-block[data-block="${index}"]`)].find((one) => one.offsetParent !== null)
    if (!row) return null
    const textRoot = row.matches('[data-fast-doc-view-text-root]') ? row : row.querySelector('[data-fast-doc-view-text-root]') ?? row
    return new Function('root', 'value', `return (${source})(root, value)`)(textRoot, value)
  }, [block, read.toString(), argument])
  const textOf = (block) => inBlock(block, (root) => root.textContent.replace(/[\u200b\u200e\u200f]/g, ''))
  /** The caret's text offset in the block; -1: the caret is elsewhere. */
  const caretIn = (block) => inBlock(block, (root) => {
    const selection = getSelection()
    if (!selection.isCollapsed || !root.contains(selection.anchorNode)) return -1
    const before = document.createRange()
    before.setStart(root, 0)
    before.setEnd(selection.anchorNode, selection.anchorOffset)
    return before.toString().replace(/[\u200b\u200e\u200f]/g, '').length
  })
  /** Where the mouse is between letters `offset` - 1 and `offset` of a right-to-left line. */
  const edgeOf = (root, offset) => {
    const letters = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let left = offset
    for (let node = letters.nextNode(); node; node = letters.nextNode()) {
      const text = [...node.data].flatMap((letter, at) => /[\u200b\u200e\u200f]/.test(letter) ? [] : [at])
      if (left >= text.length) { left -= text.length; continue }
      const range = document.createRange()
      range.setStart(node, text[left])
      range.setEnd(node, text[left] + 1)
      const box = range.getBoundingClientRect()
      return { x: box.right - 0.5, y: box.top + box.height / 2 }
    }
    return null
  }
  const settled = async () => {
    await waitFor('the edits taken in', async () => (await state())?.editorIdle !== false, 30_000)
    await page.waitForTimeout(400)      // the paragraph read back and drawn: what stays wrong now stays
  }
  /** The caret after the word of paragraph `block`'s text (4 letters in). */
  const caretInWord = async (block) => {
    const box = await inBlock(block, (root) => { root.scrollIntoView({ block: 'nearest' }); const box = root.getBoundingClientRect(); return { right: box.right, y: box.top + 8 } })
    await page.mouse.click(box.right - 3, box.y)
    await page.keyboard.press('Home')
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft')
    await settled()
  }

  await check('undo redraw: a plain document open for editing', async () => {
    await page.evaluate((p) => {
      const name = p.split(/[\\/]/).pop()
      window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p })
    }, file)
    await waitFor('the index', async () => (await state())?.isIndexComplete, 90_000)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 15_000 })
    await waitFor('editing', async () => await page.locator('[contenteditable="true"]:has([data-fast-doc-view-text-root]):visible').count() > 0, 30_000)
    await settled()
    return `${(await state()).blockCount} blocks`
  }, 180_000)

  /** What each paragraph must hold in the file at the end. */
  const expected = new Map()
  let block = 0
  for (const pages of [false, true]) {
    const view = pages ? 'Pages view' : 'continuous view'
    await check(`undo redraw: the ${view} open`, async () => {
      await page.evaluate((p) => window.__fastDocViewTest.setPagesView(p), pages)
      await waitFor(`the ${view}`, async () => {
        const shown = await page.evaluate(() => window.__fastDocViewTest.pagesState())
        return pages ? (shown?.mountedPages ?? 0) > 0 : shown === null
      }, 60_000)
      await settled()
      return 'ok'
    }, 90_000)
    block = pages ? 18 : 2
    for (const [name, key, isRedone] of [['a letter undone', 'x', false], ['a Backspace undone', 'Backspace', false], ['a letter undone and redone', 'x', true], ['a Backspace undone and redone', 'Backspace', true]]) {
      const own = block++
      await check(`undo redraw: ${view}, ${name} at once`, async () => {
        const before = lineText(own)
        const edited = key === 'x' ? `${before.slice(0, 4)}x${before.slice(4)}` : before.slice(0, 3) + before.slice(4)
        const wrong = []
        await caretInWord(own)
        for (const pause of PAUSES) {
          await page.keyboard.press(key)
          if (pause) await page.waitForTimeout(pause)
          await page.keyboard.press('Control+z')
          if (isRedone) await page.keyboard.press('Control+y')
          await settled()
          const shown = await textOf(own), right = isRedone ? edited : before
          if (shown !== right) wrong.push(`${pause} ms: "${shown}"`)
          const caret = await caretIn(own), place = isRedone && key === 'x' ? 5 : isRedone ? 3 : 4
          if (caret !== place) wrong.push(`${pause} ms, the caret at ${caret}, not ${place}`)
          if (isRedone) { await page.keyboard.press('Control+z'); await settled() }
          const back = await textOf(own)
          if (isRedone && back !== before) wrong.push(`${pause} ms, undone after: "${back}"`)
        }
        // the caret stayed where the undo put it, and the file is what is drawn
        await page.keyboard.type('ש')
        const typed = before.slice(0, 4) + 'ש' + before.slice(4)
        expected.set(own, typed)
        await settled()
        const last = await textOf(own)
        if (last !== typed) wrong.push(`typed after them: "${last}", not "${typed}"`)
        if (wrong.length) throw new Error(`"${before}" is drawn after ${wrong.join('; ')}`)
        return `${PAUSES.length} times`
      }, 120_000)
    }

    const composed = block++
    await check(`undo redraw: ${view}, a word composed (IME) right after an undo stays`, async () => {
      const before = lineText(composed)
      await caretInWord(composed)
      const session = await page.context().newCDPSession(page)
      const wrong = []
      // the word goes in after the undo; the next time round the undo takes the x and that word back in one step, as VS Code: a composition and
      // a key are both TypingOther, no undo stop between them (cursorTypeEditOperations.ts CompositionOperation / SimpleCharacterTypeOperation.getEdits,
      // shouldPushStackElementBetween; cursor.ts endComposition sets none)
      const text = `${before.slice(0, 4)}נס${before.slice(4)}`
      for (const pause of [0, 10, 20]) {
        await page.keyboard.press('x')
        await page.keyboard.press('Control+z')
        if (pause) await page.waitForTimeout(pause)
        await session.send('Input.imeSetComposition', { text: 'נ', selectionStart: 1, selectionEnd: 1 })
        await page.waitForTimeout(150)
        await session.send('Input.imeSetComposition', { text: 'נס', selectionStart: 2, selectionEnd: 2 })
        await page.waitForTimeout(150)
        await session.send('Input.insertText', { text: 'נס' })
        await settled()
        const shown = await textOf(composed)
        if (shown !== text) wrong.push(`${pause} ms: "${shown}", not "${text}"`)
      }
      await session.detach()
      expected.set(composed, text)
      if (wrong.length) throw new Error(wrong.join('; '))
      return 'three times'
    }, 60_000)

    // ---- right behind an edit. The paragraphs added and taken away here stay below the ones above, so `expected` keeps its numbers ----
    const compose = async (body) => {
      const session = await page.context().newCDPSession(page)
      const draws = (text) => session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
      try { return await body(draws, (text) => session.send('Input.insertText', { text })) } finally { await session.detach() }
    }
    const must = (is, what) => { if (!is) throw new Error(what) }
    /** Paragraph `index` shows `text`, the caret at `at` in it. */
    const holds = async (index, text, at) => {
      await settled()
      const shown = await textOf(index), caret = await caretIn(index)
      must(shown === text, `paragraph ${index}: "${shown}", not "${text}"`)
      must(at === undefined || caret === at, `the caret at ${caret} of paragraph ${index}, not ${at}`)
      expected.set(index, text)
    }

    const twice = block++
    await check(`undo redraw: ${view}, two undos at once, the caret where the second one was`, async () => {
      const before = lineText(twice)
      await caretInWord(twice)
      await page.keyboard.press('x')
      await settled()
      await page.keyboard.press('End')
      await page.keyboard.press('y')
      await settled()
      await page.keyboard.press('Control+z')
      await page.keyboard.press('Control+z')
      await holds(twice, before, 4)
      return 'ok'
    }, 60_000)

    const pasted = block++
    await check(`undo redraw: ${view}, a paste right after an undo`, async () => {
      const before = lineText(pasted)
      await caretInWord(pasted)
      await page.keyboard.press('End')
      await page.keyboard.press('x')
      await page.keyboard.press('Control+z')
      await page.evaluate(() => { window.__fastDocViewTest.pastePlain('קר') })
      await holds(pasted, `${before}קר`, before.length + 2)
      return 'ok'
    }, 60_000)

    const others = block++
    await check(`undo redraw: ${view}, another view's edit in the paragraph composed in`, async () => {
      const before = lineText(others)
      await caretInWord(others)
      await page.keyboard.press('x')
      await compose(async (draws, commits) => {
        await Promise.all([page.keyboard.press('Control+z'), draws('נ')])
        await page.waitForTimeout(150)
        await page.evaluate((index) => window.__fastDocViewTest.editAsAnotherView({ action: 'text', block: index, offset: 0, length: 0, text: 'אחר ' }), others)
        await commits('נס')
      })
      // composed behind the undo, or in the page when that was in already: where it was begun, the paragraph's start moved
      await holds(others, `אחר ${before.slice(0, 4)}נס${before.slice(4)}`, 10)
      return 'ok'
    }, 60_000)

    const typedIn = block++
    await check(`undo redraw: ${view}, another view's edit before a letter not sent yet`, async () => {
      const before = lineText(typedIn)
      await caretInWord(typedIn)
      await page.keyboard.press('x')
      await page.evaluate((index) => window.__fastDocViewTest.editAsAnotherView({ action: 'text', block: index, offset: 0, length: 0, text: 'אחר ' }), typedIn)
      await page.keyboard.press('y')
      await holds(typedIn, `אחר ${before.slice(0, 4)}xy${before.slice(4)}`, 10)
      return 'ok'
    }, 60_000)

    const selected = block++
    await check(`undo redraw: ${view}, an IME over a selected paragraph, a part of it bold`, async () => {
      await caretInWord(selected)
      await page.keyboard.press('Shift+Home')
      await page.keyboard.press('Control+b')
      await settled()
      await page.keyboard.press('Home')
      await page.keyboard.press('Shift+End')
      await compose(async (draws, commits) => { await draws('נ'); await page.waitForTimeout(100); await draws('נס'); await commits('נס') })
      await holds(selected, 'נס', 2)
      return 'ok'
    }, 60_000)

    const dropped = block++
    await check(`undo redraw: ${view}, a composition whose row was replaced, then Ctrl+Z, then a paste`, async () => {
      const before = lineText(dropped)
      await caretInWord(dropped)
      await page.keyboard.press('x')
      await settled()
      await compose(async (draws) => {
        await draws('נ')
        await page.waitForTimeout(150)
        // another view's Enter in a paragraph above: the row, or the page, is drawn again with other numbers
        await page.evaluate((index) => window.__fastDocViewTest.editAsAnotherView({ action: 'split', block: index, offset: 2 }), dropped - 1)
        await page.waitForTimeout(150)
        await page.keyboard.press('Control+z')
        await page.keyboard.press('Control+z')
        await holds(dropped, before, 4)
      })
      await page.evaluate(() => { window.__fastDocViewTest.pastePlain('קר') })
      await holds(dropped, `${before.slice(0, 4)}קר${before.slice(4)}`, 6)
      return 'ok'
    }, 60_000)

    const split = block++
    await check(`undo redraw: ${view}, an IME right after Enter`, async () => {
      const before = lineText(split)
      await caretInWord(split)
      await page.keyboard.press('Enter')
      await compose(async (draws, commits) => { await draws('נ'); await page.waitForTimeout(100); await draws('נס'); await commits('נס') })
      await holds(split, before.slice(0, 4))
      await holds(split + 1, `נס${before.slice(4)}`, 2)
      expected.delete(split); expected.delete(split + 1)
      // the paragraphs back as they were: the word, then the Enter
      for (let i = 0; i < 2; i++) await page.keyboard.press('Control+z')
      await holds(split, before)
      return 'ok'
    }, 60_000)

    // the caret goes where the Enter was: LibreOffice unspnd.cxx SwUndoSplitNode::UndoImpl, VS Code cursor.ts (beforeCursorState)
    await check(`undo redraw: ${view}, an IME right after an Enter was undone`, async () => {
      const before = lineText(split)
      await caretInWord(split)
      await page.keyboard.press('Enter')
      await settled()
      await page.keyboard.press('Control+z')
      await compose(async (draws, commits) => { await draws('נ'); await page.waitForTimeout(100); await draws('נס'); await commits('נס') })
      const shown = `${before.slice(0, 4)}נס${before.slice(4)}`
      await holds(split, shown, 6)
      must(await textOf(split + 1) === lineText(split + 1), 'the paragraph after changed')
      return 'ok'
    }, 60_000)

    // LibreOffice undobj.cxx SwUndRng::SetPaM, VS Code cursor.ts (beforeCursorState): the selection comes back; VS Code: not for a single key
    const reselected = block + 2      // (the paragraph after `split` was asked above)
    const selection = () => page.evaluate(() => getSelection().toString().replace(/[\u200b\u200e\u200f\r\n]/g, ''))
    for (const [name, isOverTwo] of [['in a paragraph', false], ['over two paragraphs', true]]) await check(`undo redraw: ${view}, a selection ${name} deleted and undone is selected again, and typed over`, async () => {
      const before = lineText(reselected), after = lineText(reselected + 1)
      await caretInWord(reselected)
      if (isOverTwo) await page.keyboard.press('Shift+ArrowDown')
      else for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft')
      const chosen = await selection()
      must(chosen.length >= 3, `selected: "${chosen}"`)
      await page.keyboard.press('Delete')
      await settled()
      must(await textOf(reselected) !== before, 'nothing was deleted')
      await page.keyboard.press('Control+z')
      await settled()
      must(await textOf(reselected) === before && await textOf(reselected + 1) === after, `drawn after the undo: "${await textOf(reselected)}", "${await textOf(reselected + 1)}"`)
      must(await selection() === chosen, `selected after the undo: "${await selection()}", not "${chosen}"`)
      // the letter takes its place, and its undo selects it again
      await page.keyboard.press('x')
      await settled()
      const shown = await textOf(reselected)
      must(shown.startsWith(`${before.slice(0, 4)}x`) && !shown.includes(chosen), `typed over: "${shown}"`)
      await page.keyboard.press('Control+z')
      await settled()
      must(await selection() === chosen, `selected after the letter's undo: "${await selection()}", not "${chosen}"`)
      await holds(reselected, before)
      await holds(reselected + 1, after)
      return `"${chosen}"`
    }, 60_000)

    // LibreOffice unattr.cxx SwUndoAttr::UndoImpl / RedoImpl (AddUndoRedoPaM), VS Code cursor.ts (beforeCursorState / afterCursorState). The
    // text stays the same, so the rows drawn again after the answer must keep the selection
    const isFormatted = {
      'Control+b': (root) => [...root.querySelectorAll('*')].some((one) => one.childElementCount === 0 && Number(getComputedStyle(one).fontWeight) >= 600),
      'Control+e': (root) => [root, ...root.querySelectorAll('p')].some((one) => getComputedStyle(one).textAlign === 'center'),
    }
    for (const [key, name] of [['Control+b', 'made bold'], ['Control+e', 'centered']]) {
      let chosen = ''
      const holdsFormat = async (what, isOn) => {
        for (const one of [reselected, reselected + 1]) {
          must(await inBlock(one, isFormatted[key]) === isOn, `paragraph ${one} is ${isOn ? 'not ' : ''}${name} ${what}`)
          await holds(one, lineText(one))
        }
        must(await selection() === chosen, `selected ${what}: "${await selection()}", not "${chosen}"`)
      }
      await check(`undo redraw: ${view}, a selection ${name} and undone is selected again`, async () => {
        await caretInWord(reselected)
        await page.keyboard.press('Shift+ArrowDown')
        chosen = await selection()
        must(chosen.length >= 3, `selected: "${chosen}"`)
        await page.keyboard.press(key)
        await settled()
        await holdsFormat('after it', true)
        await page.keyboard.press('Control+z')
        await settled()
        await holdsFormat('after the undo', false)
        return `"${chosen}"`
      }, 60_000)
      await check(`undo redraw: ${view}, a selection ${name}, undone and made again is selected again`, async () => {
        await page.keyboard.press('Control+y')
        await settled()
        await holdsFormat('after the redo', true)
        await page.keyboard.press('Control+z')
        await settled()
        await holdsFormat('after the second undo', false)
        return `"${chosen}"`
      }, 60_000)
    }

    // A real mouse: pressed, moved in steps and let go right after an undo, its paragraph held as it was drawn before it (the last word comes back at the line's
    // end, so the letters dragged over stay where they are). VS Code: every move of the mouse is the cursor's at once (mouseHandler.ts _onMouseDownThenMove).
    const holdRows = (on) => page.evaluate((held) => window.__fastDocViewTest.holdRows(held), on)
    const wordBack = async (index) => {
      await caretInWord(index)
      // away from the view's edge: there Chromium scrolls on under a drag, and the mouse comes to stand lines further on (run 51991346514)
      await inBlock(index, (root) => { root.scrollIntoView({ block: 'center' }) })
      await page.keyboard.press('End')
      for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Backspace')
      await settled()
      must(await textOf(index) === lineText(index).slice(0, -4), `the last word taken out: "${await textOf(index)}"`)
    }
    for (const [way, from, stops] of [['along its line', [1, 1], [[1, 3], [1, 4]]], ['up into the line above', [1, 4], [[1, 1], [0, 2]]]]) {
      await check(`undo redraw: ${view}, a mouse drag ${way} right after an undo`, async () => {
        const above = lineText(reselected), below = lineText(reselected + 1), [last] = stops.slice(-1)
        const over = last[0] === 1 ? [above, below.slice(0, 1) + 'ש' + below.slice(4)] : [above.slice(0, 2) + 'ש' + below.slice(4)]
        const wrong = []
        for (const [pause, isHeld] of [[0, false], [0, true], [15, true], [40, true]]) {
          await wordBack(reselected + 1)
          const [start, ...points] = await Promise.all([from, ...stops].map(([line, offset]) => inBlock(reselected + line, edgeOf, offset)))
          if (isHeld) await holdRows(true)
          await page.keyboard.press('Control+z')
          if (isHeld) await waitFor('the undo told', () => page.evaluate(() => window.__fastDocViewTest.heldRowAsks() > 0), 10_000, 5)
          await page.mouse.move(start.x, start.y)
          await page.mouse.down()
          for (const { x, y } of points) {
            await page.mouse.move(x, y, { steps: 3 })
            if (pause) await page.waitForTimeout(pause)
          }
          await page.mouse.up()
          if (pause) await page.waitForTimeout(pause)
          const stale = await textOf(reselected + 1)
          await page.keyboard.type('ש')
          if (isHeld) {
            must(stale === below.slice(0, -4), `the paragraph was drawn again before the drag ended: "${stale}"`)
            await holdRows(false)
          }
          await settled()
          const shown = await Promise.all(over.map((_, line) => textOf(reselected + line)))
          if (shown.join('|') !== over.join('|')) wrong.push(`${pause} ms${isHeld ? '' : ', not held'}: "${shown.join('|')}", not "${over.join('|')}"`)
          await page.keyboard.press('Control+z')
          await settled()
          const back = [await textOf(reselected), await textOf(reselected + 1)]
          must(back[0] === above && back[1] === below, `${pause} ms, the letter undone: "${back.join('|')}" (${wrong.join('; ')})`)
        }
        must(wrong.length === 0, wrong.join('; '))
        return '4 times'
      }, 120_000)
      await holdRows(false)
      // The undo is answered, or the row it draws again, at every event of the drag in turn. `told`: the row comes when the browser has done what the event does and
      // has not told of it yet (selectionchange is a task of its own); not: it is all over before the next event.
      const answerUndo = () => page.evaluate(() => { window.__fdvEditGate = undefined; window.__rigUndoAnswer?.() })
      for (const [what, isRow, isTold] of [['the undo is answered', false, true], ['the row is drawn again', true, true], ['the row is drawn again, the selection not told,', true, false]]) await check(`undo redraw: ${view}, a mouse drag ${way}, ${what} at each event of it`, async () => {
        const above = lineText(reselected), below = lineText(reselected + 1), [last] = stops.slice(-1)
        const over = last[0] === 1 ? [above, below.slice(0, 1) + 'ש' + below.slice(4)] : [above.slice(0, 2) + 'ש' + below.slice(4)]
        const wrong = []
        let events = 1
        for (let at = 0; at < events; at++) {
          await wordBack(reselected + 1)
          const [start, ...ends] = await Promise.all([from, ...stops].map(([line, offset]) => inBlock(reselected + line, edgeOf, offset)))
          const path = [start, ...ends].flatMap((end, i, all) => i === 0 ? [] : [1, 2, 3].map((step) => ({ x: all[i - 1].x + (end.x - all[i - 1].x) * step / 3, y: all[i - 1].y + (end.y - all[i - 1].y) * step / 3 })))
          const drag = [['mousedown', () => page.mouse.down()], ...path.map(({ x, y }) => ['mousemove', () => page.mouse.move(x, y)]), ['mouseup', () => page.mouse.up()]]
          events = drag.length
          if (isRow) await holdRows(true)
          else await page.evaluate(() => { window.__fdvEditGate = new Promise((go) => { window.__rigUndoAnswer = go }) })
          try {
            await page.keyboard.press('Control+z')
            if (isRow) await waitFor('the undo told', () => page.evaluate(() => window.__fastDocViewTest.heldRowAsks() > 0), 10_000, 5)
            await page.mouse.move(start.x, start.y)
            for (const [i, [type, make]] of drag.entries()) {
              if (i === at && !isTold) {      // and the moves after it with it, no time between (not the letting go: sent so, Chromium tells it before the moves)
                await page.evaluate((event) => window.__fastDocViewTest.holdRows(false, event), type)
                await Promise.all(drag.slice(at, -1).map(([, next]) => next()))
                await page.mouse.up()
                break
              }
              await make()
              if (i !== at || !isTold) continue
              if (isRow) await holdRows(false)
              else await answerUndo()
              await waitFor('the paragraph drawn again', async () => await textOf(reselected + 1) === below, 10_000, 5)
            }
          } finally {
            if (isRow) await holdRows(false)
            else await answerUndo()
          }
          await page.keyboard.type('ש')
          await settled()
          const shown = await Promise.all(over.map((_, line) => textOf(reselected + line)))
          if (shown.join('|') !== over.join('|')) wrong.push(`${drag[at][0]} ${at} of ${events}: "${shown.join('|')}", not "${over.join('|')}"`)
          await page.keyboard.press('Control+z')
          await settled()
          const back = [await textOf(reselected), await textOf(reselected + 1)]
          must(back[0] === above && back[1] === below, `event ${at}, the letter undone: "${back.join('|')}" (${wrong.join('; ')})`)
        }
        must(wrong.length === 0, wrong.join('; '))
        return `${events} events`
      }, 120_000)
    }

    // Two undos, and a drag begun before the first one's row is drawn, while the second still waits. `between` it: the row drawn, the mouse at the end;
    // `after`: the button up first, then the second undo made. What a letter then replaces is what the same drag selects with no undo at all.
    const top = reselected - 1, lines = [0, 1, 2, 3].map((i) => lineText(top + i))
    const drawnLines = async (many) => Promise.all(Array.from({ length: many }, (_, i) => textOf(top + i)))
    const takeOut = async (index) => {
      await caretInWord(index)
      await page.keyboard.press('End')
      for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Backspace')
      await settled()
    }
    const join = async (index) => {      // the paragraph and the one before it made one
      await caretInWord(index)
      await page.keyboard.press('Home')
      await page.keyboard.press('Backspace')
      await settled()
    }
    const empty = async (index) => {
      await caretInWord(index)
      await page.keyboard.press('Home')
      await page.keyboard.press('Shift+End')
      await page.keyboard.press('Backspace')
      await settled()
    }
    const gateEdits = (on) => page.evaluate((held) => {
      if (held) { window.__fdvEditGate = new Promise((go) => { window.__rigUndoAnswer = go }); return }
      window.__fdvEditGate = undefined
      window.__rigUndoAnswer?.()
    }, on)
    /** Where the mouse is in an empty paragraph, else between two of its letters. */
    const placeIn = async (index, offset) => await inBlock(index, edgeOf, offset)
      ?? inBlock(index, (root) => { const box = (root.querySelector('p') ?? root).getBoundingClientRect(); return { x: box.right - 5, y: box.top + box.height / 2 } })
    // `first`, `second`: the edits, the later one undone first, in the paragraph the drag begins in. `from`, `to`: [paragraph, offset] as they stand then; `moved`: the second undo adds one above
    for (const [name, prepare, first, from, to, moved = 0] of [
      ['to a paragraph the second undo changes', null, () => takeOut(top + 3), [1, 1], [3, 2]],
      ['into an empty paragraph', () => empty(top + 2), () => takeOut(top + 3), [1, 1], [2, 0]],
      ['over paragraphs the second undo moves', null, () => join(top), [1, 1], [2, 2], 1],
    ]) await check(`undo redraw: ${view}, two undos and a mouse drag ${name}`, async () => {
      const wrong = []
      await inBlock(top + 1, (root) => { root.scrollIntoView({ block: 'center' }) })
      /** The drag, by a real mouse; `row`: which paragraph `index` is now. */
      const drag = async (row, { atPress = async () => {}, atEnd = async () => {}, afterUp = async () => {} } = {}) => {
        const [start, end] = [await placeIn(row(from[0]), from[1]), await placeIn(row(to[0]), to[1])]
        await page.mouse.move(start.x, start.y)
        await page.mouse.down()
        await atPress()
        await page.mouse.move(end.x, end.y, { steps: 4 })
        await atEnd()
        await page.mouse.up()
        await afterUp()
        await settled()
        await page.keyboard.type('ש')
        await settled()
      }
      const back = async (want, what) => {
        for (let i = 0; i < 6 && (await drawnLines(4)).join('|') !== want.join('|'); i++) { await page.keyboard.press('Control+z'); await settled() }
        must((await drawnLines(4)).join('|') === want.join('|'), `${what}: "${(await drawnLines(4)).join('|')}", not "${want.join('|')}"`)
      }
      if (prepare) await prepare()
      const start = await drawnLines(4)
      await drag((index) => top + index)
      const want = await drawnLines(4)
      must(want.join('|') !== start.join('|'), 'the drag alone replaced nothing')
      await back(start, 'the letter undone')
      for (const isAfter of [false, true]) {
        await first()
        await takeOut(top + 1 - moved)
        // (in the file, and read back: on a machine whose disk took 3 s a read late for the paragraph before was taken for the undo's, and the gate closed with both still to come)
        await page.evaluate(() => window.__fastDocViewTest.editsSettled())
        await waitFor('the rows read back', async () => (await state())?.asksUnderWay === 0, 30_000, 20)
        await holdRows(true)
        try {
          await page.keyboard.press('Control+z')
          await waitFor('the first undo told', () => page.evaluate(() => window.__fastDocViewTest.heldRowAsks() > 0), 10_000, 5)
          await gateEdits(true)
          await page.keyboard.press('Control+z')
          const drawn = async () => { await holdRows(false); await waitFor('the row drawn again', async () => await textOf(top + 1 - moved) === lines[1], 10_000, 5) }
          await drag((index) => top + index - moved, { atPress: drawn, ...(isAfter ? { afterUp: () => gateEdits(false) } : { atEnd: () => gateEdits(false) }) })
        } finally { await holdRows(false); await gateEdits(false) }
        const shown = await drawnLines(4)
        if (shown.join('|') !== want.join('|')) wrong.push(`${isAfter ? 'after' : 'between'}: "${shown.join('|')}", not "${want.join('|')}"`)
        await back(start, isAfter ? 'after' : 'between')
      }
      await back(lines, 'as it was')
      must(wrong.length === 0, wrong.join('; '))
      return `"${want.join('|')}"`
    }, 120_000)
  }

  await check('undo redraw: the file holds what was drawn', async () => {
    await caretInWord([...expected.keys()].at(-1))      // Ctrl+S is the document's while its text has the focus, whatever a check above left
    const { documentXml } = await saveAndReadDocx(page, waitFor, file)
    const texts = [...documentXml.matchAll(/<w:p[ >].*?<\/w:p>/gs)].map(([p]) => [...p.matchAll(/<w:t[ >][^<]*|<w:t>[^<]*/g)].map(([t]) => t.replace(/^<w:t[^>]*>/, '')).join(''))
    const wrong = [...expected].filter(([index, text]) => texts[index] !== text)
    if (wrong.length > 0) throw new Error(wrong.map(([index, text]) => `paragraph ${index}: "${texts[index]}", not "${text}"`).join('; '))
    return `${expected.size} paragraphs`
  }, 60_000)
}
