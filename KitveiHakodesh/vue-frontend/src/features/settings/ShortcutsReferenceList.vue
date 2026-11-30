<template>
  <div class="shortcuts-list">
    <!-- Tab management. The whole group exists only where a native tab strip does:
         everywhere else the app is single-tab, so every key in it would be a no-op. -->
    <template v-if="hasNativeChromeTabs">
      <div class="shortcuts-group-label">{{ $t('settings.shortcutsList.tabManagement') }}</div>
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>T</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.newTab') }}</span></div>
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>T</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.openTabList') }}</span></div>
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Tab</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.holdCtrlAndCycleThroughTabs') }}</span></div>
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>Tab</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.cycleInReverse') }}</span></div>
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>W</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.closeTab') }}</span></div>
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>X</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.closeAllTabs') }}</span></div>
    </template>
    <!-- Navigation -->
    <div class="shortcuts-group-label">{{ $t('settings.shortcutsList.navigation') }}</div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>E</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.focusTheSearchBar') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.rightArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.goBackInHistory') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.leftArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.goForwardInHistory') }}</span></div>
    <!-- Single-tab hosts: Ctrl+Tab walks the open document's own history instead of
         switching tabs, so it belongs with navigation rather than tab management. -->
    <template v-if="!hasNativeChromeTabs">
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Tab</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.goBackInHistory') }}</span></div>
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>Tab</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.goForwardInHistory') }}</span></div>
    </template>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>G</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.goToHomePage') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>M</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.openMainMenu') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>M</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideSidebar') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F8</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.openWorkspaces') }}</span></div>
    <!-- Inside the picker: the rows and the new-name box are one up/down walk, so these
         are listed with it rather than as a group of their own. -->
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F2</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.renameWorkspaceInList') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Delete</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.deleteWorkspaceInList') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>L</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.toggleTheme') }}</span></div>
    <!-- Quick navigation -->
    <div class="shortcuts-group-label">{{ $t('settings.shortcutsList.quickNavigation') }}</div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>1</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.bookCatalog') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>2</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.search') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>3</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.hebrewbooks') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>4</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.openFile') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>5</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.fileSearch') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>6</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.userSpace') }}</span></div>
    <div v-if="isDev" class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>7</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.userSpaceSearch') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>9</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.websites') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>U</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.userSpace') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>1</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.dictionary') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>2</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.calendar') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>3</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.measuresAndQuantities') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>4</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.worldClockWidget') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>5</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.zmanimWidget') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>6</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.learningWidget') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>7</kbd></div><span class="shortcut-description">{{ $t('settings.keepScreenOn.label') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>8</kbd></div><span class="shortcut-description">{{ $t('layout.widgets.biographies.label') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F1</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.settings') }}</span></div>
    <!-- Book view -->
    <div class="shortcuts-group-label">{{ $t('settings.shortcutsList.bookView') }}</div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>J</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideCommentariesBelow') }}</span></div>
    <!-- The side commentary columns need a wide enough pane (BookViewPage's 650px
         isWideScreen gate) — below it both keys return silently, so don't list them.
         Measured on the window here; the real gate is the book pane's own width. -->
    <template v-if="hasRoomForSideCommentary">
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>J</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideCommentariesOnTheRight') }}</span></div>
      <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>J</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideCommentariesOnTheLeft') }}</span></div>
    </template>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>K</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideTableOfContents') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>K</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showSearchResultsPanel') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>F</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.search') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.leftArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.nextSection') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.rightArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.previousSection') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.downArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.nextLine') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.upArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.previousLine') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Enter</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.selectLineAtCaret') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>U</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideCommentaryMarkers') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>D</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.removeRestoreVowelsAndCantillation') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>D</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.createBookmark') }}</span></div>
    <!-- Documents (the FastDocView page: Word, RTF, text and web-archive files) - the keys it answers -->
    <div class="shortcuts-group-label">{{ $t('settings.shortcutsList.documents') }}</div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>J</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideNotesPane') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Esc</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.closeNotesPane') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>K</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideTableOfContents') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>K</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showSearchResultsPanel') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>F</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.searchInDocument') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.leftArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.nextHeading') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.rightArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.previousHeading') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>V</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.copyIntoWord') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>C</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.copyToLibrarySearch') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>D</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.removeRestoreVowelsAndCantillation') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>B</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideToolbar') }}</span></div>
    <!-- PDF files (the new PDF view: usePdfReaderShortcuts, usePdfZoomInput) - PDF.js's own keys plus the app's copy keys -->
    <div class="shortcuts-group-label">{{ $t('pdfReader.shortcuts.group') }}</div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>F</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.searchInDocument') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F3</kbd><span class="kbd-plus">/</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>F3</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.findNextPrev') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.rightArrow') }}</kbd><span class="kbd-plus">/</span><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.leftArrow') }}</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.history') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>K</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideTableOfContents') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.leftArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.nextHeading') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.rightArrow') }}</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.previousHeading') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>B</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideToolbar') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>N</kbd><span class="kbd-plus">/</span><kbd>J</kbd><span class="kbd-plus">/</span><kbd>{{ $t('settings.shortcutsList.rightArrow') }}</kbd></div><span class="shortcut-description">{{ $t('pdfReader.nextPage') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>P</kbd><span class="kbd-plus">/</span><kbd>K</kbd><span class="kbd-plus">/</span><kbd>{{ $t('settings.shortcutsList.leftArrow') }}</kbd></div><span class="shortcut-description">{{ $t('pdfReader.prevPage') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Home</kbd><span class="kbd-plus">/</span><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.upArrow') }}</kbd></div><span class="shortcut-description">{{ $t('pdfReader.firstPage') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>End</kbd><span class="kbd-plus">/</span><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>{{ $t('settings.shortcutsList.downArrow') }}</kbd></div><span class="shortcut-description">{{ $t('pdfReader.lastPage') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>G</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.goToPageNumber') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>R</kbd></div><span class="shortcut-description">{{ $t('pdfReader.rotateRight') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>R</kbd></div><span class="shortcut-description">{{ $t('pdfReader.rotateLeft') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>H</kbd></div><span class="shortcut-description">{{ $t('pdfReader.handTool') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>S</kbd></div><span class="shortcut-description">{{ $t('pdfReader.selectTool') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>P</kbd></div><span class="shortcut-description">{{ $t('pdfReader.presentation') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>P</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.print') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>S</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.save') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>S</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.saveAs') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>=</kbd><span class="kbd-plus">/</span><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>-</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.zoom') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>0</kbd></div><span class="shortcut-description">{{ $t('pdfReader.fitWidth') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.cycleFit') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>V</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.cycleScroll') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>D</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.cycleSpread') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>E</kbd></div><span class="shortcut-description">{{ $t('pdfReader.toggleEdit') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>H</kbd><span class="kbd-plus">/</span><kbd>T</kbd><span class="kbd-plus">/</span><kbd>D</kbd><span class="kbd-plus">/</span><kbd>I</kbd><span class="kbd-plus">/</span><kbd>G</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.editTools') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Z</kbd><span class="kbd-plus">/</span><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Y</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.undoRedo') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>N</kbd></div><span class="shortcut-description">{{ $t('pdfReader.notes.tool') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Enter</kbd><span class="kbd-plus">/</span><kbd>Esc</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.noteBox') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>O</kbd></div><span class="shortcut-description">{{ $t('pdfReader.ocr') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>S</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.ocrScript') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>F</kbd></div><span class="shortcut-description">{{ $t('pdfViewer.ocr.forceTitle') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Esc</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.closeBar') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>A</kbd><span class="kbd-plus">/</span><kbd>C</kbd><span class="kbd-plus">/</span><kbd>E</kbd><span class="kbd-plus">/</span><kbd>M</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.findOptions') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Alt</kbd><span class="kbd-plus">+</span><kbd>1</kbd><span class="kbd-plus">/</span><kbd>2</kbd><span class="kbd-plus">/</span><kbd>3</kbd><span class="kbd-plus">/</span><kbd>4</kbd><span class="kbd-plus">/</span><kbd>5</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.sideModes') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>D</kbd></div><span class="shortcut-description">{{ $t('pdfReader.panel.addBookmark') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>G</kbd></div><span class="shortcut-description">{{ $t('pdfOrganizer.toggle') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>C</kbd><span class="kbd-plus">/</span><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>X</kbd><span class="kbd-plus">/</span><kbd>Delete</kbd></div><span class="shortcut-description">{{ $t('pdfReader.shortcuts.pageManage') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>D</kbd></div><span class="shortcut-description">{{ $t('pdfReader.properties') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>V</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.copyIntoWord') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>C</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.copyToLibrarySearch') }}</span></div>
    <!-- Full-text search results -->
    <div class="shortcuts-group-label">{{ $t('settings.shortcutsList.searchResults') }}</div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>↑</kbd><span class="kbd-plus">/</span><kbd>↓</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.moveBetweenResults') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Enter</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.openResult') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Enter</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.openResultInNewTab') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Space</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.toggleResultPreview') }}</span></div>
    <!-- Display -->
    <div class="shortcuts-group-label">{{ $t('settings.shortcutsList.view') }}</div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>B</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideToolbar') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>+</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.zoomIn') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>-</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.zoomOut') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>0</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.resetZoom') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>H</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideAppBar') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>Ctrl</kbd><span class="kbd-plus">+</span><kbd>Shift</kbd><span class="kbd-plus">+</span><kbd>H</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.showHideScrollbars') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F9</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.readingModeHideShowAllBarsAndScrollbars') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F4</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.keepScreenOn') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F11</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.fullScreen') }}</span></div>
    <div class="shortcut-row"><div class="shortcut-keys"><kbd>F7</kbd></div><span class="shortcut-description">{{ $t('settings.shortcutsList.caretBrowsingForNavigationAndSelection') }}</span></div>
  </div>
</template>

<script setup lang="ts">
// User-space search is in development: its shortcut shows in dev builds only.
const isDev = import.meta.env.DEV
import { computed } from 'vue'
import { useWindowSize } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { isVstoEnvironment, hasNativeChromeTabs } from '@/webview-host/bridge'

// Mirrors BookViewPage's isWideScreen threshold, the gate the side commentary
// shortcuts actually hit. That one measures the book pane; this measures the
// window, which is close enough to it.
const SIDE_COMMENTARY_MIN_WIDTH = 650
const { width: windowWidth } = useWindowSize({ window: useHostWindow() })
const hasRoomForSideCommentary = computed(() => windowWidth.value >= SIDE_COMMENTARY_MIN_WIDTH)
</script>

<style scoped>
.shortcuts-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.shortcuts-group-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 10px 0 4px;
  border-bottom: 1px solid color-mix(in srgb, var(--border-color) 60%, transparent);
  margin-bottom: 4px;
}

.shortcuts-group-label:first-child {
  padding-top: 0;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 30px;
  padding: 0 4px;
  border-radius: 4px;
}

.shortcut-keys {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.shortcut-description {
  font-size: 13px;
  color: var(--text-primary);
  text-align: start;
  flex: 1;
}

kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 26px;
  height: 22px;
  padding: 0 6px;
  font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary);
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  box-shadow: 0 1px 0 var(--border-color);
  white-space: nowrap;
  direction: ltr;
}

.kbd-plus {
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1;
}
</style>
