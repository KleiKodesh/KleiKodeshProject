// The same extraction in QuickJS (quickjs-ng qjs), bundled with esbuild together with pdf.js and polyfills.
import "./qjs-polyfills.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import * as worker from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import * as std from "qjs:std";
globalThis.pdfjsWorker = worker;   // main-thread ("fake") worker: no Worker in QuickJS

function readBinary(path) {
  const f = std.open(path, "rb");
  f.seek(0, std.SEEK_END); const n = f.tell(); f.seek(0, std.SEEK_SET);
  const buf = new Uint8Array(n); f.read(buf.buffer, 0, n); f.close();
  return buf;
}
async function main() {
  for (const path of scriptArgs.slice(1)) {
    const t0 = Date.now();
    const task = pdfjs.getDocument({ data: readBinary(path), useSystemFonts: false, disableFontFace: true, isEvalSupported: false, verbosity: 5 }); const doc = await task.promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const tc = await (await doc.getPage(i)).getTextContent();
      if (i === 1) { const page1 = await doc.getPage(1); const ops = await page1.getOperatorList(); const names = {}; for (const fn of ops.fnArray) names[fn] = (names[fn] || 0) + 1; console.log(`DIAG ops=${ops.fnArray.length} showText(44)=${names[44] || 0} showSpacedText(45)=${names[45] || 0} setFont(37)=${names[37] || 0} byFn=${JSON.stringify(names)}`); }
      if (i === 1) console.log(`DIAG items=${tc.items.length} first=${JSON.stringify(tc.items.slice(0, 3))} styles=${Object.keys(tc.styles).length}`);
      pages.push(tc.items.map(it => it.str + (it.hasEOL ? "\n" : "")).join(""));
    }
    const ms = Date.now() - t0;
    const out = std.open(path + ".qjs.json", "w"); out.puts(JSON.stringify(pages)); out.close();
    console.log(`RESULT qjs ${path} pages=${doc.numPages} ms=${ms}`);
    await task.destroy();
  }
}
main().catch(e => { console.log("ERROR " + e + "\n" + (e && e.stack)); std.exit(1); });
