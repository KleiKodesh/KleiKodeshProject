import type { FastDocViewEditStep } from '@/webview-host/notebooksApi'

/** An undo step as Word's Undo list names it: what it did, typing with its text. */
export function stepLabel(t: (key: string, values?: Record<string, unknown>) => string, step: FastDocViewEditStep): string {
  const text = step.text.trim()
  return step.kind === 'Typing' && text
    ? t('fastDocView.ribbon.history.typed', { text })
    : t(`fastDocView.ribbon.history.steps.${step.kind}`)
}
