import { computed, readonly, ref } from 'vue'
import { serviceCall, serviceStream } from '@/webview-host/serviceClient'
import { dbReady, onDbPathChanged, probeDbReady } from '@/webview-host/seforimDb'
import { t } from '@/i18n'

/** Core's SeforimLibraryDownloadPhase, by value. */
export enum SeforimLibraryDownloadPhase {
  Idle = 0,
  FindingRelease = 1,
  Downloading = 2,
  Verifying = 3,
  Extracting = 4,
  Patching = 5,
  Completed = 6,
  Failed = 7,
  DownloadingTalmudPdfs = 8,
  ExtractingTalmudPdfs = 9,
}

/** Core's SeforimLibraryDownloadFailure, by value. */
enum SeforimLibraryDownloadFailure {
  None = 0,
  Network = 1,
  NoCompatibleRelease = 2,
  NotEnoughDiskSpace = 3,
  ChecksumMismatch = 4,
  CorruptArchive = 5,
  DiskError = 6,
  Cancelled = 7,
  Unexpected = 8,
  ImportIncomplete = 9,
  ImportNotALibrary = 10,
  TalmudPdfs = 11,
}

/** One frame of `seforimLibraryDownloadStream` (Core SeforimLibraryDownloadProgress, camelCased). */
interface SeforimLibraryDownloadFrame {
  phase: SeforimLibraryDownloadPhase
  received: number
  total: number
  releaseTag: string
  failure: SeforimLibraryDownloadFailure
  detail?: string | null
  pending: boolean
  running: boolean
  /** The library in use that a download the user asked for takes the place of; empty = none. */
  replacedPath: string
}

const frame = ref<SeforimLibraryDownloadFrame | null>(null)
let isWatching = false

/**
 * The service's library download, PUSHED over one open stream for the session. When the
 * database lands the service restarts to open it, and the page reloads once it is back — the
 * same path as picking a database by hand. ONE app-wide subscription; idempotent.
 */
function watchSeforimLibraryDownload(): void {
  if (isWatching) return
  isWatching = true
  const consume = async () => {
    for (let isReconnect = false; ; isReconnect = true) {
      let isFirst = true
      try {
        for await (const f of serviceStream<SeforimLibraryDownloadFrame>('seforimLibraryDownloadStream', {})) {
          frame.value = f
          // The service restarted: it may have gone over to the downloaded library without this page hearing of it.
          if (isReconnect && isFirst) void probeDbReady()
          isFirst = false
          if (f.phase === SeforimLibraryDownloadPhase.Completed) {
            // In place of another library: what was kept of its books goes, and the reload waits for the service to change over.
            if (f.replacedPath) await (await import('@/webview-host/bridge')).expectServiceRestart()
            await onDbPathChanged(f.replacedPath, 'downloaded', true)
            return
          }
        }
      } catch {
        /* service restarting - fall through to the reconnect delay */
      }
      await new Promise((r) => setTimeout(r, 5000))
    }
  }
  void consume()
}

const failureText: Record<SeforimLibraryDownloadFailure, string> = {
  [SeforimLibraryDownloadFailure.None]: '',
  [SeforimLibraryDownloadFailure.Network]: 'composables.libraryDownload.failedNetwork',
  [SeforimLibraryDownloadFailure.NoCompatibleRelease]: 'composables.libraryDownload.failedNoRelease',
  [SeforimLibraryDownloadFailure.NotEnoughDiskSpace]: 'composables.libraryDownload.failedDiskSpace',
  [SeforimLibraryDownloadFailure.ChecksumMismatch]: 'composables.libraryDownload.failedChecksum',
  [SeforimLibraryDownloadFailure.CorruptArchive]: 'composables.libraryDownload.failedCorrupt',
  [SeforimLibraryDownloadFailure.DiskError]: 'composables.libraryDownload.failedDisk',
  [SeforimLibraryDownloadFailure.Cancelled]: 'composables.libraryDownload.cancelled',
  [SeforimLibraryDownloadFailure.Unexpected]: 'composables.libraryDownload.failedUnexpected',
  [SeforimLibraryDownloadFailure.ImportIncomplete]: 'composables.libraryDownload.failedImportIncomplete',
  [SeforimLibraryDownloadFailure.ImportNotALibrary]: 'composables.libraryDownload.failedImportNotALibrary',
  [SeforimLibraryDownloadFailure.TalmudPdfs]: 'composables.libraryDownload.failedTalmudPdfs',
}

