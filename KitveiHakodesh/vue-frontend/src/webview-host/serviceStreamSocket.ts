/**
 * Dev only: all of the page's service streams over ONE WebSocket (the service's Http/StreamSocket.cs, which
 * describes the messages). A browser opens at most six HTTP/1.1 connections to a host, so a connection per
 * stream left none for ordinary calls once six streams were open.
 */
const OPEN = 1, CANCEL = 2, ACK = 3
const FRAME = 1, END = 2
const HEADER_BYTES = 5
const SUBPROTOCOL = 'khs-streams'

export interface StreamSink {
  frame(envelope: Uint8Array): void
  /** The stream is over; `error` when the socket was lost under it. */
  end(error: Error | null): void
}

export class ServiceStreamSocket {
  private readonly sinks = new Map<number, StreamSink>()
  private lastId = 0

  private constructor(private readonly socket: WebSocket) {
    socket.onmessage = (e: MessageEvent<ArrayBuffer>) => this.receive(e.data)
    socket.onclose = () => {
      const lost = [...this.sinks.values()]
      this.sinks.clear()
      for (const sink of lost) sink.end(new Error('the connection to the service was closed'))
    }
  }

  /** Connects; rejects when the service is not there or refuses the token (a browser does not tell which). */
  static connect(base: string, token: string): Promise<ServiceStreamSocket> {
    return new Promise((resolve, reject) => {
      // A WebSocket takes no headers of ours: the token goes as a second subprotocol.
      const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/streams`, [SUBPROTOCOL, token])
      socket.binaryType = 'arraybuffer'
      socket.onopen = () => resolve(new ServiceStreamSocket(socket))
      socket.onclose = (e) => reject(new Error(`stream socket refused (${e.code})`))
    })
  }

  get isOpen(): boolean { return this.socket.readyState === WebSocket.OPEN }

  open(request: ArrayBuffer, sink: StreamSink): number {
    const id = ++this.lastId
    this.sinks.set(id, sink)
    this.send(OPEN, id, new Uint8Array(request))
    return id
  }

  /** The page consumed `count` more frames: the service may send as many again. */
  ack(id: number, count: number): void {
    const payload = new Uint8Array(4)
    new DataView(payload.buffer).setInt32(0, count, true)
    if (this.sinks.has(id)) this.send(ACK, id, payload)
  }

  /** Stops a stream; nothing for one that already ended. */
  cancel(id: number): void {
    if (this.sinks.delete(id)) this.send(CANCEL, id)
  }

  private send(kind: number, id: number, payload: Uint8Array = new Uint8Array(0)): void {
    const message = new Uint8Array(HEADER_BYTES + payload.length)
    message[0] = kind
    new DataView(message.buffer).setInt32(1, id, true)
    message.set(payload, HEADER_BYTES)
    this.socket.send(message)
  }

  private receive(data: ArrayBuffer): void {
    const view = new DataView(data)
    const id = view.getInt32(1, true)
    const sink = this.sinks.get(id)
    if (!sink) return // cancelled while this was on its way
    if (view.getUint8(0) === FRAME) sink.frame(new Uint8Array(data, HEADER_BYTES))
    else if (view.getUint8(0) === END) {
      this.sinks.delete(id)
      sink.end(null)
    }
  }
}
