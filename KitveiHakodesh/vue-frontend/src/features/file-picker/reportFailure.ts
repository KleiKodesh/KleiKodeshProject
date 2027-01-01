import { t } from '@/i18n'
import { showToast } from '@/composables/useToast'

export function reportFailure(err: unknown) {
  console.error('[file explorer]', err)
  showToast(t('filePicker.failed'), { variant: 'error', duration: 6000 })
}
