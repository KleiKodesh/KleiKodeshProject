/**
 * `work` done in a window the app opened by itself, as a page: over a connection of its own, made once the window is there. The app's host puts the page's popup into a WebView2
 * of its own (AppViewerPopup.cs OnNewWindowRequested), and the first connection saw the popup's page close and never the one that stayed (Windows, runs 52053835606, 52058385858
 * and 52279413622); one made now is told of every window there is, as speed-audit.mjs `attach` finds them. Only for the while of `work`: each connection answers a window's
 * "leave the page?" by itself, and two answers end the run.
 * `connectAgain`: rig-tools.mjs `connector`. `isIt`: asked in each page that has an opener, whether it is the one.
 */
export async function inWindowOfApp({ connectAgain, waitFor }, name, isIt, work) {
  const browser = await connectAgain()
  try {
    await work(await waitFor(`${name} as a page`, async () => {
      for (const one of browser.contexts().flatMap((context) => context.pages()))
        if (await one.evaluate(`!!window.opener && !!(${isIt})()`).catch(() => false)) return one
    }, 30_000).catch(async (error) => { throw new Error(`${error.message}; the browser has: ${JSON.stringify(await connectAgain.targets())}`) }))
  } finally { await browser.close().catch(() => {}) }
}
