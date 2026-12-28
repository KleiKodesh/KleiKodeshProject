/** The tab strip's hover card in the real desktop host, in a window the reader sees: its picture comes from WebView2 itself. */
export async function runTabHoverCardChecks({ page, check, waitFor }) {
  await check('hovering a tab in the back shows its card with a picture of its page', async () => {
    await waitFor('a drawn window with its strip', () => page.evaluate(() => !!window.__khTest?.allHostWindows()[1]?.document.querySelector('.app-tab-strip')), 60_000)
    const back = await page.evaluate(() => {
      const store = window.__khTest.tabStore
      return store.openTab({ route: '/settings', title: 'hover card' }).id
    })
    await new Promise((r) => setTimeout(r, 3500)) // pictured once it rests
    await page.evaluate(() => { window.__khTest.tabStore.openTab({ route: '/books', title: 'in front' }) })
    await new Promise((r) => setTimeout(r, 500))
    const hover = (type) => page.evaluate(([id, type]) => {
      const w = window.__khTest.allHostWindows().slice(1).find((one) => one.document.querySelector(`[data-tab-id="${id}"]`))
      const tab = w.document.querySelector(`[data-tab-id="${id}"]`)
      const target = type === 'pointerleave' ? tab.parentElement : tab
      target.dispatchEvent(new w.PointerEvent(type, { pointerType: 'mouse', clientX: 1, clientY: 300 }))
    }, [back, type])
    await hover('pointerenter')
    const card = await waitFor('the card with a picture', () => page.evaluate(async () => {
      for (const w of window.__khTest.allHostWindows().slice(1)) {
        const img = w.document.querySelector('.tab-hover-card img')
        if (!img) continue
        await img.decode()
        const canvas = w.document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const g = canvas.getContext('2d')
        g.drawImage(img, 0, 0)
        const { data } = g.getImageData(0, 0, canvas.width, canvas.height)
        const tones = new Set()
        for (let i = 0; i < data.length; i += 4) tones.add(data[i + 1])
        return { width: canvas.width, height: canvas.height, tones: tones.size, kb: Math.round(img.src.length / 1366), text: w.document.querySelector('.tab-hover-card').innerText.trim() }
      }
      return false
    }), 5000)
    if (card.width < 256 || card.tones < 20) throw new Error(`not a picture of the page: ${JSON.stringify(card)}`)
    await hover('pointerleave')
    await waitFor('the card gone', () => page.evaluate(() => window.__khTest.allHostWindows().every((w) => !w.document.querySelector('.tab-hover-card'))), 3000)
    return JSON.stringify(card)
  })
}
