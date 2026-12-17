<script setup lang="ts">
// First time a page builds a folder index: asks once where the index is kept (beside the app, or a folder the user picks).
// Two plain rows, like the HebrewBooks storage choice; the answer can be changed later in the page's index tab.
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconAppFolder20Regular, IconFolderAdd20Regular, IconChevronLeft20Regular } from '@iconify-prerendered/vue-fluent'
import MessageBanner from '@/components/MessageBanner.vue'
import { folderIndexSetLocation, pickFolder, type FolderIndexLocationKind } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'

const props = defineProps<{ location: FolderIndexLocationKind; intro?: string }>()
/** The place was saved: the page goes on (builds, or shows its index tab). */
const emit = defineEmits<{ chosen: [] }>()

const { t } = useI18n()
const busy = ref(false)
const error = ref('')

async function choose(pick: boolean) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    let folder = ''
    if (pick) {
      folder = (await pickFolder(t('userSpace.folderIndex.location.pickTitle'))) ?? ''
      // cancelled dialog: the question stays open
      if (!folder) return
    }
    await folderIndexSetLocation(props.location, folder)
    emit('chosen')
  } catch (e) {
    logError(`folder index location: choose for ${props.location}`, e)
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="fil-choice" aria-labelledby="fil-choice-title">
    <p id="fil-choice-title" class="title">
      <template v-if="intro">{{ intro }} </template>{{ $t('userSpace.folderIndex.location.title') }}
      ({{ $t('userSpace.folderIndex.location.changeLater') }})
    </p>
    <button type="button" class="option" :disabled="busy" @click="choose(false)">
      <IconAppFolder20Regular class="option-icon" />
      <span class="option-text">
        <span class="option-title">{{ $t('userSpace.folderIndex.location.besideApp') }}</span>
        <span class="option-desc">{{ $t('userSpace.folderIndex.location.besideAppDesc') }}</span>
      </span>
      <IconChevronLeft20Regular class="option-chevron" />
    </button>
    <button type="button" class="option" :disabled="busy" @click="choose(true)">
      <IconFolderAdd20Regular class="option-icon" />
      <span class="option-text">
        <span class="option-title">{{ $t('userSpace.folderIndex.location.choose') }}</span>
        <span class="option-desc">{{ $t('userSpace.folderIndex.location.chooseDesc') }}</span>
      </span>
      <IconChevronLeft20Regular class="option-chevron" />
    </button>
    <MessageBanner v-if="error" :message="$t('userSpace.folderIndex.location.changeFailed')" :details="error" severity="error" @dismiss="error = ''" />
    <slot />
  </section>
</template>

<style scoped>
.fil-choice {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(420px, 100%);
  margin: 48px auto 0;
  padding: 0 var(--page-gutter, 16px);
}
.title {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.5;
  text-align: justify;
  color: var(--text-primary);
}
.option {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
  color: var(--text-primary);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.option:hover:not(:disabled),
.option:focus-visible {
  border-color: var(--accent-color);
  background: var(--hover-bg);
  outline: none;
}
.option:active:not(:disabled) {
  transform: translateY(1px);
}
.option:disabled {
  opacity: 0.6;
  cursor: default;
}
.option-icon {
  flex: none;
  font-size: 20px;
  color: var(--accent-color);
}
.option-text {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.option-chevron {
  flex: none;
  color: var(--text-secondary);
}
:dir(ltr) .option-chevron {
  transform: scaleX(-1);
}
.option-title {
  font-size: 14px;
}
.option-desc {
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
