/*
 * Same-origin address for an opened PDF (desktop app).
 *
 * A page may only call print() on a frame of its own origin, and the opened files are served from
 * http://kitvei-localfile-open (the host's request interception, OpenedFileServer). This worker lives on the
 * app's own origin and answers /khs-open/<token>/<name> by reading the file from that server, so a hidden
 * iframe on /khs-open/... is same-origin and printable.
 *
 * The file is never held whole: the response body is a stream that pulls 4 MB ranges one after the other
 * (with one range read ahead). A single "bytes=0-" request is NOT streamed by the host (it answers only when
 * the whole body is ready), so the ranges are asked for explicitly. It proxies ONLY to
 * http://kitvei-localfile-open/<32 hex token>/<name>; any other address is left alone, and an unknown token
 * answers 404 (the file server itself answers 404 for it).
 */
const CHUNK = 4 * 1024 * 1024
const OPEN_PATH = /^\/khs-open\/([0-9a-f]{32})\/(.+)$/i
const FILE_SERVER = 'http://kitvei-localfile-open/'

self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()) })

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET' && request.method !== 'HEAD') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  const match = OPEN_PATH.exec(url.pathname)
  if (!match) return
  event.respondWith(serve(request, match[1], match[2]))
})

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Runs `task`, asking again (3 tries) when it fails: the file server answered the very first request after an app start
 * with a failure now and then (measured), and the next ones were fine.
 */
async function withRetry(task) {
  let lastError
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await task() } catch (error) { lastError = error; await pause(150 * (attempt + 1)) }
  }
  throw lastError
}

/** One range of the file from the file server; always an explicit Range header (a plain GET is not streamed). */
function readRange(source, from, to) {
  return withRetry(async () => {
    const reply = await fetch(source, { headers: { Range: 'bytes=' + from + '-' + to } })
    if (reply.status !== 206) { await reply.arrayBuffer(); throw new Error('file server answered ' + reply.status) }
    return new Uint8Array(await reply.arrayBuffer())
  })
}

async function serve(request, token, name) {
  const source = FILE_SERVER + token + '/' + name
  let total
  try {
    total = await withRetry(async () => {
      const probe = await fetch(source, { headers: { Range: 'bytes=0-0' } })
      const size = Number((probe.headers.get('content-range') || '').split('/')[1])
      await probe.arrayBuffer()
      if (probe.status === 404 || probe.status === 416) return 0 // unknown token / empty file: asking again changes nothing
      if (probe.status !== 206) throw new Error('probe answered ' + probe.status)
      return size
    })
  } catch {
    return new Response('file server unreachable', { status: 502 })
  }
  if (!(total > 0)) return new Response('not found', { status: 404 })

  // The range the reader (the PDF viewer) asked for, else the whole file.
  let start = 0
  let end = total - 1
  let status = 200
  const asked = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '')
  if (asked && (asked[1] || asked[2])) {
    start = asked[1] ? Number(asked[1]) : Math.max(0, total - Number(asked[2]))
    end = asked[1] && asked[2] ? Math.min(Number(asked[2]), total - 1) : total - 1
    if (start > end || start >= total) return new Response('range not satisfiable', { status: 416, headers: { 'content-range': 'bytes */' + total } })
    status = 206
  }
  const headers = { 'content-type': 'application/pdf', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), 'cache-control': 'no-store' }
  if (status === 206) headers['content-range'] = 'bytes ' + start + '-' + end + '/' + total
  if (request.method === 'HEAD') return new Response(null, { status, headers })

  let position = start
  let ahead = null // the next range, already being read
  const next = (from) => {
    const read = readRange(source, from, Math.min(from + CHUNK - 1, end))
    read.catch(() => {}) // reported when it is awaited
    return read
  }
  const body = new ReadableStream({
    async pull(controller) {
      if (position > end) { controller.close(); return }
      let bytes
      try {
        bytes = await (ahead || next(position))
      } catch (error) {
        controller.error(error)
        return
      }
      ahead = null
      position += bytes.length
      if (position <= end) ahead = next(position)
      controller.enqueue(bytes)
      if (position > end) controller.close()
    },
    cancel() { ahead = null },
  }, { highWaterMark: 0 })
  return new Response(body, { status, headers })
}
