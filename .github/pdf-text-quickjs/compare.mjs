// Same text? Per file: pages equal, and the first differing page shown.
import { readFileSync } from "node:fs";
for (const path of process.argv.slice(2)) {
  let a, b;
  try { a = JSON.parse(readFileSync(path + ".node.json", "utf8")); b = JSON.parse(readFileSync(path + ".qjs.json", "utf8")); }
  catch (e) { console.log(`RESULT compare ${path} missing: ${e.message}`); continue; }
  const same = a.filter((p, i) => p === b[i]).length;
  console.log(`RESULT compare ${path} pages node=${a.length} qjs=${b.length} identical=${same}`);
  const d = a.findIndex((p, i) => p !== b[i]);
  if (d >= 0) console.log(`  first diff page ${d + 1}\n  node: ${JSON.stringify(a[d].slice(0, 200))}\n  qjs:  ${JSON.stringify((b[d] ?? "").slice(0, 200))}`);
}
