/** Line breaks in pasted text: CR LF, CR, vertical tab, form feed, line / paragraph separators. */
const LINE_BREAK = new RegExp('\\r\\n?|[\\v\\f' + String.fromCharCode(0x2028, 0x2029) + ']', 'g')
/** Control characters a .docx cannot hold in text (all but tab, line feed and CR; built from char codes: none in the source). */
const CONTROL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(8) + String.fromCharCode(14) + '-' + String.fromCharCode(31) + String.fromCharCode(127) + ']', 'g')

/**
 * The lines of a plain text pasted or dropped. Its last line end makes no paragraph, "one\n\n" being two lines (LibreOffice: sw/source/filter/ascii/parasc.cxx
 * SwASCIIParser::ReadChars, "We skip the last one at the end", from swdtflvr.cxx SwTransferable::PasteFileContent). VS Code keeps it
 * (cursorTypeEditOperations.ts PasteOperation._simplePaste); Word drops it too, wherever it is pasted (word-edit-fidelity paste-break-*).
 */
export function pastedTextLines(text: string): string[] {
  const lines = text.replace(LINE_BREAK, '\n').replace(CONTROL, '').split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}
