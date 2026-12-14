import { ref, onMounted } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

// Many users sit behind content filters that block GitHub. Probe github.com itself once when the
// caller mounts, without the GitHub API (its anonymous limit is shared by everyone behind a
// filter's address and is often used up). github.com sends no CORS headers, so fetch() can either
// not read its answer (CORS mode fails) or cannot tell a real page from a filter's block page
// (no-cors gives an opaque response either way). An <img> needs no CORS and fires onload only for
// a real decoded image: GitHub's favicon loads; a block page (HTML), network error or timeout = unreachable.

const GITHUB_PROBE_URL = 'https://github.com/favicon.ico'
const GITHUB_PROBE_TIMEOUT_MS = 5000

export function useIsGithubReachable() {
  const hostWindow = useHostWindow()
  /** null while the probe is still running. */
  const isGithubReachable = ref<boolean | null>(null)

  onMounted(() => {
    const image = hostWindow.document.createElement('img')
    const settle = (reachable: boolean) => {
      if (isGithubReachable.value !== null) return
      isGithubReachable.value = reachable
      hostWindow.clearTimeout(timer)
      image.onload = image.onerror = null
      image.src = ''
    }
    const timer = hostWindow.setTimeout(() => settle(false), GITHUB_PROBE_TIMEOUT_MS)
    image.onload = () => settle(image.naturalWidth > 0)
    image.onerror = () => settle(false)
    image.src = `${GITHUB_PROBE_URL}?probe=${Date.now()}`
  })

  return { isGithubReachable }
}
