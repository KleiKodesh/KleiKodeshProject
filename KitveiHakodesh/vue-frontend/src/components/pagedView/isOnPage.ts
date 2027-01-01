type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>

/** Whether what stands at `rect` shows in the page's text area `body`. Of a row that stands on another page nothing is laid out (FastDocView pagedOwnRows.ts): its empty rectangle is in the window's corner, which a page zoomed in may cover. */
export const isOnPage = (rect: Box, body: Box): boolean =>
  rect.bottom > rect.top && rect.bottom > body.top && rect.top < body.bottom && rect.right > body.left && rect.left < body.right
