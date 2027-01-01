/**
 * `--hidden-paragraphs` scenario of the hosted rig: typing beside paragraphs hidden whole (text and mark w:vanish, or by their style), which have no line: in the paragraph after them, over them, from the one before them, in a
 * cell and at the document's end. Each case is a group of its own in one document; what it became is read in the saved file, and no key may be refused or write a letter that is not seen.
 */
import path from 'node:path'
import { readDocx, writeDocxParts } from './docx-files.mjs'

const HIDDEN = '<w:vanish/>', run = (text, look = '') => `<w:r>${look && `<w:rPr>${look}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`
const plain = (text) => `<w:p>${run(text)}</w:p>`, hidden = (text) => `<w:p><w:pPr><w:rPr>${HIDDEN}</w:rPr></w:pPr>${run(text, HIDDEN)}</w:p>`, styled = (text) => `<w:p><w:pPr><w:pStyle w:val="HiddenTop"/></w:pPr>${run(text)}</w:p>`
const KINDS = { hidden: [hidden('hidone'), hidden('hidtwo')], 'hidden by a style': [styled('hidone'), styled('hidtwo')] }
/** [what, the caret or selection as [paragraph of the group, offset] (null: its end), the keys, the group's texts afterwards: `~` a hidden one]. alfa is 0, the hidden ones 1 and 2, beta 3. */
const ACTIONS = [
  ['a letter at the start of the one after', [3, 0], null, ['Q'], ['alfa', '~hidone', '~hidtwo', 'Qbeta']],
  ['a letter in it', [3, 2], null, ['Q'], ['alfa', '~hidone', '~hidtwo', 'beQta']],
  ['a letter at its end', [3, null], null, ['Q'], ['alfa', '~hidone', '~hidtwo', 'betaQ']],
  ['Enter in it, a letter', [3, 2], null, ['Enter', 'Q'], ['alfa', '~hidone', '~hidtwo', 'be', 'Qta']],
  ['a letter of it deleted', [3, 1], null, ['Backspace'], ['alfa', '~hidone', '~hidtwo', 'eta']],
  // (Word: FastDocView scripts/word-hidden-paragraph-keys-probe.ps1. Hidden text is never taken by a key beside it. After Delete Word keeps the hidden mark of the second, ours the first's)
  ['Backspace at its start, a letter', [3, 0], null, ['Backspace', 'Q'], ['alfa', '~hidone', '~hidtwo', 'Qbeta']],
  ['two Backspaces at its start, a letter', [3, 0], null, ['Backspace', 'Backspace', 'Q'], ['alfa', '~hidone', '~hidtwo', 'Qbeta']],
  ['Delete at the end of the one before, a letter', [0, null], null, ['Delete', 'Q'], ['alfaQhidone', '~hidtwo', 'beta']],
  ['two Deletes there, a letter', [0, null], null, ['Delete', 'Delete', 'Q'], null],
  ['Delete there, undone', [0, null], null, ['Delete', 'Control+z'], ['alfa', '~hidone', '~hidtwo', 'beta']],
  ['a letter over them', [0, 2], [3, 2], ['Q'], ['alQta']],
  ['arrow down and a letter', [0, 2], null, ['ArrowDown', 'Q'], ['alfa', '~hidone', '~hidtwo', 'bQeta']],
  ['arrow right and a letter', [0, null], null, ['ArrowRight', 'Q'], ['alfa', '~hidone', '~hidtwo', 'Qbeta']],
  ['arrow left and a letter', [3, 0], null, ['ArrowLeft', 'Q'], ['alfaQ', '~hidone', '~hidtwo', 'beta']],
]

export async function runHiddenParagraphs(tools) {
  for (const isPages of [true, false]) await runIn(isPages, tools)
}

async function runIn(isPages, { page, check: checkNamed, waitFor, root, log }) {
  const view = isPages ? 'Pages' : 'continuous', check = (name, ...how) => checkNamed(name.replace('hidden paragraphs:', `hidden paragraphs, ${view}:`), ...how)
  const file = path.join(root, `hidden-paragraphs-${view}.docx`), head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', type = 'application/vnd.openxmlformats-officedocument.wordprocessingml', w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const cases = Object.entries(KINDS).flatMap(([kind, between]) => ACTIONS.map(([what, ...rest]) => [`${kind}: ${what}`, between, ...rest]))
  const GROUP = 5, body = cases.map(([, between], i) => plain(`group ${i}`) + plain('alfa') + between.join('') + plain('beta')).join('')
  const letters = `<w:p>${run('ab')}${run('hid', HIDDEN)}${run('cd')}</w:p>`
  const cell = `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${plain('calfa')}${hidden('chid')}${plain('cbeta')}</w:tc></w:tr></w:tbl>`
  writeDocxParts(file, {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${type}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${type}.styles+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml': `${head}<w:styles ${w}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="HiddenTop"><w:name w:val="Hidden top"/><w:basedOn w:val="Normal"/><w:rPr>${HIDDEN}</w:rPr></w:style></w:styles>`,
    'word/document.xml': `${head}<w:document ${w}><w:body>${body}${plain('group cell')}${cell}${plain('group cell back')}${cell}${plain('group cell del')}${cell}${plain('group l1')}${letters}${plain('group l2')}${letters}${plain('group l3')}${letters}${plain('group l4')}${letters}${plain('group end')}${plain('last')}${hidden('hidlast')}<w:sectPr/></w:body></w:document>`,
  })
  await page.addLocatorHandler(page.locator('.service-banner'), () => page.locator('.service-banner .service-banner-close').click())
  await check('hidden paragraphs: a plain document open for editing', async () => {
    await page.evaluate((p) => { const name = p.split(/[\\/]/).pop(); window.__khTest.tabStore.openTab({ route: '/fast-doc-view', title: name, localFileName: name, localFilePath: p }) }, file)
    await page.locator('[data-test="edit-file-enable"]:visible').click({ timeout: 60_000 })
    await waitFor('the index', () => page.evaluate(() => window.__fastDocViewTest?.state()?.isIndexComplete === true), 60_000)
    await page.locator('[data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
    await page.evaluate((isPages) => window.__fastDocViewTest.setPagesView(isPages), isPages)
    await page.locator(isPages ? '.paged-block[data-block]:visible' : '[data-index] [data-fast-doc-view-text-root]:visible').first().waitFor({ timeout: 60_000 })
  })
  const row = (block) => `[data-index="${block}"] [data-fast-doc-view-text-root], .paged-block[data-block="${block}"][data-fast-doc-view-text-root], .paged-block[data-block="${block}"] [data-fast-doc-view-text-root]`
  const select = async (from, to) => {
    await page.evaluate(([block]) => window.__fastDocViewTest.scrollToBlock(Math.max(0, block - 1)), [from.block])
    await page.locator(row(from.block)).first().waitFor({ timeout: 10_000 })
    await page.locator(row(from.block)).first().scrollIntoViewIfNeeded({ timeout: 10_000 })
    await page.waitForTimeout(150)
    await page.evaluate(([fromRow, toRow, from, to]) => {
      const root = document.querySelector(fromRow)
      const placeOf = (root, offset, word) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), texts = []
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.parentElement.getClientRects().length && (!word || node.data.includes(word))) texts.push(node)
        if (offset === null) return [texts.at(-1), texts.at(-1).length]
        for (const text of texts) { if (offset <= text.length) return [text, offset]; offset -= text.length }
      }
      root.closest('[contenteditable="true"]').focus({ preventScroll: true })
      for (const type of ['mousedown', 'mouseup']) root.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1 }))
      getSelection().setBaseAndExtent(...placeOf(root, from.offset, from.word), ...(to ? placeOf(document.querySelector(toRow), to.offset, to.word) : placeOf(root, from.offset, from.word)))
    }, [row(from.block), row((to ?? from).block), from, to])
    await page.waitForTimeout(150)
  }
  const press = async (keys) => {
    await waitFor('no message of the case before', () => page.evaluate(() => ![...document.querySelectorAll('.toast, [class*="toast-"], .app-toast')].some(one => one.getClientRects().length && one.textContent.trim())), 20_000)
    told.places = []
    for (const key of keys) {
      await page.keyboard.press(key)
      await page.waitForTimeout(80)
      if (key.startsWith('Arrow')) told.places.push(await page.evaluate(() => { const { focusNode: node, focusOffset } = getSelection(); return `${key(node)}:${focusOffset}`; function key(node) { const at = (node.nodeType === 1 ? node : node.parentElement).closest('[data-index], .paged-block[data-block]'); return `${node.nodeName} in ${at?.dataset.index ?? at?.dataset.block}` } }))
      await waitFor('the edit taken in', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.editorIdle !== false, 30_000, 20)
    }
    await page.waitForTimeout(150)
    const toasts = await page.evaluate(() => [...document.querySelectorAll('.toast, [class*="toast-"], .app-toast')].filter(one => one.getClientRects().length).map(one => one.textContent.trim()).filter(Boolean))
    return [...new Set(toasts)]
  }
  const saved = async () => {
    await page.keyboard.press('Control+s')
    await waitFor('saved', async () => (await page.evaluate(() => window.__fastDocViewTest.state()))?.isSaved === true, 30_000, 50)
    await page.waitForTimeout(400)
    const groups = {}
    let at = ''
    for (const [, xml] of readDocx(file).documentXml.matchAll(/(<w:p[ >].*?<\/w:p>)/gs)) {
      const text = [...xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(one => one[1]).join('')
      if (text.startsWith('group ')) groups[at = text] = []
      else groups[at].push((/<w:pPr>.*?(HiddenTop|<w:vanish\/>).*?<\/w:pPr>/s.test(xml) ? '~' : '') + [...xml.matchAll(/<w:r>.*?<\/w:r>/gs)].map(([one]) => { const t = /<w:t[^>]*>([^<]*)/.exec(one)?.[1] ?? ''; return /<w:vanish\/>/.test(one) ? `{${t}}` : t }).join(''))
    }
    return groups
  }
  const told = {}
  const special = [
    ['cell: a letter in the one after', { block: cases.length * GROUP + 1, offset: 2, word: 'cbeta' }, null, ['Q'], 'group cell', ['calfa', '~{chid}', 'cbQeta']],
    ['cell: Backspace at the start of the one after, a letter', { block: cases.length * GROUP + 3, offset: 0, word: 'cbeta' }, null, ['Backspace', 'Q'], 'group cell back', ['calfa', '~{chid}', 'Qcbeta']],
    ['cell: Delete at the end of the one before, a letter', { block: cases.length * GROUP + 5, offset: 5, word: 'calfa' }, null, ['Delete', 'Q'], 'group cell del', null],
    ['letters: Delete before hidden letters, a letter', { block: cases.length * GROUP + 7, offset: 2, word: 'ab' }, null, ['Delete', 'Q'], 'group l1', null],   // Word: ab{hid}Qd
    ['letters: Backspace after hidden letters, a letter', { block: cases.length * GROUP + 9, offset: 0, word: 'cd' }, null, ['Backspace', 'Q'], 'group l2', null],   // Word: ab{hid}Qcd
    ['letters: Delete twice before them, a letter', { block: cases.length * GROUP + 11, offset: 2, word: 'ab' }, null, ['Delete', 'Delete', 'Q'], 'group l3', null],   // Word: ab{hid}Q
    ['letters: two Backspaces after them, a letter', { block: cases.length * GROUP + 13, offset: 0, word: 'cd' }, null, ['Backspace', 'Backspace', 'Q'], 'group l4', null],   // Word: ab{hid}Qcd
    ['end: Delete before a hidden last one, a letter', { block: cases.length * GROUP + 15, offset: null }, null, ['Delete', 'Q'], 'group end', null],
  ]
  // at the document's end nothing seen comes after the hidden one: each key, a letter, what the file holds, and both undone
  for (const key of ['ArrowRight', 'ArrowDown', 'Control+End', 'End', 'PageDown']) await check(`hidden paragraphs: end: ${key} before a hidden last one, a letter`, async () => {
    await select(special.at(-1)[1], null)
    const messages = await press([key, 'Q']), now = (await saved())['group end']
    await press(['Control+z'])
    log(`HIDDEN ${view} end ${key}: ${JSON.stringify(now)} ${messages.join(' | ')}`)
    // (Word goes in front of the hidden text with the right arrow, a seen letter in a paragraph whose mark is hidden)
    if (messages.length || !now.join('').replace(/\{[^}]*\}/g, '').includes('Q') || !now.join('').includes('{hidlast}')) throw new Error(`${JSON.stringify(now)} ${messages.join(' | ')}`)
    return JSON.stringify(now)
  }, 60_000)
  // from the last to the first: an edit moves none that are still to come
  for (const [what, from, to, keys, group] of [...special].reverse()) await check(`hidden paragraphs: ${what}: keys`, async () => { await select(from, to); told[group] = await press(keys); return told[group].join(' | ') }, 60_000)
  for (const [i, [what, , from, to, keys]] of [...cases.entries()].reverse()) await check(`hidden paragraphs: ${what}: keys`, async () => {
    const place = (one) => one && { block: i * GROUP + 1 + one[0], offset: one[1] }
    await select(place(from), place(to))
    told[`group ${i}`] = await press(keys)
    if (told.places.length) log(`HIDDENARROW ${view} ${what}: ${told.places.join(' ')} (group begins at ${i * GROUP})`)
    return told[`group ${i}`].join(' | ')
  }, 60_000)
  let groups
  await check('hidden paragraphs: saved', async () => { groups = await saved(); return `${Object.keys(groups).length} groups` }, 60_000)
  const bare = (text) => text.replace(/[{}]/g, '')
  for (const [what, group, wanted] of [...cases.map(([what, , , , , wanted], i) => [what, `group ${i}`, wanted]), ...special.map(([what, , , , group, wanted]) => [what, group, wanted])]) await check(`hidden paragraphs: ${what}`, async () => {
    const now = groups[group]
    log(`HIDDEN ${view} ${what}: ${JSON.stringify(now)} ${(told[group] ?? []).join(' | ')}`)
    if (told[group]?.length) throw new Error(`told: ${told[group].join(' | ')}; ${JSON.stringify(now)}`)
    if (now.some(one => /\{[^}]*Q/.test(one) || one.startsWith('~') && one.includes('Q'))) throw new Error(`a letter that is not seen: ${JSON.stringify(now)}`)
    // (which seen letter the key takes is not as in Word yet, FastDocView NOTES.md "A paragraph with hidden text"; a hidden one goes never)
    if (what.startsWith('letters:') && !now.join('').includes('{hid}')) throw new Error(`hidden letters taken: ${JSON.stringify(now)}`)
    if (!now.some(one => one.includes('Q')) && !what.includes('deleted') && !what.includes('undone')) throw new Error(`the letter is nowhere: ${JSON.stringify(now)}`)
    if (wanted && JSON.stringify(now.map(bare)) !== JSON.stringify(wanted.map(bare))) throw new Error(`${JSON.stringify(now)}, not ${JSON.stringify(wanted)}`)
    return JSON.stringify(now)
  })
}
