// Downloads the public test PDFs for the compression benchmark into <dir>.
// Scanned (CCITT bilevel: NASA NTRS), Hebrew (archive.org, scanned and text), text-based (pdf.js corpus, arXiv, IRS).
// Some files get Hebrew names on purpose, to exercise Unicode paths. Failed downloads are skipped and listed.
import fs from 'node:fs'
import path from 'node:path'

const dir = process.argv[2]
fs.mkdirSync(dir, { recursive: true })
const ntrs = ['19930083251', '19930090979', '19930093014', '19930091633', '19930091690', '19930091648', '19930092828', '19930082118', '19930081048', '19930092929']
const archive = ['bnarchives_0096', 'bnarchives_0865', 'bnarchives_0247', 'bnarchives_0765', 'bnarchives_0235', 'bnarchives_0174',
  'hewiktionary-Main_Page-20200721.pdf', 'primariesatarim2019', 'eldadhadanisipu00eldagoog', 'journal-of-jewish-studies_1962_13_index', 'gidon_2017', 'kishutsukaari']
const direct = [
  ['tracemonkey.pdf', 'https://raw.githubusercontent.com/mozilla/pdf.js/master/test/pdfs/tracemonkey.pdf'],
  ['TAMReview.pdf', 'https://raw.githubusercontent.com/mozilla/pdf.js/master/test/pdfs/TAMReview.pdf'],
  ['alphatrans.pdf', 'https://raw.githubusercontent.com/mozilla/pdf.js/master/test/pdfs/alphatrans.pdf'],
  ['ccitt_EndOfBlock_false.pdf', 'https://raw.githubusercontent.com/mozilla/pdf.js/master/test/pdfs/ccitt_EndOfBlock_false.pdf'],
  ['irs-fw4.pdf', 'https://www.irs.gov/pub/irs-pdf/fw4.pdf'],
  ['arxiv-1706.03762.pdf', 'https://arxiv.org/pdf/1706.03762'],
  ['arxiv-2005.14165.pdf', 'https://arxiv.org/pdf/2005.14165'],
  ['hebrewbooks-14000.pdf', 'https://download.hebrewbooks.org/downloadhandler.ashx?req=14000'],
  ['hebrewbooks-1500.pdf', 'https://download.hebrewbooks.org/downloadhandler.ashx?req=1500'],
]
const hebrewNames = ['סריקה_נאס"א_א.pdf', 'מסמך_עברי_ב.pdf', 'קובץ ניסיון ג.pdf']

async function get(url) {
  const r = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'pdf-compress-ci' } })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const b = Buffer.from(await r.arrayBuffer())
  if (b.subarray(0, 5).toString() !== '%PDF-') throw new Error('not a PDF')
  return b
}

const jobs = [...direct]
for (const id of ntrs) jobs.push([`ntrs-${id}.pdf`, `https://ntrs.nasa.gov/api/citations/${id}/downloads/${id}.pdf`])
for (const id of archive) {
  try {
    const m = await (await fetch(`https://archive.org/metadata/${id}/files`)).json()
    const f = (m.result ?? []).find((x) => x.name.toLowerCase().endsWith('.pdf') && x.source === 'original' && Number(x.size) < 60e6)
      ?? (m.result ?? []).find((x) => x.name.toLowerCase().endsWith('.pdf') && Number(x.size) < 60e6)
    if (f) jobs.push([`archive-${id.replace(/\.pdf$/, '')}.pdf`, `https://archive.org/download/${id}/${encodeURIComponent(f.name)}`])
  } catch (e) { console.log(`skip ${id}: ${e.message}`) }
}
let ok = 0, h = 0
for (const [name, url] of jobs) {
  try {
    const b = await get(url)
    const out = (name.startsWith('ntrs-') || name.startsWith('archive-bn')) && h < hebrewNames.length ? hebrewNames[h++] : name
    fs.writeFileSync(path.join(dir, out), b)
    ok++
    console.log(`${String(b.length).padStart(10)}  ${out}  <- ${url}`)
  } catch (e) { console.log(`skip ${name}: ${e.message} (${url})`) }
}
console.log(`${ok} PDFs downloaded`)
if (ok < 25) { console.log('fewer than 25 test PDFs'); process.exit(1) }
