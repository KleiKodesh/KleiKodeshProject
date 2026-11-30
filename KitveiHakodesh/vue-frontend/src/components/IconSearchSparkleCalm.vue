<!--
  Full-text search: Fluent's multi-colour SearchSparkle24 traced 1:1 and re-blended in the
  rail's palette - the same gradient build as the original, but the ring runs Outlook blue
  (#0F6CBD -> #2899F5), the lens is a pale blue wash, and the sparkles run folder gold to
  orange (#E3AC2A -> #D97B32) instead of the original's loud blue and yellow.
  The gradients live inside the <svg>, so the native-strip rasterizer keeps them. Gradient
  ids are per instance: a shared id breaks once the first copy on the page is hidden.
-->
<script setup lang="ts">
import { useId } from 'vue'
const id = useId()
const lensId = `fts-lens-${id}`
const ringId = `fts-ring-${id}`
const sparkleId = `fts-sparkle-${id}`
</script>

<template>
  <svg aria-hidden="true" role="img" width="1em" height="1em" viewBox="0 0 24 24">
    <defs>
      <linearGradient :id="lensId" x1="13.5" y1="5.3" x2="3" y2="17" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#FDFEFF" />
        <stop offset="1" stop-color="#DCEBF8" />
      </linearGradient>
      <linearGradient :id="ringId" x1="3" y1="19" x2="19" y2="6" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#0F6CBD" />
        <stop offset="1" stop-color="#2899F5" />
      </linearGradient>
      <linearGradient :id="sparkleId" x1="11" y1="0" x2="21" y2="12" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#E3AC2A" />
        <stop offset="1" stop-color="#D97B32" />
      </linearGradient>
    </defs>
    <!-- lens -->
    <path :fill="`url(#${lensId})`" d="M17 10a7 7 0 1 1-14 0a7 7 0 0 1 14 0" />
    <!-- ring and handle -->
    <path
      :fill="`url(#${ringId})`"
      d="M14.843 16.368a8 8 0 1 1 1.428-1.4l4.427 4.316a1 1 0 1 1-1.396 1.432zM16 10a6 6 0 1 0-12 0a6 6 0 0 0 12 0"
    />
    <!-- sparkles -->
    <g :fill="`url(#${sparkleId})`">
      <path d="m20.783 10.213l-.766-.248a1.58 1.58 0 0 1-.998-.999l-.25-.764a.302.302 0 0 0-.57 0l-.248.764a1.58 1.58 0 0 1-.984.999l-.765.248a.302.302 0 0 0 0 .57l.765.249a1.58 1.58 0 0 1 1 1.002l.248.764a.302.302 0 0 0 .57 0l.249-.764a1.58 1.58 0 0 1 .999-.999l.765-.248a.302.302 0 0 0 0-.57z" />
      <path d="M13.088 6.412a2.84 2.84 0 0 0-1.347-.955l-1.378-.448a.544.544 0 0 1 0-1.025l1.378-.448A2.84 2.84 0 0 0 13.5 1.774l.011-.034l.448-1.377a.544.544 0 0 1 1.027 0l.447 1.377a2.84 2.84 0 0 0 1.799 1.796l1.377.448l.028.007a.544.544 0 0 1 0 1.025l-1.378.448a2.84 2.84 0 0 0-1.798 1.796l-.448 1.377l-.013.034a.544.544 0 0 1-1.013-.034l-.448-1.377a2.8 2.8 0 0 0-.45-.848" />
    </g>
  </svg>
</template>
