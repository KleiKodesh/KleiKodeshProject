/**
 * Where PDF.js's decoder, font and colour-profile files live (vite.config.ts pdfjsResourcesPlugin),
 * as an ABSOLUTE address.
 *
 * It must not be relative: a production build's base is './', and the PDF.js worker is loaded from
 * a data:/blob: address, where a relative path cannot be parsed ("Failed to parse URL from
 * ./pdfjs-dist-res/wasm/jbig2.wasm"). The scanned-page decoders (JBIG2, fax) then never load and
 * every scanned page stays blank. The module runs once, in the app's main page, so that page's
 * document is the right base for every window.
 */
export const PDF_RESOURCES_URL = new URL(`${import.meta.env.BASE_URL}pdfjs-dist-res/`, document.baseURI).href
