/** The .docx files of the scenarios, read and written here with Node alone (a zip by its central directory), the same on every system. */
import fs from 'node:fs'
import zlib from 'node:zlib'

const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50, UTF8_NAMES = 0x0800, DEFLATED = 8
/** 1980-01-01, the first day a zip can tell: what is written does not depend on the clock. */
const FIRST_DAY = 0x21

/** The entries of a zip: name -> a function giving its bytes. Throws for what is no whole zip (a file being written). */
function zipEntries(bytes) {
  let end = bytes.length - 22
  while (end >= 0 && bytes.readUInt32LE(end) !== END) end--
  if (end < 0) throw new Error('not a whole zip: no end record')
  const entries = new Map()
  let at = bytes.readUInt32LE(end + 16)
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left--) {
    if (bytes.readUInt32LE(at) !== CENTRAL) throw new Error('not a whole zip: its directory is broken')
    const method = bytes.readUInt16LE(at + 10), crc = bytes.readUInt32LE(at + 16), packed = bytes.readUInt32LE(at + 20), start = bytes.readUInt32LE(at + 42)
    const nameLength = bytes.readUInt16LE(at + 28)
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength)
    entries.set(name, () => {
      if (bytes.readUInt32LE(start) !== LOCAL) throw new Error(`${name}: not where the zip's directory says`)
      const data = start + 30 + bytes.readUInt16LE(start + 26) + bytes.readUInt16LE(start + 28)
      const raw = bytes.subarray(data, data + packed)
      if (method !== 0 && method !== DEFLATED) throw new Error(`${name}: packed in a way not read here (${method})`)
      const whole = method === DEFLATED ? zlib.inflateRawSync(raw) : raw
      if (zlib.crc32(whole) !== crc) throw new Error(`${name}: its bytes are not the ones the zip tells of`)
      return whole
    })
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
  }
  return entries
}

/** The saved .docx: its body paragraphs' text and its parts' XML ('' for a part it has not). */
export function readDocx(file) {
  const entries = zipEntries(fs.readFileSync(file))
  const part = (name) => entries.get(`word/${name}.xml`)?.().toString('utf8').replace(/^\uFEFF/, '') ?? ''
  const documentXml = part('document')
  const body = documentXml.split(/<w:body>/)[1] ?? ''
  const paragraphs = body.split('</w:p>').slice(0, -1).map((p) => [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''))
  return { paragraphs, documentXml, footnotesXml: part('footnotes'), stylesXml: part('styles'), numberingXml: part('numbering'), endnotesXml: part('endnotes'), settingsXml: part('settings'),
    headerFooterXml: Object.fromEntries([...entries.keys()].filter((name) => /^word\/(header|footer)\d*\.xml$/.test(name)).map((name) => [name, part(name.slice(5, -4))])) }
}

/**
 * Ctrl+S, and the file once the page says that every edit is in it and no save runs: read once, never an older file that happens to fit.
 * A save that fails is told by its message. The text has the focus (the key is the document's).
 */
export async function saveAndReadDocx(page, waitFor, file) {
  const failures = []
  const listen = (message) => { if (message.type() === 'error' && /'fastDocViewSaveEdits' failed|\bsav(e|ing)\b.*failed/i.test(message.text())) failures.push(message.text()) }
  page.on('console', listen)
  try {
    await page.keyboard.press('Control+s')
    await waitFor('everything saved', async () => {
      if (failures.length > 0) return true
      const state = await page.evaluate(() => window.__fastDocViewTest.state())
      return state.editorIdle !== false && state.isSaved === true
    }, 60_000, 50)
  } finally { page.off('console', listen) }
  if (failures.length > 0) throw new Error(`the save failed: ${failures.join(' | ')}`)
  return readDocx(file)
}

/** Writes a .docx holding `files` (part name -> XML), in the place of one that is there. */
export function writeDocxParts(target, files) {
  const locals = [], directory = []
  let at = 0
  for (const [name, xml] of Object.entries(files)) {
    const bytes = Buffer.from(xml, 'utf8'), packed = zlib.deflateRawSync(bytes), named = Buffer.from(name, 'utf8')
    // from "version needed" to the length of the name: the same in both headers
    const same = Buffer.alloc(24)
    same.writeUInt16LE(20, 0); same.writeUInt16LE(UTF8_NAMES, 2); same.writeUInt16LE(DEFLATED, 4); same.writeUInt16LE(FIRST_DAY, 8)
    same.writeUInt32LE(zlib.crc32(bytes), 10); same.writeUInt32LE(packed.length, 14); same.writeUInt32LE(bytes.length, 18); same.writeUInt16LE(named.length, 22)
    const local = Buffer.alloc(30), central = Buffer.alloc(46)
    local.writeUInt32LE(LOCAL, 0); same.copy(local, 4)
    central.writeUInt32LE(CENTRAL, 0); central.writeUInt16LE(20, 4); same.copy(central, 6); central.writeUInt32LE(at, 42)
    locals.push(local, named, packed)
    directory.push(central, named)
    at += local.length + named.length + packed.length
  }
  const middle = Buffer.concat(directory), end = Buffer.alloc(22), count = Object.keys(files).length
  end.writeUInt32LE(END, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(middle.length, 12); end.writeUInt32LE(at, 16)
  fs.writeFileSync(target, Buffer.concat([...locals, middle, end]))
}
