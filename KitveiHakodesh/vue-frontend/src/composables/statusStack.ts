/**
 * The place at a window's bottom corner for the boxes of work that goes on in the background (adding a text layer to a PDF,
 * compressing PDFs), one above the other: teleport into it. Its look and `.status-box` are in main.css.
 */
export function statusStackOf(document: Document): HTMLElement {
  const there = document.querySelector<HTMLElement>('body > .status-stack')
  if (there) return there
  const stack = document.createElement('div')
  stack.className = 'status-stack'
  return document.body.appendChild(stack)
}
