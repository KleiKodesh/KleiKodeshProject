/**
 * Notebook backup to Google Drive (one-way: Drive only receives copies). Core NotebookBackupCommands, one Dispatcher
 * case per call.
 */
import { serviceCall } from './serviceClient'

export interface NotebookBackupPassSummary {
  uploaded: number
  updated: number
  movedToDeleted: number
  unchanged: number
  /** notebooks not readable this time (open in another program): tried again next pass */
  skipped: string[]
  errors: string[]
  /** the notebooks folder was missing or empty: no copy was moved to Deleted */
  deletesHeldBack: boolean
  /** the whole pass failed (offline, signed out) */
  failure: string | null
}

export interface NotebookBackupStatus {
  /** this version has the Google client set up */
  available: boolean
  signedIn: boolean
  /** a sign-in waits for the browser */
  signingIn: boolean
  /** 'denied': the user said no at Google */
  signInError: string | null
  running: boolean
  /** ms since 1970; 0 = no pass since the service started */
  lastRunAt: number
  lastRun: NotebookBackupPassSummary | null
  thisComputer: string
}

export interface NotebookBackupRestoreResult {
  restored: number
  savedBeside: number
  same: number
  errors: string[]
}

export async function notebookBackupStatus(): Promise<NotebookBackupStatus> {
  // Not needed for the first screen: startup does not wait for it (serviceIdle).
  return (await serviceCall<NotebookBackupStatus>('notebookBackupStatus', {}, undefined, { background: true }))!
}

/** Starts a Google sign-in: the address to open in the user's browser. */
export async function notebookBackupSignIn(): Promise<string> {
  return (await serviceCall<{ url: string }>('notebookBackupSignIn', {}))!.url
}

export async function notebookBackupSignOut(): Promise<NotebookBackupStatus> {
  return (await serviceCall<NotebookBackupStatus>('notebookBackupSignOut', {}))!
}

/** One backup pass of the notebooks folder (nothing when not signed in). */
export async function notebookBackupRun(folder: string): Promise<NotebookBackupStatus> {
  return (await serviceCall<NotebookBackupStatus>('notebookBackupRun', { folder }))!
}

/** The computers with a backup in this Drive. */
export async function notebookBackupComputers(): Promise<string[]> {
  return (await serviceCall<{ names: string[] }>('notebookBackupComputers', {}))!.names
}

/** Copies one computer's backup into the folder; never over a notebook. */
export async function notebookBackupRestore(folder: string, computer: string): Promise<NotebookBackupRestoreResult> {
  return (await serviceCall<NotebookBackupRestoreResult>('notebookBackupRestore', { folder, computer }))!
}
