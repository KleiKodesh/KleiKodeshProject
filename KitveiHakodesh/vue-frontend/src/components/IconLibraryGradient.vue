<!--
  The book glyph (filled, mirrored for right-to-left: spine on the right) in the icon's own
  colour. Used for every book in the app (tabs, home, lists, dropdowns). The file keeps its
  old name; there is no gradient any more.

  Everything is attributes and there is exactly one <svg>, which the native tab strip's
  rasterizer (rasterizeTabIcons) reads back.
-->
<template>
  <svg aria-hidden="true" role="img" width="1em" height="1em" viewBox="0 0 36 36">
    <g transform="translate(36 0) scale(-1 1)" fill="currentColor">
      <path d="M10 5.2h18v1.55H10z" />
      <path d="M29 8H9.86A1.89 1.89 0 0 1 8 6a2 2 0 0 1 1.86-2H29a1 1 0 1 0 0-2H9.86A4 4 0 0 0 6 6a4 4 0 0 0 0 .49a1 1 0 0 0 0 .24V30a4 4 0 0 0 3.86 4H29a1 1 0 0 0 1-1V9.07A1.07 1.07 0 0 0 29 8" />
    </g>
  </svg>
</template>
