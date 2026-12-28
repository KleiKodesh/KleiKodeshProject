/**
 * What the Replace All speed test replaces, the same for the app (replace-speed-scenario.mjs) and for Monaco (monaco-replace-speed.mjs).
 * `gone` / `come`: a text no drawn row holds any more, and one that some row holds, once it is replaced (the other way round after an undo); without `gone`, `come` alone is looked for.
 */
const LETTERS = '[\\u05d0-\\u05ea]'

export const REPLACE_CASES = {
  plain: { find: 'שבת', replace: 'קקק', gone: 'שבת', come: 'קקק' },
  // a plain text, its replacement made from each match
  keepCase: { find: 'שבת', replace: 'קקק', preserveCase: true, gone: 'שבת', come: 'קקק' },
  // an expression that begins with a letter, one fixed text for every match
  regex: { find: 'ש[בפ]ת', replace: 'קקק', isRegex: true, gone: 'שבת', come: 'קקק' },
  // the new text made from the match's group
  groups: { find: 'ש(בת)', replace: 'קק$1', isRegex: true, gone: 'שבת', come: 'קקבת' },
  // one that begins at every letter, whole words around the one looked for, both turned about it
  words: { find: `(${LETTERS}*)שבת(${LETTERS}*)`, replace: '$2קקק$1', isRegex: true, gone: 'שבת', come: 'קקק' },
  // a Unicode property: its characters are told to the service by the page's engine
  property: { find: '(\\p{Script=Hebrew}*)שבת', replace: '$1קקק', isRegex: true, gone: 'שבת', come: 'קקק' },
  // what only the page's own engine reads (a group inside a repeated part): the texts are handed over and matched there
  pageOnly: { find: '(?:(ש)בת)+', replace: 'קקק', isRegex: true, gone: 'שבת', come: 'קקק' },
  // one that names a line end (its second part matches nowhere)
  lineEnd: { find: 'שבת|\\nקקקקק', replace: 'קקק', isRegex: true, gone: 'שבת', come: 'קקק' },
  // every paragraph's end: a text before it, one over it, and it gone, the paragraphs joined
  lineEnds: { find: '\\n+', replace: 'קקק\\n', isRegex: true, come: 'קקק' },
  overLineEnds: { find: '(.)\\n(.)', replace: '$1קקק\\n$2', isRegex: true, come: 'קקק' },
  joinedLines: { find: '\\n', replace: ' קקק ', isRegex: true, come: 'קקק' },
}

/** The cases named in `names` ("plain,groups"); "all": every one. */
export function replaceCases(names) {
  const asked = names === 'all' ? Object.keys(REPLACE_CASES) : names.split(',').map((name) => name.trim()).filter(Boolean)
  return asked.map((name) => {
    if (!REPLACE_CASES[name]) throw new Error(`No Replace All case "${name}": ${Object.keys(REPLACE_CASES).join(', ')}`)
    return { name, ...REPLACE_CASES[name] }
  })
}
