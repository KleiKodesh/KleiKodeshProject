// Reference: pdf.js in Node (V8). Prints per-file timing and writes each page's text as JSON.
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { readFileSync, writeFileSync } from "node:fs";
for (const path of process.argv.slice(2)) {
  const t0 = performance.now();
  const task = getDocument({ data: new Uint8Array(readFileSync(path)), useSystemFonts: false, disableFontFace: true }); const doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    if (i === 1) console.log(`DIAG items=${tc.items.length}`);
    pages.push(tc.items.map(it => it.str + (it.hasEOL ? "\n" : "")).join(""));
  }
  const ms = performance.now() - t0;
  writeFileSync(path + ".node.json", JSON.stringify(pages));
  console.log(`RESULT node ${path} pages=${doc.numPages} ms=${ms.toFixed(0)}`);
  await task.destroy();
}
