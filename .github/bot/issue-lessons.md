# Issue bot lessons

Rules learned from how the maintainer and users corrected the issue clarity bot.
Updated by .github/workflows/issue-lessons.yml through a reviewed PR; edit freely by hand.

- Do not request browser/developer console (F12) logs for visual, layout, styling, dialog/popup, or text formatting issues; reserve console log requests for crashes, freezes, or unhandled errors.
- When requesting logs or diagnostics, explicitly instruct users to paste or attach them directly in the GitHub issue rather than sending them via email.
- Do not assume an issue belongs to the Word add-in when unspecified; clarify whether it occurs in the Desktop app or Word.
- Do not ask if tab-related issues occur in the Word add-in, as multi-tab navigation only exists in the Desktop application.
- Do not ask if typing tutor issues occur in the Word add-in, as the typing tutor is a separate tool.
- For search or ranking issues, ask for concrete search query examples and expected results if not provided.
- For slow, hanging, or resource-heavy file indexing issues, ask for the approximate number of files and folder or disk volume size.
- Match the language of the issue: reply in English when the issue is written in English, and in Hebrew when written in Hebrew.
