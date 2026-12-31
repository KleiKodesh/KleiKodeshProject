import fs from 'node:fs'
const s = JSON.parse(fs.readFileSync(process.argv[2])), m = s.snapshot.meta, N = m.node_fields.length, E = m.edge_fields.length, st = s.strings, n = s.nodes, e = s.edges
const nt = m.node_types[0], et = m.edge_types[0], count = n.length / N, first = new Uint32Array(count + 1)
for (let i = 0, a = 0; i < count; i++) { first[i] = a; a += n[i * N + 4]; first[i + 1] = a }
const parent = new Int32Array(count).fill(-1), via = new Int32Array(count), q = [0]; parent[0] = 0
for (let h = 0; h < q.length; h++) { const i = q[h]; for (let k = first[i]; k < first[i + 1]; k++) { if (et[e[k * E]] === 'weak') continue; if (/part of key/.test(et[e[k*E]] === 'element' || et[e[k*E]] === 'hidden' ? '' : st[e[k*E+1]])) continue; const t = e[k * E + 2] / N; if (parent[t] < 0) { parent[t] = i; via[t] = k; q.push(t) } } }
const ename = (k) => { const t = et[e[k * E]]; return t === 'element' || t === 'hidden' ? `[${e[k * E + 1]}]` : (t === 'context' ? 'ctx:' : '') + st[e[k * E + 1]] }
const want = process.argv[3].split(',')
for (let i = 0; i < count; i++) { if (nt[n[i * N]] !== 'object') continue; const names = new Set(); for (let k = first[i]; k < first[i + 1]; k++) if (et[e[k * E]] === 'property') names.add(st[e[k * E + 1]])
  if (!want.every((w) => names.has(w)) || parent[i] < 0) continue
  const p = []; for (let j = i; j && p.length < 24; j = parent[j]) p.push(`${ename(via[j])}<${st[n[j * N + 1]].slice(0, 50)}`)
  console.log('--', p.join('\n   ')) }
