import { ref } from 'vue'

/**
 * The "thank you, this is your Nth report" popup. Module-level so it outlives the report
 * dialog that triggers it (that dialog closes the moment the send returns); rendered once
 * at the app root by ErrorReportThanksDialog.
 */
export const errorReportThanksCount = ref<number | null>(null)

export function showErrorReportThanks(sentTotal: number): void {
  errorReportThanksCount.value = sentTotal
}

export function closeErrorReportThanks(): void {
  errorReportThanksCount.value = null
}
