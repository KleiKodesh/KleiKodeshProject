// Functions PDF.js (pdfjs-dist, the modern build) calls that the oldest supported WebView2 (125) lacks. Each is added
// only where the browser has none, so a current WebView2 runs its own. Loaded twice: by the page (main.ts, first) and
// at the head of the PDF worker's file (vite.config.ts pdfjsResourcesPlugin), which is a realm of its own - so plain
// script only, no import or export. A pdfjs-dist update may need more: e2e-hosted/oldest-webview2.mjs finds out.
;(() => {
  const add = (target, name, value) => {
    if (typeof target[name] !== 'function') Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false })
  }

  // Chromium 126
  add(URL, 'parse', function parse(url, base) {
    try { return new URL(url, base) } catch { return null }
  })

  // Chromium 128
  add(Promise, 'try', function (callback, ...args) {
    return new this((resolve) => resolve(callback(...args)))
  })

  // Chromium 132
  for (const type of [Response, Blob]) {
    add(type.prototype, 'bytes', async function bytes() { return new Uint8Array(await this.arrayBuffer()) })
  }

  // Chromium 136. A leading letter or digit and every character with a meaning in a pattern is escaped, as the standard does.
  add(RegExp, 'escape', function escape(text) {
    if (typeof text !== 'string') throw new TypeError('RegExp.escape needs a string')
    const code = (ch) => {
      const n = ch.charCodeAt(0)
      return n < 256 ? '\\x' + n.toString(16).padStart(2, '0') : '\\u' + n.toString(16).padStart(4, '0')
    }
    const control = { '\t': '\\t', '\n': '\\n', '\v': '\\v', '\f': '\\f', '\r': '\\r' }
    return text.replace(/^[0-9A-Za-z]|[\^$\\.*+?()[\]{}|/]|[,\-=<>#&!%:;@~'`"]|\s|[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (ch) =>
      ch.length === 2 ? ch : control[ch] ?? (/[\^$\\.*+?()[\]{}|/]/.test(ch) ? '\\' + ch : code(ch)))
  })

  // Chromium 140
  add(Uint8Array, 'fromBase64', function fromBase64(text) {
    return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0))
  })
  add(Uint8Array.prototype, 'toBase64', function toBase64() {
    let binary = ''
    for (let i = 0; i < this.length; i += 0x8000) binary += String.fromCharCode(...this.subarray(i, i + 0x8000))
    return btoa(binary)
  })

  // Chromium 145
  for (const type of [Map, WeakMap]) {
    add(type.prototype, 'getOrInsert', function getOrInsert(key, value) {
      if (!this.has(key)) this.set(key, value)
      return this.get(key)
    })
    add(type.prototype, 'getOrInsertComputed', function getOrInsertComputed(key, compute) {
      if (!this.has(key)) this.set(key, compute(key))
      return this.get(key)
    })
  }

  // Chromium 147. Neumaier's compensated sum: the native one is exact to the last bit, this one nearly always.
  add(Math, 'sumPrecise', function sumPrecise(numbers) {
    let sum = -0
    let lost = 0
    for (const n of numbers) {
      if (typeof n !== 'number') throw new TypeError('Math.sumPrecise needs numbers')
      const next = sum + n
      lost += Math.abs(sum) >= Math.abs(n) ? sum - next + n : n - next + sum
      sum = next
    }
    return Number.isFinite(sum) && lost ? sum + lost : sum
  })
})()
