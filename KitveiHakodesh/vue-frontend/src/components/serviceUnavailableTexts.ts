import type { ServiceUnavailableReason } from '@/webview-host/serviceAvailability'
import { t } from '@/i18n'

/** UI texts of ServiceUnavailableBanner.vue, one entry per reason. */
export const SERVICE_UNAVAILABLE_TEXTS: Record<ServiceUnavailableReason, { title: string; body: string }> = {
  NotRunning: {
    title: t('components.service.notRunningTitle'),
    body: t('components.service.notRunningBody'),
  },
  NotInstalled: {
    title: t('components.service.notInstalledTitle'),
    body: t('components.service.notInstalledBody'),
  },
  StartFailed: {
    title: t('components.service.startFailedTitle'),
    body: t('components.service.startFailedBody'),
  },
}

/**
 * Reasons where the banner also offers "open setup" (Modify / Repair) beside "try again" - only
 * when the installed setup exists. Only the installer installs or repairs the service; the app
 * never asks for admin rights.
 */
export const SERVICE_MAY_NEED_SETUP: Record<ServiceUnavailableReason, boolean> = {
  NotRunning: false,
  NotInstalled: true,
  StartFailed: true,
}

export const SERVICE_RETRY_LABEL = t('components.service.retry')
export const SERVICE_RETRYING_LABEL = t('components.service.retrying')
export const SERVICE_OPEN_SETUP_LABEL = t('components.service.openSetup')
export const SERVICE_OPENING_SETUP_LABEL = t('components.service.openingSetup')

/** Shown when setup could not be opened (bridge openServiceSetup's error code). */
export function serviceSetupErrorText(error: string | undefined): string {
  switch (error) {
    case 'SetupMissing': return t('components.service.setupMissing')
    case 'SetupAlreadyOpen': return t('components.service.setupAlreadyOpen')
    case 'SetupDeclined': return t('components.service.setupDeclined')
    default: return t('components.service.setupFailed')
  }
}

/** Banner texts for a seforim DB left mid-update by Otzaria (hot journal beside the file). */
export const SEFORIM_DB_UPDATE_INTERRUPTED_TEXTS = {
  title: t('components.service.dbInterruptedTitle'),
  body: t('components.service.dbInterruptedBody'),
}

/** Banner texts when no seforim DB (the Otzaria library) exists at the configured path. */
export const SEFORIM_DB_MISSING_TEXTS = {
  title: t('components.service.dbMissingTitle'),
  body: t('components.service.dbMissingBody'),
}

/** Banner texts when the seforim DB file exists but cannot be opened. */
export const SEFORIM_DB_UNREADABLE_TEXTS = {
  title: t('components.service.dbUnreadableTitle'),
  body: t('components.service.dbUnreadableBody'),
}

export const SEFORIM_DB_PICK_LABEL = t('components.service.pickLibrary')
