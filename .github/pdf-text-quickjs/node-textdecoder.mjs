// Node with the QuickJS TextDecoder/TextEncoder polyfills (to isolate the empty-text cause).
delete globalThis.TextDecoder; delete globalThis.TextEncoder;
const src = (await import("node:fs")).readFileSync(new URL("./qjs-polyfills.mjs", import.meta.url), "utf8");
const a = src.indexOf("if (!g.TextDecoder)"), b = src.indexOf("if (!g.URL)");
new Function("g", src.slice(a, b))(globalThis);
