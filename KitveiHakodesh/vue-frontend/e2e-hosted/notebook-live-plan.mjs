#!/usr/bin/env node
/**
 * What a run of notebook-live.yml does: the scenarios asked for by name, a job each, and the key the AOT service is kept under.
 *   node e2e-hosted/notebook-live-plan.mjs "<names, by spaces or commas>"        (GITHUB_OUTPUT gets matrix, frontends, service-key)
 * A new scenario: one line in SCENARIOS (and its flag in run-hosted-rig.mjs).
 */
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checksOf, notebookChecks, PARTS } from './notebook-parts.mjs'

// rig: the flags of run-hosted-rig.mjs. before / after: Monaco's side of a timing, on the same runner (its files in $monaco). alone: checks without the app, by spaces.
// names: the frontend with its function names (a run with --profile). minutes: a hang ends there. The strings are read by PowerShell.
const sample = '../FastDocView/samples/dor-hamelaktim-shabbat.docx'
const COMMAND_SPEED = ['flow-start', 'flow-middle', 'flow-end', 'pages-start', 'pages-middle', 'pages-end']
const SCENARIOS = {
  // typing, Enter, Backspace, paste, undo, formatting, find & replace, notes, tables, the Pages view, 50,000 paragraphs
  // in parts side by side (PARTS in notebook-parts.mjs), each by its own name too; notebook = all of them
  ...Object.fromEntries(Object.keys(PARTS).map((part) => [`notebook-${part}`, { rig: `--notebook --notebook-part ${part}`, minutes: 12 }])),
  // the user's own files: edit toggle, Save, AutoSave, close prompts, crash recovery
  'file-editing': { rig: '--file-editing', minutes: 12 },
  // in Chromium alone: selections over a page's edge (the edits, drags and copies of exactly the text selected), and the cells of a table's row cut between pages
  'page-edge': { alone: 'page-edge/edge.mjs page-edge/cells-over-pages.mjs', chromium: true, minutes: 8 },
  // a long document switched from the Pages view to the continuous view while its pages are laid out, no blank rows
  'view-switch': { rig: '--view-switch', minutes: 12 },
  // a letter or a Backspace undone and redone at once, the paragraph drawn is the one in the file
  'undo-redraw': { rig: '--undo-redraw', minutes: 12 },
  // typing, keys and the mouse at the fields of a paragraph, both views
  'field-typing': { rig: '--field-typing', minutes: 12 },
  'caret-places': { rig: '--caret-places', minutes: 15 },
  // SEQ captions show their new number at once after an edit above them, both views
  'field-counters': { rig: '--field-counters', minutes: 12 },
  // a PDF with a note and pages turned in the organizer, both unsaved, closed: asked once, both in the file
  'pdf-unsaved': { rig: '--pdf-unsaved', minutes: 12 },
  'format-drawing': { rig: '--format-drawing', minutes: 10 },
  'format-two-windows': { rig: '--format-two-windows', minutes: 8 },
  'join-at-key': { rig: '--join-at-key', minutes: 5 },
  // a run without text makes no line: big words deleted, typed on
  'empty-runs': { rig: '--empty-runs', minutes: 5 },
  'hidden-paragraphs': { rig: '--hidden-paragraphs', minutes: 3 },
  'nested-end': { rig: '--nested-end', minutes: 4 },
  // Replace All by expressions: groups, the case kept, over a field and a note's mark, both views; a match without an end stopped
  'find-expression': { rig: '--find-expression', minutes: 12 },
  // keys, selections, a copy and a find around the manual breaks of justified paragraphs, against the saved file
  'justified-break': { rig: '--justified-break', minutes: 15 },
  // an answer larger than the memory the host shares with the page comes as the ordinary message
  'large-reply': { rig: '--large-reply', minutes: 5 },
  // words beside an object: whole in a column of 160 pt or more, broken in a narrower one, whatever makes it narrow
  'file-watch': { rig: '--file-watch', minutes: 12 },
  // the service ended while the user types, and started again by the app itself: every edit made once
  'service-dies': { rig: '--service-dies', minutes: 12 },
  'narrow-column': { rig: '--narrow-column', minutes: 12 },
  // headers and footers typed on the page, what each page shows; timing: a letter typed in one, beside a letter in Monaco
  'header-footer': { before: 'monaco-held-enter.mjs $monaco "$env:RUNNER_TEMP/monaco-typed.json" typed', rig: '--header-footer --monaco "$env:RUNNER_TEMP/monaco-typed.json"', minutes: 15 },
  // a table's cells selected by keys (LibreOffice's own answers) and mouse, both views and a second window
  'cell-selection': { rig: '--cell-selection', minutes: 15 },
  // keys pressed while an edit waits act on what the keys before them left: the same text, looks and caret slowly, held back and 0-30 ms apart, both views
  // (SETS: keys-in-turn = both)
  'keys-in-turn-1': { rig: '--keys-in-turn-1', minutes: 15 },
  'keys-in-turn-2': { rig: '--keys-in-turn-2', minutes: 15 },
  // another program writes the open file while the caret stands in it: typing goes on in the same paragraph, or in none and it is told
  'file-changed': { rig: '--file-changed', minutes: 28 },
  // the same file written by another program while it is read in the Pages view: the pages stay, another page size, font and header are taken in
  'pages-reread': { rig: '--pages-reread', minutes: 10 },
  'file-changed-pages': { rig: '--file-changed-pages', minutes: 28 },
  // everything selected, then a key that moves the caret, and letters at once or later: at the right end of the document
  'select-all': { rig: '--select-all', minutes: 8 },
  // a paragraph that holds only a picture: letters typed beside it, one after the other, stand in their order
  'beside-picture': { rig: '--beside-picture', minutes: 8 },
  // a table over many pages: the caret, selections, copies, Find, the spelling marks, letters and moves over the pages' ends; also under merged cells
  'long-table': { rig: '--long-table', minutes: 12 },
  // timing: Enter held for two seconds at the top of 50,000 paragraphs, one window and two
  'held-enter': { before: 'monaco-held-enter.mjs $monaco "$env:RUNNER_TEMP/monaco-held-enter.json"', rig: '--held-enter --monaco "$env:RUNNER_TEMP/monaco-held-enter.json"', minutes: 15 },
  // timing: Replace All, undo and redo on the 123,000-paragraph sample, key press to changed text (replace_cases: which)
  'replace-speed': { rig: `--replace-speed ${sample} --cases "$env:REPLACE_CASES" --profile "$env:RUNNER_TEMP/replace.cpuprofile"`, after: `monaco-replace-speed.mjs ${sample} $monaco "$env:REPLACE_CASES"`, chromium: true, names: true, minutes: 40 },
  // timing, two jobs for each place (SETS: command-speed-flow-start = both; command-speed = all twelve): every small command on 50,000 paragraphs, where the user stands (command_speed_filter: only the commands it matches)
  ...Object.fromEntries(COMMAND_SPEED.flatMap((place) => [`${place}-1`, `${place}-2`]).map((place) => [`command-speed-${place}`, {
    before: `monaco-command-speed.mjs ${place} $monaco "$env:RUNNER_TEMP/monaco-command-speed.json"`,
    rig: `--command-speed ${place} --monaco "$env:RUNNER_TEMP/monaco-command-speed.json" --profile unused`, names: true, minutes: 45,
  }])),
}
const WHOLE = ['notebook', 'file-editing', 'page-edge']
const halves = (place) => [`command-speed-${place}-1`, `command-speed-${place}-2`]
const SETS = {
  notebook: Object.keys(PARTS).map((part) => `notebook-${part}`),
  'keys-in-turn': ['keys-in-turn-1', 'keys-in-turn-2'],
  'command-speed': COMMAND_SPEED.flatMap(halves),
  ...Object.fromEntries(COMMAND_SPEED.map((place) => [`command-speed-${place}`, halves(place)])),
}

