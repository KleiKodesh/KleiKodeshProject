/// <reference types="vite/client" />

interface Window {
  chrome?: {
    webview: {
      postMessage(message: unknown): void
      addEventListener(event: string, handler: (event: MessageEvent) => void): void
      removeEventListener(event: string, handler: (event: MessageEvent) => void): void
    }
  }
  /** Injected by C# on startup: the host (Windows, or Word) is dark. Later changes come as
   *  the 'hostTheme' event; see webview-host/hostTheme.ts. */
  __webviewHostIsDark?: boolean
}