const phaseText: Partial<Record<SeforimLibraryDownloadPhase, string>> = {
  [SeforimLibraryDownloadPhase.FindingRelease]: 'composables.libraryDownload.findingRelease',
  [SeforimLibraryDownloadPhase.Downloading]: 'composables.libraryDownload.downloading',
  [SeforimLibraryDownloadPhase.Verifying]: 'composables.libraryDownload.verifying',
  [SeforimLibraryDownloadPhase.Extracting]: 'composables.libraryDownload.extracting',
  [SeforimLibraryDownloadPhase.Patching]: 'composables.libraryDownload.patching',
  [SeforimLibraryDownloadPhase.Completed]: 'composables.libraryDownload.completed',
  [SeforimLibraryDownloadPhase.DownloadingTalmudPdfs]: 'composables.libraryDownload.downloadingTalmudPdfs',
  [SeforimLibraryDownloadPhase.ExtractingTalmudPdfs]: 'composables.libraryDownload.extractingTalmudPdfs',
}

const gigabytes = (bytes: number) => (bytes / 1024 ** 3).toFixed(2)

/**
 * The library download: start / cancel, and one line of status for wherever the download
 * button lives (home card, setup wizard). Empty status = nothing to report yet.
 */
export function useSeforimLibraryDownload() {
  watchSeforimLibraryDownload()

  const isRunning = computed(() => frame.value?.running ?? false)

  /** How much of the current phase is done. */
  const percent = computed(() => {
    const f = frame.value
    return f && f.total > 0 ? Math.floor((f.received * 100) / f.total) : 0
  })

  const hasFailed = computed(() => frame.value?.phase === SeforimLibraryDownloadPhase.Failed)

  const statusText = computed(() => {
    const f = frame.value
    if (!f) return ''
    if (f.phase === SeforimLibraryDownloadPhase.Failed) return t(failureText[f.failure] || 'composables.libraryDownload.failedDisk')
    const key = phaseText[f.phase]
    if (!key) return ''
    return t(key, { percent: percent.value, received: gigabytes(f.received), total: gigabytes(f.total) })
  })

  /**
   * There is no library yet, and a download of one has something to say: it runs, or it stopped. Also from the end of
   * it until the page reloads. False while there is a library: its own daily update goes on silently.
   */
  const isLibraryOnTheWay = computed(
    () => frame.value?.phase === SeforimLibraryDownloadPhase.Completed || (!dbReady.value && statusText.value !== ''),
  )

  /** The same while another library is in use and the one the user asked for comes in its place: the books stay on screen. */
  const isReplacementOnTheWay = computed(() => !isLibraryOnTheWay.value && !!frame.value?.replacedPath && statusText.value !== '')

  /** The user read why it stopped. */
  function dismissFailure(): void {
    if (frame.value) frame.value = { ...frame.value, replacedPath: '' }
  }

  async function start(): Promise<void> {
    frame.value = await serviceCall<SeforimLibraryDownloadFrame>('startSeforimLibraryDownload', {})
  }

  /** Installs a library downloaded by hand: any file of it (the .zst, a part, the manifest). */
  async function importArchive(path: string): Promise<void> {
    frame.value = await serviceCall<SeforimLibraryDownloadFrame>('importSeforimLibraryArchive', { path })
  }

  async function cancel(): Promise<void> {
    await serviceCall('cancelSeforimLibraryDownload', {})
  }

  return { frame: readonly(frame), isRunning, percent, hasFailed, statusText, isLibraryOnTheWay, isReplacementOnTheWay, dismissFailure, start, importArchive, cancel }
}
