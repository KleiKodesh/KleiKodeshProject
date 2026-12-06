<script setup lang="ts">
/** Settings -> About: the About page itself (version, contact, credits and licenses), drawn right
 *  in the card now that each settings category has the page to itself. The same page still opens
 *  as the 'about' widget from the widgets list. */
import AboutPage from '@/features/about/AboutPage.vue'
</script>

<template>
  <div data-section="section-about" :data-section-label="$t('settings.about.section')">
    <div id="section-about" class="section-label">{{ $t('settings.about.section') }}</div>
    <!-- Credits and licenses are long prose: kept out of the settings search. -->
    <AboutPage embedded data-search-ignore />
  </div>
</template>
