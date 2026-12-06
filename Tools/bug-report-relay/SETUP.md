# Bug-report relay - setup (issue #400)

The app's / Word add-in's **"דיווח על תקלה"** form sends here. The relay opens a **public** GitHub issue
(description + versions + ticket only), keeps the **email and logs private** (Sheet + Drive), and talks to
the user by email. Code: `Code.gs`, manifest: `appsscript.json`. App side:
`KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/Common/BugReport/BugReportSender.cs` (`RelayUrl`).

הממסר מקבל דיווחים מהתוכנה, פותח issue ציבורי ב-GitHub **בלי** כתובת המייל ובלי היומנים, שומר את המייל
והיומנים בפרטיות (Sheet ו-Drive), ומתכתב עם המדווח במייל.

## 1. Google account / חשבון

1. Create a dedicated Gmail account for support (e.g. `kleikodesh.support@gmail.com`).
   All the steps below are done **signed in as that account** - the script runs as it and sends mail from it.

## 2. Sheet + Drive folder / גיליון ותיקייה

1. Google Drive -> New -> Folder, e.g. `bug-report-logs`. Keep it **private** (not shared).
   Open it; the id is the last part of the URL: `drive.google.com/drive/folders/<FOLDER_ID>`.
2. Google Sheets -> new blank sheet, e.g. `bug-report-tickets`. Keep it private.
   The id is in the URL: `docs.google.com/spreadsheets/d/<SHEET_ID>/edit`.
   (The script adds the `tickets` tab and its header itself.)

## 3. GitHub token + label / טוקן ותווית

1. GitHub -> Settings -> Developer settings -> Fine-grained tokens -> Generate new token:
   - Resource owner: `KleiKodesh`; Repository access: **Only select repositories** -> `KleiKodeshProject`.
   - Permissions: **Issues: Read and write** (Metadata: read is added automatically). Nothing else.
   - Expiry: the longest allowed; put a calendar reminder to renew it.
   - Tip: a separate GitHub account for the bot makes the relay's posts ("User reply") show as the bot, not you.
     Then `MAINTAINER_LOGIN` stays **your** login.
2. The `user-report` label is created by `setup()` (step 5). To create it by hand: Issues -> Labels -> New label.

## 4. The script / הסקריפט

1. Go to https://script.google.com -> New project. Name it `klei-kodesh-bug-report-relay`.
2. Replace `Code.gs` with this folder's `Code.gs`.
3. Project Settings (gear) -> tick **Show "appsscript.json" manifest file in editor**; back in the editor,
   replace `appsscript.json` with this folder's file.
4. Project Settings -> **Script Properties** -> add:

   | Property | Value |
   |---|---|
   | `GITHUB_TOKEN` | the fine-grained token |
   | `REPO` | `KleiKodesh/KleiKodeshProject` |
   | `SHEET_ID` | from step 2 |
   | `FOLDER_ID` | from step 2 |
   | `MAINTAINER_LOGIN` | your GitHub login (several: comma-separated) |
   | `TEST_EMAIL` | an address of yours, for `testReport()` |
   | `LABEL` (optional) | default `user-report` |
   | `MAX_PER_HOUR` (optional) | all reports per hour, default `30` |
   | `MAX_PER_HOUR_PER_EMAIL` (optional) | per address per hour, default `5` |

## 5. One-time setup run / הרצה ראשונה

1. In the editor choose the function **`setup`** -> Run. Approve the permissions
   (Gmail, Drive, Sheets, external requests, triggers; "Google hasn't verified this app" -> Advanced -> Go to ...).
2. It checks the properties, creates the `tickets` tab and the `user-report` label, and installs the
   **every-5-minutes `poll` trigger** (re-running it replaces the trigger, never duplicates it).
   Check: Triggers (clock icon) shows one `poll`, time-driven, every 5 minutes.

## 6. Deploy as web app / פרסום

1. Deploy -> New deployment -> type **Web app**.
   - Execute as: **Me**.
   - Who has access: **Anyone**.
2. Deploy, copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).
3. Put it in the app: `BugReportSender.RelayUrl` in
   `KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/Common/BugReport/BugReportSender.cs`, commit, release.
   Until then every report is saved on the user's Desktop with a message to email it.
4. Later code changes: Deploy -> **Manage deployments** -> edit (pencil) -> Version: **New version**.
   This keeps the same URL. ("New deployment" makes a new URL, which the released app does not know.)

## 7. Test end to end / בדיקה

1. Editor -> run **`testReport`**: a new issue labeled `user-report` appears (no email, no Drive link in
   it), a row in the Sheet, a zip in the Drive folder, a confirmation email at `TEST_EMAIL` with
   `[#N]` in the subject.
2. From the app (Debug build with `RelayUrl` set): Settings -> "דיווח על תקלה" -> send. Same checks; the
   zip holds `info.txt`, `description.txt` and the logs with the user name shown as `%USER%`.
3. Comment on the issue `@reply שלום, נסו בבקשה ...` -> within 5 minutes the test address gets it
   (without `@reply`). A comment without `@reply` is not emailed.
4. Answer that email from the test address -> within 5 minutes a comment "**User reply:**" with only the new
   text (no quote, no signature, no address).
5. Close the issue -> within 5 minutes a closing email, the zip is in the Drive trash, the row says `closed`.

## Notes / הערות

- **Answering users:** a comment that starts with `@reply` (by a `MAINTAINER_LOGIN`) is emailed; everything
  else is internal. Write the reply in Hebrew as you would an email; it is public on GitHub too.
- **Privacy:** the issue and every posted reply pass through `publicText_`: email addresses become
  `[email hidden]`, `@mentions` are defused. The user is told in the first email that their description and
  replies are public without their address.
- **Retention:** the logs zip is trashed when the issue closes (Drive empties its trash after 30 days).
  The repo's stale-issue workflow closes inactive issues after 90+14 days, which also deletes their logs.
- **Abuse:** body over 4 MB, a bad email or an empty description is refused; more than `MAX_PER_HOUR`
  reports an hour, or `MAX_PER_HOUR_PER_EMAIL` from one address, are refused (the app then saves the report
  on the Desktop). Quotas: a consumer Gmail account sends about 100 emails a day from Apps Script.
- **Logs:** Apps Script -> Executions shows each `doPost` / `poll` run and its errors.
