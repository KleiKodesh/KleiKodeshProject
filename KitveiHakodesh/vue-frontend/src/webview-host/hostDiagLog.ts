/**
 * Writes one line into the desktop app's own log (logs\pdf-open.log beside the app) so a stuck open
 * can be read afterwards without DevTools. Fire and forget; does nothing outside the desktop host
 * (dev server, browser). Never throws.
 */
export function hostDiagLog(topic: string, text: string): void {
  try {
    window.chrome?.webview?.postMessage({ id: '0', action: 'diagLog', topic, text })
  } catch {
    /* a log must not break the thing it explains */
  }
}
