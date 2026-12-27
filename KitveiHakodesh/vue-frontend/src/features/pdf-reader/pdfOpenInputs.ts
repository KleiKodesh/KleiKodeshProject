import { inject, onScopeDispose, provide, shallowReactive, type InjectionKey } from 'vue'

/** A box in the reader where something of the document is typed: a comment's, a picture's description, a contents entry's name. */
export interface PdfOpenInput {
  /** It is open: a save that ends now leaves the document as it is, or the box would go with it. */
  isOpen: () => boolean
  /** Something in it is not in the document yet: unsaved. */
  isTyped: () => boolean
  /** What is typed goes in, and the box closes: a save takes it. None: a box whose answer is still open (a signature being made). */
  finish?: () => void
}

const KEY: InjectionKey<Set<PdfOpenInput>> = Symbol('the open inputs of a PDF')

export function providePdfOpenInputs() {
  const inputs = shallowReactive(new Set<PdfOpenInput>())
  provide(KEY, inputs)
  return {
    isAnyOpen: () => [...inputs].some((one) => one.isOpen()),
    isAnyTyped: () => [...inputs].some((one) => one.isTyped()),
    finish: () => { for (const one of inputs) if (one.isTyped()) one.finish?.() },
  }
}
export type PdfOpenInputs = ReturnType<typeof providePdfOpenInputs>

export function usePdfOpenInput(input: PdfOpenInput) {
  const inputs = inject(KEY, null)
  inputs?.add(input)
  onScopeDispose(() => { inputs?.delete(input) })
}
