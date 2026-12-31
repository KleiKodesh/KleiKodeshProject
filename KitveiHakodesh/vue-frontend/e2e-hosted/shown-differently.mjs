/** `window.__rigShownDifferently(mine, theirs, widths)`: where two drawings of a paragraph show otherwise (null: nowhere), for the scenarios that hold the page's drawing against the service's. */
export async function addShownDifferently(page, widths) {
  // two drawings called the same are laid out in a row's own look: as high, each letter at its place, at every width, a line's end among spaces too
  await page.evaluate((widths) => {
    window.__rigShownDifferently = (mine, theirs, at = widths) => {
      const row = [...document.querySelectorAll('[data-fast-doc-view-text-root]')].find((one) => one.offsetParent), holder = row.cloneNode(false)
      holder.style.cssText += ';position:absolute;visibility:hidden;inset:0 auto auto 0'
      holder.removeAttribute('data-fast-doc-view-text-root')
      row.parentElement.append(holder)
      // (neighbours of one look as one element, as the page writes them: where a file cuts its runs, Chromium rounds each one's width, by a 64th of a pixel)
      const join = (element) => {
        for (let one = element.firstChild; one; one = one.nextSibling) {
          while (['SPAN', 'A'].includes(one.nodeName) && one.nextSibling?.nodeName === one.nodeName && one.cloneNode(false).outerHTML === one.nextSibling.cloneNode(false).outerHTML) { one.append(...one.nextSibling.childNodes); one.nextSibling.remove() }
          if (one.nodeType === Node.ELEMENT_NODE) join(one)
        }
        element.normalize()
      }
      const look = (html, isJoined) => {
        holder.innerHTML = html
        if (isJoined) join(holder)
        const texts = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT), range = document.createRange(), places = []
        for (let node = texts.nextNode(); node; node = texts.nextNode()) for (let i = 0; i < node.length; i++) if (node.data[i].trim()) {
          range.setStart(node, i); range.setEnd(node, i + 1)
          const { left, top } = range.getBoundingClientRect(), from = holder.getBoundingClientRect()
          places.push([Math.round(left - from.left), Math.round(top - from.top)])
        }
        return { height: holder.firstElementChild.getBoundingClientRect().height, places }
      }
      try {
        for (const width of at) {
          holder.style.width = `${width}px`
          const a = look(mine, true), b = look(theirs, true)
          const letter = a.places.findIndex(([x, y], i) => Math.abs(x - (b.places[i]?.[0] ?? 1e9)) > 1 || Math.abs(y - (b.places[i]?.[1] ?? 1e9)) > 1)
          if (Math.abs(a.height - b.height) > 0.5 || letter >= 0 || a.places.length !== b.places.length) return { width, mine: a.height, theirs: b.height, letter, at: [a.places[letter], b.places[letter]] }
          const cut = look(theirs, false)
          // (drawn by the page with the same cuts it is as high as that: nothing changes when the answer comes)
          if (Math.abs(cut.height - b.height) > 0.5 && Math.abs(look(mine, false).height - cut.height) > 0.5) {
            // only that rounding: the cut runs' height is between those of the joined ones half a pixel narrower and wider
            const near = [-0.5, 0.5].map((more) => { holder.style.width = `${width + more}px`; return look(theirs, true).height })
            if (cut.height < Math.min(...near) - 0.5 || cut.height > Math.max(...near) + 0.5) return { width, cut: cut.height, joined: b.height, near }
            ;(window.__rigCut ??= {})[width] = (window.__rigCut[width] ?? 0) + 1
          }
        }
        return null
      } finally { holder.remove() }
    }
  }, widths)
}
