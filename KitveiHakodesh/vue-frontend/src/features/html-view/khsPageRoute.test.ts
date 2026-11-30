// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { HTML_PAGE_SANDBOX, hostedPageOrigin } from './htmlPageAddress'

// khs-route.js is a plain worker script (importScripts): load it into this scope.
new Function(readFileSync(new URL('../../../public/khs-pages/khs-route.js', import.meta.url), 'utf8'))()
type Route = { kind: 'serve'; target: string } | { kind: 'deny' } | null
const route = (globalThis as unknown as { khsPageRoute: (url: URL, origin: string) => Route }).khsPageRoute

const A = 'http://kitvei-pages-3'
const ask = (address: string, origin = A) => route(new URL(address), origin)

describe('khsPageRoute: one origin, one folder', () => {
  it('serves every path of its own origin from ITS slot only, query kept', () => {
    expect(ask(`${A}/index.html`)).toEqual({ kind: 'serve', target: 'http://kitvei-localhtml-3/index.html' })
    expect(ask(`${A}/img/a.png?v=2#x`)).toEqual({ kind: 'serve', target: 'http://kitvei-localhtml-3/img/a.png?v=2' })
    expect(ask(`${A}/%D7%90%23.html`)?.kind).toBe('serve')
  })

  it('no address picks another folder: a token-like path is just a path of this folder', () => {
    expect(ask(`${A}/0123456789abcdef0123456789abcdef/page.html`)).toEqual({
      kind: 'serve', target: 'http://kitvei-localhtml-3/0123456789abcdef0123456789abcdef/page.html' })
  })

  it('denies other folders\' origins, their served hosts, the app and every kitvei host', () => {
    expect(ask('http://kitvei-pages-4/index.html')).toEqual({ kind: 'deny' })
    expect(ask('http://kitvei-localhtml-4/index.html')).toEqual({ kind: 'deny' })
    expect(ask('http://kitvei-localhtml-3/index.html')).toEqual({ kind: 'deny' })
    expect(ask('http://kitveihakodesh-app/index.html')).toEqual({ kind: 'deny' })
    expect(ask('http://kitvei-localfile-open/abc/a.pdf')).toEqual({ kind: 'deny' })
    expect(ask('https://kiwix-app/index.html')).toEqual({ kind: 'deny' })
  })

  it('leaves the app\'s own boot files and the internet alone', () => {
    expect(ask(`${A}/khs-boot.html`)).toBeNull()
    expect(ask(`${A}/khs-sw.js`)).toBeNull()
    expect(ask(`${A}/khs-route.js`)).toBeNull()
    expect(ask('https://cdn.example.com/x.js')).toBeNull()
  })

  it('a worker on anything but a page origin serves nothing', () => {
    expect(ask(`${A}/index.html`, 'http://kitvei-pages')).toEqual({ kind: 'deny' })
    expect(ask(`${A}/index.html`, 'http://kitvei-pages-03')).toEqual({ kind: 'deny' })
    expect(ask(`${A}/index.html`, 'http://kitveihakodesh-app')).toEqual({ kind: 'deny' })
  })
})

describe('hostedPageOrigin', () => {
  it('reads the folder origin of a hosted page address', () => {
    expect(hostedPageOrigin(`${A}/%D7%90%23.html`)).toBe(A)
    expect(hostedPageOrigin('HTTP://KITVEI-PAGES-12/a.html')).toBe('http://kitvei-pages-12')
    expect(hostedPageOrigin('http://kitvei-pages-1/')).toBeNull()
    expect(hostedPageOrigin('http://kitvei-pages-01/a.html')).toBeNull()
    expect(hostedPageOrigin('http://kitvei-localfile-open/x/a.pdf')).toBeNull()
    expect(hostedPageOrigin('/khs-file/x.html')).toBeNull()
    expect(hostedPageOrigin(null)).toBeNull()
  })

  it('the sandbox never lets a page out of its frame', () => {
    expect(HTML_PAGE_SANDBOX).not.toMatch(/allow-top-navigation|allow-popups-to-escape-sandbox/)
  })
})
