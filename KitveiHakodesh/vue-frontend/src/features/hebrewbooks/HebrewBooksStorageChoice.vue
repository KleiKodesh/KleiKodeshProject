<script setup lang="ts">
// First visit to the HebrewBooks page: asks once where downloaded books are kept.
// Two plain rows; the answer can be changed in Settings > HebrewBooks.
import { ref } from 'vue'
import { storeToRefs } from 'pinia'
import { IconHistory20Regular, IconFolderAdd20Regular, IconChevronLeft20Regular } from '@iconify-prerendered/vue-fluent'
import { useSettingsStore } from '@/stores/settingsStore'
import { pickFolder } from '@/webview-host/bridge'
import { useI18n } from 'vue-i18n'
import { logged } from '@/utils/errorLog'

const { t } = useI18n()
const { hebrewBooksLocalFolder, hebrewBooksStorageChosen } = storeToRefs(useSettingsStore())
const picking = ref(false)

function keepRecent() {
  hebrewBooksStorageChosen.value = true
}

async function chooseFolder() {
  if (picking.value) return
  picking.value = true
  try {
    const folder = await pickFolder(t('hebrewBooks.storage.pickTitle'))
    // Cancelled dialog: leave the question open so the user can pick either card.
    if (!folder) return
    hebrewBooksLocalFolder.value = folder
    hebrewBooksStorageChosen.value = true
  } catch (err) {
    logged('HebrewBooksStorageChoice: pickFolder')(err)
  } finally {
    picking.value = false
  }
}
</script>

<template>
  <section class="hb-storage" aria-labelledby="hb-storage-title">
    <h2 id="hb-storage-title" class="title">{{ $t('hebrewBooks.storage.title') }}</h2>
    <button type="button" class="option" @click="keepRecent">
      <IconHistory20Regular class="option-icon" />
      <span class="option-text">
        <span class="option-title">{{ $t('hebrewBooks.storage.recentTitle') }}</span>
        <span class="option-desc">{{ $t('hebrewBooks.storage.recentDesc') }}</span>
      </span>
      <IconChevronLeft20Regular class="option-chevron" />
    </button>
    <button type="button" class="option" :disabled="picking" @click="chooseFolder">
      <IconFolderAdd20Regular class="option-icon" />
      <span class="option-text">
        <span class="option-title">{{ $t('hebrewBooks.storage.folderTitle') }}</span>
        <span class="option-desc">{{ $t('hebrewBooks.storage.folderDesc') }}</span>
      </span>
      <IconChevronLeft20Regular class="option-chevron" />
    </button>
    <p class="footnote">{{ $t('hebrewBooks.storage.changeLater') }}</p>
  </section>
</template>

<style scoped>
.hb-storage {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(420px, 100%);
  margin: 48px auto 0;
  padding: 0 var(--page-gutter, 16px);
}
.title {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 600;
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
/* Chevron points the reading direction's "forward": left in RTL, right in LTR. */
:dir(ltr) .option-chevron {
  transform: scaleX(-1);
}
.footnote {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.option-title {
  font-size: 14px;
}
.option-desc {
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
