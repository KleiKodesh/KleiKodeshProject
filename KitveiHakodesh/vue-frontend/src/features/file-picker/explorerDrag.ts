/** What is being dragged, from any explorer page: a drop may be on another one. */
let dragged: string[] = []

export function startExplorerDrag(paths: string[], event: DragEvent): void {
  dragged = paths
  event.dataTransfer?.setData('application/x-explorer', '1')
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copyMove'
  // Let go over nothing: a later drop is not of these.
  event.target?.addEventListener('dragend', () => { if (dragged === paths) dragged = [] }, { once: true })
}

export function takeExplorerDrag(): string[] {
  const paths = dragged
  dragged = []
  return paths
}
