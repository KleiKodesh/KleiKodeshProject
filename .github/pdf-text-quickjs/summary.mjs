// Per kind: files, identical, differ, failures, total ms. NUMBERS ONLY.
import { readFileSync, readdirSync } from "node:fs";
const rows = readdirSync(".").filter(f => /^results-\d+\.tsv$/.test(f)).flatMap(f => readFileSync(f, "utf8").trim().split("\n")).filter(Boolean).map(l => l.split("\t"));
const by = {};
for (const [, kindRaw, , nms, qms, same] of rows) {
  const k = kindRaw.replace(/:.*/, ""); const s = (by[k] ??= { files: 0, identical: 0, differ: 0, nodeFail: 0, qjsFail: 0, nodeMs: 0, qjsMs: 0, slowest: 0 });
  s.files++; if (same === "identical") s.identical++; else if (same?.startsWith("differ")) s.differ++; else if (same === "qjs-failed") s.qjsFail++; else s.nodeFail++;
  if (nms && qms) { s.nodeMs += +nms; s.qjsMs += +qms; s.slowest = Math.max(s.slowest, +qms / Math.max(1, +nms)); }
}
console.log("RESULT kind\tfiles\tidentical\tdiffer\tqjsFailed\tnodeFailed\tnode_s\tqjs_s\tratio\tworstRatio");
for (const [k, s] of Object.entries(by).sort((a, b) => b[1].files - a[1].files))
  console.log(`RESULT ${k}\t${s.files}\t${s.identical}\t${s.differ}\t${s.qjsFail}\t${s.nodeFail}\t${(s.nodeMs/1000).toFixed(1)}\t${(s.qjsMs/1000).toFixed(1)}\t${(s.qjsMs/Math.max(1,s.nodeMs)).toFixed(1)}\t${s.slowest.toFixed(1)}`);
const differ = rows.filter(r => r[5]?.startsWith("differ") || r[5] === "qjs-failed").map(r => `${r[0]} ${r[1]} ${r[5]}`);
console.log("RESULT problem files: " + (differ.length ? "\n  " + differ.join("\n  ") : "none"));
