/**
 * The parts of notebook-scenario.mjs, a runner each in notebook-live.yml, and which checks are in which: read from the scenario itself,
 * where a line `part('<name>')` says whose the checks after it are. notebook-live-plan.mjs fails a run whose checks are not each in one.
 */
import fs from 'node:fs'

/** The seconds: the checks of each in run 52009851560 (no longer than the scenarios beside them, so more parts would end the run no sooner). */
export const PARTS = {
  text: 'typing, paste, copy, a long document\'s rows, notebooks of their own (155 s)',
  format: 'formatting, the ribbon, lists, styles; 50,000 paragraphs (135 s)',
  notes: 'find and replace, notes, tables, the Pages view, keys while edits wait (130 s)',
  breaks: 'keys at page and column breaks, a tracked insertion and a content control (145 s)',
}
/** In every part: the notebook opened, and what is looked at when its checks are over. */
const EVERY = 'every'

/** The checks of the scenario in their order, each with its part. Throws for one in no part or an unknown one, two of one name, a part with none. */
export function notebookChecks(source = fs.readFileSync(new URL('./notebook-scenario.mjs', import.meta.url), 'utf8')) {
  const checks = []
  let part = null
  for (const [at, line] of source.split('\n').entries()) {
    const where = `notebook-scenario.mjs:${at + 1}`
    const marked = /^\s*part\('([^']*)'\)/.exec(line)
    if (marked) {
      part = marked[1]
      if (part !== EVERY && !Object.hasOwn(PARTS, part)) throw new Error(`${where}: no such part: ${part}. There are: ${Object.keys(PARTS).join(' ')} ${EVERY}`)
    }
    if (!/\bawait check\(/.test(line)) continue
    const name = /^\s*await check\('((?:[^'\\]|\\.)*)', async /.exec(line)?.[1].replace(/\\(.)/g, '$1')
    if (!name) throw new Error(`${where}: a check whose name is not written on its line in '...'`)
    if (!part) throw new Error(`${where}: "${name}" is in no part`)
    if (checks.some((one) => one.name === name)) throw new Error(`${where}: a second check of the name "${name}"`)
    checks.push({ name, part })
  }
  for (const one of Object.keys(PARTS)) if (!checks.some((check) => check.part === one)) throw new Error(`notebook-scenario.mjs: no check in the part ${one}`)
  return checks
}

/** The names of the checks run in `part`. */
export function checksOf(checks, part) {
  if (!Object.hasOwn(PARTS, part)) throw new Error(`no such part of the notebook scenario: ${part}. There are: ${Object.keys(PARTS).join(' ')}`)
  return checks.filter((one) => one.part === part || one.part === EVERY).map((one) => one.name)
}
