// One canvas per window's document for measuring text width: cards measure their titles
// with it, and a windowed grid mounts and remounts many cards.
const contexts = new WeakMap<Document, CanvasRenderingContext2D | null>()

export function measureContext(doc: Document): CanvasRenderingContext2D | null {
  if (!contexts.has(doc)) contexts.set(doc, doc.createElement('canvas').getContext('2d'))
  return contexts.get(doc) ?? null
}
