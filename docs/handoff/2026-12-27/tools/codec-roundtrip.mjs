import { build } from '/home/user/work/rev-golden/paged-view/node_modules/esbuild/lib/main.js'
await build({ stdin: { contents: "export * from './pagedLayoutCodec'; export * from './pagedPageList'", resolveDir: '/home/user/work/rev-golden/paged-view/src', loader: 'ts' }, bundle: true, format: 'esm', outfile: '/tmp/claude-0/s/644687074087/scratchpad/codec-out.mjs', logLevel: 'error' })
const m = await import('/tmp/claude-0/s/644687074087/scratchpad/codec-out.mjs'); console.log(Object.keys(m))
let bad = 0, worst = 0
for (let r = 0; r < 3000; r++) {
  const pages = new m.PagedPageList(), g = { key: 'k' + r, pageWidth: 794, pageHeight: 1123, bodyLeft: 96, bodyTop: 96, bodyWidth: 602, bodyHeight: 700 + Math.random() * 300 }
  const want = []
  let block = 0
  for (let i = 0; i < 40; i++) { block += Math.floor(Math.random() * 4); const own = Math.random() < .5 ? g.bodyHeight : 300 + Math.random() * 300, q = Math.random(), gap = q < .4 ? 0 : Math.random() * 30, ends = Math.random() < .3; pages.push({ block, offset: i, y0: 0 }, g, own, [], gap, ends); want.push([own, gap, ends]) }
  const bytes = m.encodePagedLayout({ weightPerPage: 1, measuredWeight: 1, measuredPages: 40, regions: [{ kind: 'run', run: { pages, next: null } }] })
  const back = m.decodePagedLayout(bytes).regions[0].run.pages
  for (let i = 0; i < 40; i++) { const e = Math.max(Math.abs(back.bodyHeightAt(i) - want[i][0]), Math.abs(back.bodyHeightAt(i) + back.lastLineGapAt(i) - want[i][0] - want[i][1])); worst = Math.max(worst, e); if (back.endsAtNextAt(i) !== want[i][2] || e > 1 / 64 || (want[i][1] === 0 && back.lastLineGapAt(i) !== 0)) bad++ }
}
console.log('codec pages 120000 wrong', bad, 'worst', worst)
