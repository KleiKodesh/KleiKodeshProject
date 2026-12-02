// Kind of each PDF, NUMBERS ONLY (never prints text): font types, unmapped glyphs, OCR layer (invisible text mode 3),
// images, Type3 fonts. Output: one TSV line per file.
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { readFileSync } from "node:fs";

const MAX_PAGES = 30;
console.log(["file", "pages", "textItems", "chars", "pua", "invisibleTextOps", "visibleTextOps", "images", "type3", "fontTypes", "kind"].join("\t"));
for (const path of process.argv.slice(2)) {
  let row;
  try {
    const task = getDocument({ data: new Uint8Array(readFileSync(path)), disableFontFace: true, verbosity: 0 });
    const doc = await task.promise;
    let items = 0, chars = 0, pua = 0, inv = 0, vis = 0, images = 0, type3 = 0;
    const fontTypes = new Set();
    const n = Math.min(doc.numPages, MAX_PAGES);
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const ops = await page.getOperatorList();
      let mode = 0;
      for (let k = 0; k < ops.fnArray.length; k++) {
        const fn = ops.fnArray[k];
        if (fn === OPS.setTextRenderingMode) mode = ops.argsArray[k][0];
        else if (fn === OPS.showText || fn === OPS.showSpacedText) { if (mode === 3 || mode === 7) inv++; else vis++; }
        else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) images++;
        else if (fn === OPS.setFont) {
          try { const f = page.commonObjs.get(ops.argsArray[k][0]); if (f) { fontTypes.add(f.isType3Font ? "Type3" : (f.type || "?") + (f.missingFile ? "-noembed" : "")); if (f.isType3Font) type3++; } } catch {}
        }
      }
      const tc = await page.getTextContent();
      items += tc.items.length;
      for (const it of tc.items) for (const ch of it.str) { chars++; const c = ch.codePointAt(0); if (c >= 0xe000 && c <= 0xf8ff) pua++; }
    }
    const kind = chars === 0 ? (images ? "image-only" : "empty")
      : inv > 0 && vis === 0 ? "ocr-layer"
      : pua > chars * 0.2 ? "unmapped-glyphs"
      : type3 > 0 ? "type3-text" : "text";
    row = [path, doc.numPages, items, chars, pua, inv, vis, images, type3, [...fontTypes].sort().join(","), kind];
    await task.destroy();
  } catch (e) {
    row = [path, "", "", "", "", "", "", "", "", "", "error:" + String(e && e.name)];
  }
  console.log(row.join("\t"));
}
