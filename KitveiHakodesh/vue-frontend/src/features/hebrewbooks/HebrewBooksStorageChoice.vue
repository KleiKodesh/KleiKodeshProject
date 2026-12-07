<script setup lang="ts">
// First visit to the HebrewBooks page: asks once where downloaded books are kept.
// Two plain cards; either answer can be changed later in Settings > HebrewBooks.
import { ref } from 'vue'
import { storeToRefs } from 'pinia'
import { IconHistory20Regular, IconFolderAdd20Regular } from '@iconify-prerendered/vue-fluent'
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
    <p class="subtitle">{{ $t('hebrewBooks.storage.subtitle') }}</p>

    <div class="options">
      <button type="button" class="option" @click="keepRecent">
        <IconHistory20Regular class="option-icon" />
        <span class="option-title">{{ $t('hebrewBooks.storage.recentTitle') }}</span>
        <span class="option-desc">{{ $t('hebrewBooks.storage.recentDesc') }}</span>
        <span class="option-tag">{{ $t('hebrewBooks.storage.recommended') }}</span>
      </button>

      <button type="button" class="option" :disabled="picking" @click="chooseFolder">
        <IconFolderAdd20Regular class="option-icon" />
        <span class="option-title">{{ $t('hebrewBooks.storage.folderTitle') }}</span>
        <span class="option-desc">{{ $t('hebrewBooks.storage.folderDesc') }}</span>
      </button>
    </div>

    <p class="footnote">{{ $t('hebrewBooks.storage.changeLater') }}</p>
  </section>
</template>

<style scoped>
.hb-storage {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 100%;
  padding: 32px var(--page-gutter, 24px);
  text-align: center;
  overflow: auto;
}
.title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text-primary);
}
.subtitle {
  margin: 0 0 12px;
  font-size: 14px;
  color: var(--text-secondary);
}
.options {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
}
.option {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 220px;
  padding: 20px 16px 16px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.option:hover:not(:disabled),
.option:focus-visible {
  border-color: var(--accent-color);
  background: var(--hover-bg);
  outline: none;
}
.option:disabled {
  opacity: 0.6;
  cursor: default;
}
.option-icon {
  font-size: 28px;
  color: var(--accent-color);
}
.option-title {
  font-size: 15px;
  font-weight: 600;
}
.option-desc {
  font-size: 13px;
  color: var(--text-secondary);
  line-height: 1.4;
}
.option-tag {
  position: absolute;
  top: 6px;
  inset-inline-end: 8px;
  font-size: 11px;
  color: var(--accent-color);
}
.footnote {
  margin: 12px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
