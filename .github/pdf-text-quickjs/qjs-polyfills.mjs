// What pdf.js's legacy build expects from a browser/Node and QuickJS lacks. Minimal, for text extraction only.
import * as os from "qjs:os";
import { ReadableStream, WritableStream, TransformStream } from "web-streams-polyfill";
const g = globalThis;
g.setTimeout ??= (fn, ms, ...a) => os.setTimeout(() => fn(...a), ms || 0);
g.clearTimeout ??= h => os.clearTimeout(h);
g.queueMicrotask ??= fn => Promise.resolve().then(fn);
g.ReadableStream ??= ReadableStream; g.WritableStream ??= WritableStream; g.TransformStream ??= TransformStream;
// A real copy: pdf.js's worker clears the arrays it just sent (OperatorList.flush, text chunks), so an identity
// "clone" hands the main thread emptied arrays. Transferred ArrayBuffers are passed as they are.
g.structuredClone ??= (value, options) => {
  const transfer = new Set(options?.transfer ?? []);
  const seen = new Map();
  const copy = v => {
    if (v === null || typeof v !== "object") return v;
    if (seen.has(v)) return seen.get(v);
    if (v instanceof ArrayBuffer) { const c = transfer.has(v) ? v : v.slice(0); seen.set(v, c); return c; }
    if (ArrayBuffer.isView(v)) {
      const buf = copy(v.buffer);
      const c = v instanceof DataView ? new DataView(buf, v.byteOffset, v.byteLength) : new v.constructor(buf, v.byteOffset, v.length);
      seen.set(v, c); return c;
    }
    if (v instanceof Date) return new Date(v.getTime());
    if (v instanceof RegExp) return new RegExp(v.source, v.flags);
    if (v instanceof Map) { const c = new Map(); seen.set(v, c); for (const [k, x] of v) c.set(copy(k), copy(x)); return c; }
    if (v instanceof Set) { const c = new Set(); seen.set(v, c); for (const x of v) c.add(copy(x)); return c; }
    if (Array.isArray(v)) { const c = new Array(v.length); seen.set(v, c); for (let i = 0; i < v.length; i++) c[i] = copy(v[i]); return c; }
    if (v instanceof Error) { const c = new v.constructor(v.message); seen.set(v, c); c.name = v.name; if (typeof v.stack === "string") c.stack = v.stack; return c; }
    const c = {}; seen.set(v, c);
    for (const k of Object.keys(v)) { const x = v[k]; if (typeof x !== "function") c[k] = copy(x); }
    return c;
  };
  return copy(value);
};
g.navigator ??= { userAgent: "QuickJS", platform: "", language: "he" };
if (!g.TextDecoder) {
  g.TextDecoder = class {
    constructor(label = "utf-8", opts = {}) { this.enc = String(label).toLowerCase(); this.fatal = !!opts.fatal; }
    get encoding() { return this.enc; }
    decode(input) {
      if (input === undefined) return "";
      const b = input instanceof Uint8Array ? input : new Uint8Array(input.buffer ?? input, input.byteOffset ?? 0, input.byteLength);
      let s = "";
      if (this.enc === "utf-16be" || this.enc === "utf-16le" || this.enc === "utf-16") {
        const be = this.enc === "utf-16be";
        for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(be ? (b[i] << 8) | b[i + 1] : b[i] | (b[i + 1] << 8));
        return s;
      }
      if (this.enc === "utf-8" || this.enc === "utf8") {
        for (let i = 0; i < b.length;) {
          let c = b[i++];
          if (c >= 0xf0) c = ((c & 7) << 18) | ((b[i++] & 63) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63);
          else if (c >= 0xe0) c = ((c & 15) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63);
          else if (c >= 0xc0) c = ((c & 31) << 6) | (b[i++] & 63);
          s += String.fromCodePoint(c);
        }
        return s;
      }
      for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
      return s;
    }
  };
}
if (!g.TextEncoder) {
  g.TextEncoder = class {
    get encoding() { return "utf-8"; }
    encode(str = "") {
      const out = [];
      for (const ch of str) {
        let c = ch.codePointAt(0);
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
      return new Uint8Array(out);
    }
  };
}
if (!g.URL) {
  g.URL = class {
    constructor(u, base) { const s = String(u); if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && !base) throw new TypeError("Invalid URL"); this.href = s; this.protocol = (s.match(/^[a-z][a-z0-9+.-]*:/i) || [""])[0]; }
    toString() { return this.href; }
  };
}
// Stubs for browser classes pdf.js touches at load or in code paths text extraction does not use.
g.Blob ??= class { constructor(parts = [], opts = {}) { this.parts = parts; this.type = opts.type || ""; } };
g.URL.createObjectURL ??= () => "blob:qjs"; g.URL.revokeObjectURL ??= () => {};
g.DOMMatrix ??= class { constructor(m) { [this.a, this.b, this.c, this.d, this.e, this.f] = m || [1, 0, 0, 1, 0, 0]; } };
g.Path2D ??= class { addPath() {} moveTo() {} lineTo() {} bezierCurveTo() {} rect() {} closePath() {} };
g.ImageData ??= class { constructor(d, w, h) { this.data = d; this.width = w; this.height = h; } };
g.EventTarget ??= class { addEventListener() {} removeEventListener() {} dispatchEvent() { return true; } };
g.Event ??= class { constructor(type) { this.type = type; } };
g.AbortController ??= class { constructor() { this.signal = { aborted: false, addEventListener() {}, removeEventListener() {} }; } abort() { this.signal.aborted = true; } };
g.performance ??= { now: () => Date.now() };
g.crypto ??= { getRandomValues: a => { for (let i = 0; i < a.length; i++) a[i] = (Math.random() * 256) | 0; return a; } };
g.FinalizationRegistry ??= class { register() {} unregister() {} };
g.WeakRef ??= class { constructor(v) { this.v = v; } deref() { return this.v; } };
g.Headers ??= class { constructor() { this.m = new Map(); } get(k) { return this.m.get(k) ?? null; } set(k, v) { this.m.set(k, v); } has(k) { return this.m.has(k); } };
g.Request ??= class { constructor(url, init = {}) { this.url = url; Object.assign(this, init); } };
g.Response ??= class { constructor(body, init = {}) { this.body = body; this.status = init.status ?? 200; this.ok = this.status < 300; this.headers = new g.Headers(); } };
g.fetch ??= () => Promise.reject(new Error("fetch is not available in QuickJS"));
g.XMLHttpRequest ??= class { open() { throw new Error("XMLHttpRequest is not available in QuickJS"); } };
g.MessageChannel ??= class { constructor() { this.port1 = { postMessage() {}, close() {} }; this.port2 = { postMessage() {}, close() {} }; } };
g.OffscreenCanvas ??= class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return null; } };
g.Image ??= class {};
for (const k of ["warn", "error", "info", "debug", "trace"]) if (typeof console[k] !== "function") console[k] = (...a) => console.log(k.toUpperCase(), ...a);
class QjsAbortSignal extends g.EventTarget {
  constructor() { super(); this.aborted = false; this.reason = undefined; this.onabort = null; }
  throwIfAborted() { if (this.aborted) throw this.reason; }
  static abort(reason) { const s = new QjsAbortSignal(); s.aborted = true; s.reason = reason; return s; }
  static timeout() { return new QjsAbortSignal(); }
  static any() { return new QjsAbortSignal(); }
}
g.AbortSignal ??= QjsAbortSignal;
g.AbortController = class { constructor() { this.signal = new g.AbortSignal(); } abort(reason) { this.signal.aborted = true; this.signal.reason = reason; } };
