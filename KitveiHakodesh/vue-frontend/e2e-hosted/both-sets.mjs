/** Letters with a look of their own in each of Word's two sets, Latin and right-to-left: what a copy and a paste must keep (NOTES.md "A paste keeps both sets of letters"). */
const text = 'ab שתיהן'
const look = 'font-family:Arial;mso-bidi-font-family:David;font-size:15pt;mso-bidi-font-size:17pt;font-weight:bold;mso-bidi-font-weight:normal;mso-bidi-font-style:italic'
export const BOTH_SETS = {
  text,
  kept: ['<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="David"/>', '<w:b/>', '<w:iCs/>', '<w:sz w:val="30"/>', '<w:szCs w:val="34"/>'],
  merged: ['<w:b/>', '<w:iCs/>'],
  paragraph: `<p class=MsoNormal><span style="${look}">${text}</span></p>`,
  letters: `<html><body><!--StartFragment--><span style="${look}">${text}</span><!--EndFragment--></body></html>`,
}

/** Of each paragraph that holds the text the looks of its runs with text, one that is off left out (it may be said or not: no style of the tests brings it). */
export const bothSetsIn = (xml) => xml.split('</w:p>').filter((one) => one.includes('שתיהן')).map((one) => [...one.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].filter((run) => /<w:t[ >]/.test(run[0]) && /[^\s<>]/.test(run[0].replace(/<[^>]*>/g, '')))
  .map((run) => [...(run[0].match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? '').matchAll(/<w:(?:rFonts|b|bCs|i|iCs|sz|szCs)(?: [^>]*)?\/>/g)].map((one) => one[0].replace(' />', '/>')).filter((one) => !one.includes('w:val="0"')).sort().join('')))

/** Whether those paragraphs are as many as `wanted`, every run of each with what it names. */
export function bothSetsAre(xml, wanted) {
  const looks = bothSetsIn(xml)
  return looks.length === wanted.length && wanted.every((one, i) => looks[i].length > 0 && looks[i].every((run) => run === [...one].sort().join('')))
}

/** What the clipboard holds: `{ 'text/plain', 'text/html' }`, null while it is as `emptyClipboard` left it. */
export const readClipboard = (page) => page.evaluate(async () => {
  const held = {}
  for (const item of await navigator.clipboard.read({ unsanitized: ['text/html'] })) for (const type of item.types) held[type] = await (await item.getType(type)).text()
  return held['text/plain'] === 'nothing copied' ? null : held
})
export const emptyClipboard = (page) => page.evaluate(() => navigator.clipboard.writeText('nothing copied'))
/** Waits for the service's copy (the drawn letters alone are there first) and checks that it is letters in a line: `span`s with both looks and no paragraph. */
export async function lettersCopied(page, waitFor, wanted) {
  let held = null
  await waitFor(`"${wanted}" copied`, async () => { held = await readClipboard(page); return held?.['text/plain'] === wanted && !!held['text/html'] }, 10_000)
    .catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(held)}`) })
  const html = held['text/html']
  if (/<(p|h\d|li|div)[ >]/i.test(html) || !/mso-bidi-font-size:\s*17pt/.test(html) || !/font-size:\s*15pt/.test(html)) throw new Error(`a part of a paragraph copied as ${html}`)
}