const asked = (process.argv[2] ?? '').split(/[\s,]+/).filter(Boolean)
const names = [...new Set((asked.length > 0 ? asked : WHOLE).flatMap((name) => Object.hasOwn(SETS, name) ? SETS[name] : name))]
const unknown = names.filter((name) => !Object.hasOwn(SCENARIOS, name))
if (unknown.length > 0) {
  console.log(`::error::no such scenario: ${unknown.join(' ')}. There are: ${[...Object.keys(SETS), ...Object.keys(SCENARIOS)].join(' ')}`)
  process.exit(1)
}
// before anything is built: every check of the notebook scenario in exactly one part (or in every one)
try {
  const checks = notebookChecks()
  for (const part of Object.keys(PARTS)) console.log([`notebook-${part}:`, ...checksOf(checks, part)].join('\n  '))
} catch (error) {
  console.log(`::error::${error.message}`)
  process.exit(1)
}

/**
 * The key of the service: the git tree of this commit (submodules by their pins) without the parts named here, which no project of the service reads.
 * What is not named is in the key: a new folder makes a new service, never a stale one.
 */
const NOT_READ = {
  '': ['KitveiHakodesh', '.github', '.claude', '.vscode', 'docs', 'CLAUDE.md', 'README.md', 'RELEASE_NOTES.txt'],
  KitveiHakodesh: ['CSharpBackend', 'FastDocView', 'vue-frontend', 'vue-windowed-scroller', 'calendar-rs', 'kleikodesh-zmanim.js', '.claude', '.vscode', '.vite', 'docs', 'CLAUDE.md', 'README.md', 'suggestions.txt'],
  'KitveiHakodesh/CSharpBackend': ['KitveiHakodeshService.LinuxDevHost'],
  'KitveiHakodesh/FastDocView': ['paged-view', 'vue-demo', 'docs', 'samples', 'test-data', 'scripts', '.github', 'FastDocView.Tests', 'FastDocView.DevServer', 'FastDocView.Viewer', 'FastDocView.ColdBench', 'FastDocView.SchemaCheck',
    'AGENTS.md', 'CLAUDE.md', 'LEARNINGS.md', 'NOTES.md', 'README.md', 'REFERENCES.md'],
}
// read by the service's build from folders left out above: the notices' package list, the license file of files bundled by hand, and how it is built
const READ_TOO = ['KitveiHakodesh/vue-frontend/package-lock.json', 'KitveiHakodesh/vue-frontend/public/LICENSE', 'KitveiHakodesh/vue-frontend/e2e-hosted/rig-builds.mjs']
function serviceKey() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const entries = (cwd, commit, folder) => git(cwd, 'ls-tree', folder ? `${commit}:${folder}` : commit).split('\n').filter(Boolean)
  const kept = (lines, folder) => lines.filter((line) => !NOT_READ[folder].includes(line.split('\t')[1])).map((line) => `${folder}\t${line}`)
  // FastDocView's own tree, without its files: its pin alone would change with the Pages view too
  const pin = entries(root, 'HEAD', 'KitveiHakodesh').find((line) => line.endsWith('\tFastDocView')).split(/\s/)[2]
  const url = git(root, 'config', '-f', '.gitmodules', 'submodule.KitveiHakodesh/FastDocView.url').trim()
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-doc-view-'))
  git(bare, 'init', '-q', '--bare')
  git(bare, 'fetch', '-q', '--depth', '1', '--filter=blob:none', url, pin)
  const held = [
    ...kept(entries(root, 'HEAD', ''), ''),
    ...kept(entries(root, 'HEAD', 'KitveiHakodesh'), 'KitveiHakodesh'),
    ...kept(entries(root, 'HEAD', 'KitveiHakodesh/CSharpBackend'), 'KitveiHakodesh/CSharpBackend'),
    ...kept(entries(bare, pin, ''), 'KitveiHakodesh/FastDocView'),
    ...READ_TOO.map((file) => git(root, 'ls-tree', 'HEAD', '--', file).trim() || `none\t${file}`),
  ]
  fs.rmSync(bare, { recursive: true, force: true })
  // the SDK and the runner's image move by themselves: a service is never kept longer than its week
  const day = new Date(), monday = new Date(day - ((day.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10)
  console.log(held.join('\n'))
  return `rig-service-${monday}-${crypto.createHash('sha256').update(held.join('\n')).digest('hex').slice(0, 24)}`
}

const chosen = names.map((name) => ({ name, rig: '', before: '', after: '', alone: '', chromium: false, names: false, ...SCENARIOS[name] }))
const outputs = {
  matrix: JSON.stringify(chosen),
  frontends: [chosen.some((one) => one.rig && !one.names) && 'frontend', chosen.some((one) => one.names) && 'frontend-names'].filter(Boolean).join(' '),
  'service-key': serviceKey(),
}
for (const [name, value] of Object.entries(outputs)) console.log(`${name}=${value}`)
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`).join(''))
