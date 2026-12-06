/**
 * Klei Kodesh "report a problem" relay (GitHub issue #400).
 *
 * The app / Word add-in POSTs a report here (Core/Common/BugReport/BugReportSender.cs). This script:
 *   1. keeps the logs zip in a PRIVATE Drive folder,
 *   2. opens a PUBLIC GitHub issue with ONLY the description, the versions and a ticket id
 *      (never the email, the Drive link or the logs),
 *   3. keeps issue <-> email <-> Drive file in a PRIVATE Sheet,
 *   4. emails the user "received, ticket #N" from this account.
 * Every 5 minutes (poll):
 *   - a maintainer comment that starts with "@reply" is emailed to the user (keyword removed);
 *     any other comment stays internal,
 *   - a user's email reply ("[#N]" in the subject) is posted as an issue comment, quoted text,
 *     signature and email addresses removed,
 *   - a closed issue: closing email to the user, the Drive zip trashed, the row marked closed
 *     (the only retention rule: logs live until the issue closes).
 *
 * Script Properties (Project Settings -> Script Properties): see SETUP.md.
 *   GITHUB_TOKEN      fine-grained token, Issues read/write on REPO only
 *   REPO              KleiKodesh/KleiKodeshProject
 *   SHEET_ID          the private Sheet's id
 *   FOLDER_ID         the private Drive folder's id
 *   MAINTAINER_LOGIN  GitHub login(s) whose "@reply" comments are emailed (comma-separated)
 *   optional: LABEL (user-report), MAX_PER_HOUR (30), MAX_PER_HOUR_PER_EMAIL (5)
 */

var SHEET_NAME = 'tickets';
var COLUMNS = ['ticket', 'issue', 'email', 'fileId', 'threadId', 'status', 'created', 'lastCommentId', 'seenMessageIds', 'closed'];
var COL = {};
COLUMNS.forEach(function (name, i) { COL[name] = i; });

var MAX_BODY_CHARS = 4 * 1024 * 1024;   // base64 of the app's 2 MB zip cap, plus the text
var MAX_DESCRIPTION = 5000;
var EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
var REPLY_KEYWORD = '@reply';

// ── Web app: a new report ─────────────────────────────────────────────────────

function doPost(e) {
  try {
    var raw = e && e.postData ? e.postData.contents : '';
    if (!raw) return json_({ ok: false, error: 'empty' });
    if (raw.length > MAX_BODY_CHARS) return json_({ ok: false, error: 'too large' });
    var report;
    try { report = JSON.parse(raw); } catch (parseError) { return json_({ ok: false, error: 'bad json' }); }
    return json_(handleReport_(report));
  } catch (err) {
    console.error('doPost failed: ' + (err && err.stack || err));
    return json_({ ok: false, error: 'server error' });
  }
}

/** A GET (a person opening the URL) only says the relay is alive. */
function doGet() {
  return json_({ ok: true, service: 'klei-kodesh-bug-report-relay' });
}

function handleReport_(report) {
  var description = String(report.description || '').trim();
  var email = String(report.email || '').trim();
  if (!description) return { ok: false, error: 'empty description' };
  if (description.length > MAX_DESCRIPTION) description = description.substring(0, MAX_DESCRIPTION);
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return { ok: false, error: 'invalid email' };

  var limited = rateLimit_(email);
  if (limited) return { ok: false, error: limited };

  var ticket = newTicketId_();

  // 1. The logs: private Drive folder only.
  var fileId = '';
  var zipBase64 = String(report.logsZipBase64 || '');
  if (zipBase64) {
    var bytes = Utilities.base64Decode(zipBase64);
    var blob = Utilities.newBlob(bytes, 'application/zip', ticket + '.zip');
    fileId = DriveApp.getFolderById(prop_('FOLDER_ID')).createFile(blob).getId();
  }

  // 2. The public issue: description + versions + ticket. Nothing private.
  var issue = github_('post', '/issues', {
    title: issueTitle_(description),
    body: issueBody_(report, description, ticket),
    labels: [prop_('LABEL', 'user-report')],
  });
  var issueNumber = issue.number;

  // 3. The confirmation email; its thread carries the rest of the conversation.
  var threadId = '';
  try {
    threadId = sendToUser_(email, issueNumber, null,
      'שלום,\n\n' +
      'הדיווח שלך התקבל, מספר הפנייה: #' + issueNumber + '.\n' +
      'נעדכן אותך כאן, במייל. אפשר להשיב למייל זה כדי להוסיף פרטים.\n\n' +
      'לתשומת לבך: תיאור התקלה והתשובות שלך במייל מתפרסמים באופן ציבורי באתר GitHub של הפרויקט, ' +
      'ללא כתובת המייל שלך. קובצי היומן נשמרים בפרטיות ונמחקים עם סגירת הפנייה.\n' +
      'אין לכלול פרטים אישיים בתשובות.\n\n' +
      'תודה,\nצוות כלי קודש');
  } catch (mailError) {
    console.error('confirmation email failed for #' + issueNumber + ': ' + mailError);
  }

  // 4. The private mapping.
  sheet_().appendRow([ticket, issueNumber, email, fileId, threadId, 'open', new Date(), 0, '', '']);

  return { ok: true, ticket: ticket, issue: issueNumber };
}

// ── Time-driven: every 5 minutes ──────────────────────────────────────────────

function poll() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10 * 1000)) return;   // the previous run is still going
  try {
    var sheet = sheet_();
    var rows = sheet.getDataRange().getValues();
    var me = Session.getEffectiveUser().getEmail().toLowerCase();
    for (var r = 1; r < rows.length; r++) {
      var row = rows[r];
      if (row[COL.status] !== 'open') continue;
      try {
        pollTicket_(sheet, r + 1, row, me);
      } catch (err) {
        console.error('poll #' + row[COL.issue] + ' failed: ' + (err && err.stack || err));
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function pollTicket_(sheet, rowNumber, row, me) {
  var issueNumber = Number(row[COL.issue]);
  var email = String(row[COL.email]);

  // Maintainer "@reply" comments -> email. Comment ids only grow: everything up to lastCommentId is done.
  var lastCommentId = Number(row[COL.lastCommentId]) || 0;
  var maintainers = prop_('MAINTAINER_LOGIN').toLowerCase().split(',').map(function (s) { return s.trim(); });
  var comments = githubAll_('/issues/' + issueNumber + '/comments');
  comments.forEach(function (c) {
    if (c.id <= lastCommentId) return;
    var body = String(c.body || '').trim();
    var login = c.user && c.user.login ? c.user.login.toLowerCase() : '';
    if (maintainers.indexOf(login) >= 0 && body.toLowerCase().indexOf(REPLY_KEYWORD) === 0) {
      var text = body.substring(REPLY_KEYWORD.length).replace(/^[\s:：-]+/, '');
      if (text) sendToUser_(email, issueNumber, String(row[COL.threadId] || ''), text);
    }
    lastCommentId = Math.max(lastCommentId, c.id);
  });
  sheet.getRange(rowNumber, COL.lastCommentId + 1).setValue(lastCommentId);

  // User email replies -> issue comments.
  var seen = String(row[COL.seenMessageIds] || '').split(',').filter(String);
  var threads = GmailApp.search('subject:"[#' + issueNumber + ']" from:' + email, 0, 20);
  var changed = false;
  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (m) {
      var id = m.getId();
      if (seen.indexOf(id) >= 0) return;
      // Gmail's search matches words, not the exact "[#N]": check the subject itself.
      if (m.getSubject().indexOf('[#' + issueNumber + ']') < 0) return;
      var from = String(m.getFrom()).toLowerCase();
      if (from.indexOf(me) >= 0 || from.indexOf(email.toLowerCase()) < 0) return;
      var text = cleanReply_(m.getPlainBody());
      if (text) github_('post', '/issues/' + issueNumber + '/comments', { body: '**User reply:**\n\n' + publicText_(text) });
      seen.push(id);
      changed = true;
    });
  });
  if (changed) sheet.getRange(rowNumber, COL.seenMessageIds + 1).setValue(seen.join(','));

  // Closed issue: closing email, logs deleted, row closed.
  var issue = github_('get', '/issues/' + issueNumber);
  if (issue.state === 'closed') {
    sendToUser_(email, issueNumber, String(row[COL.threadId] || ''),
      'שלום,\n\nהפנייה #' + issueNumber + ' נסגרה. תודה על הדיווח!\n' +
      'קובצי היומן שצירפת נמחקו. אם התקלה חוזרת, אפשר לשלוח דיווח חדש מתוך התוכנה.\n\n' +
      'צוות כלי קודש');
    var fileId = String(row[COL.fileId] || '');
    if (fileId) {
      try { DriveApp.getFileById(fileId).setTrashed(true); }
      catch (trashError) { console.error('trash ' + fileId + ' failed: ' + trashError); }
    }
    sheet.getRange(rowNumber, COL.status + 1).setValue('closed');
    sheet.getRange(rowNumber, COL.closed + 1).setValue(new Date());
  }
}

// ── Email ─────────────────────────────────────────────────────────────────────

/**
 * Emails the user in the ticket's thread: a reply to their own last message when there is one (keeps
 * the thread in both mailboxes), otherwise a new message with the same subject. Returns the thread id.
 */
function sendToUser_(email, issueNumber, threadId, text) {
  var subject = 'פנייה [#' + issueNumber + '] - כלי קודש';
  var body = text + '\n\n---\nלהוספת פרטים אפשר להשיב למייל זה. נא לשמור את [#' + issueNumber + '] בשורת הנושא.';
  if (threadId) {
    try {
      var messages = GmailApp.getThreadById(threadId).getMessages();
      for (var i = messages.length - 1; i >= 0; i--) {
        if (String(messages[i].getFrom()).toLowerCase().indexOf(email.toLowerCase()) >= 0) {
          messages[i].reply(body);
          return threadId;
        }
      }
    } catch (threadError) {
      console.warn('thread ' + threadId + ' not usable: ' + threadError);
    }
  }
  var draft = GmailApp.createDraft(email, threadId ? 'Re: ' + subject : subject, body, { name: 'כלי קודש' });
  return draft.send().getThread().getId();
}

/** The user's new text only: quoted lines, the "On ... wrote:" line onwards and the signature removed. */
function cleanReply_(body) {
  var lines = String(body || '').replace(/\r\n/g, '\n').replace(/[\u200e\u200f\u202a-\u202e]/g, '').split('\n');
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var t = line.trim();
    var next = i + 1 < lines.length ? lines[i + 1].trim() : '';
    if (/^>/.test(t)) break;
    // The quote header: "On <date> <name> wrote:" / "בתאריך <date> מאת <name>:" (Gmail may wrap it onto two lines).
    if (/^On\s/.test(t) && (/wrote:\s*$/.test(t) || /wrote:\s*$/.test(next))) break;
    if (/^בתאריך\s/.test(t) && (/:\s*$/.test(t) || /^>/.test(next) || /:\s*$/.test(next))) break;
    if (/^-{2,}\s*(Original Message|הודעה מקורית)/i.test(t)) break;
    if (/^(From|מאת)\s*:/i.test(t) && out.length > 0) break;
    if (line === '-- ' || t === '--') break;
    if (/^(Sent from|נשלח מ)/i.test(t)) break;
    out.push(line);
  }
  return out.join('\n').trim().substring(0, MAX_DESCRIPTION);
}

// ── GitHub ────────────────────────────────────────────────────────────────────

function issueTitle_(description) {
  var first = publicText_(description.split('\n')[0]).trim();
  if (first.length > 70) first = first.substring(0, 70) + '…';
  return 'דיווח משתמש: ' + (first || 'תקלה');
}

function issueBody_(report, description, ticket) {
  var rows = [
    ['מקור / Source', report.source === 'addin' ? 'כלי קודש (התוסף לוורד)' : 'כתבי הקודש'],
    ['גרסת התוכנה / App version', report.appVersion],
    ['גרסת התוסף / Add-in version', report.addinVersion],
    ['Windows', report.windowsVersion],
    ['Office', report.officeVersion],
    ['Ticket', ticket],
  ].filter(function (r) { return String(r[1] || '').trim(); });
  var table = '| | |\n|---|---|\n' + rows.map(function (r) {
    return '| ' + r[0] + ' | ' + publicText_(String(r[1])).replace(/\|/g, '\\|').replace(/\n/g, ' ') + ' |';
  }).join('\n');
  return '### תיאור\n\n' + publicText_(description) + '\n\n### פרטי מערכת\n\n' + table + '\n\n' +
    '_נשלח מתוך התוכנה ("דיווח על תקלה"). קובצי היומן ופרטי הקשר שמורים בפרטיות אצל המתחזק. ' +
    'תגובה שמתחילה ב-`' + REPLY_KEYWORD + '` נשלחת למדווח במייל; כל תגובה אחרת פנימית._';
}

/** Text that goes public: email addresses hidden, @mentions defused (no one gets pinged). */
function publicText_(text) {
  return String(text || '')
    .replace(/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]{2,}/g, '[email hidden]')
    .replace(/@(?=[A-Za-z0-9])/g, '@​');
}

function github_(method, path, payload) {
  var options = {
    method: method,
    headers: {
      Authorization: 'Bearer ' + prop_('GITHUB_TOKEN'),
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    muteHttpExceptions: true,
  };
  if (payload) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }
  var url = path.indexOf('https://') === 0 ? path : 'https://api.github.com/repos/' + prop_('REPO') + path;
  var res = UrlFetchApp.fetch(url, options);
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) throw new Error('GitHub ' + method + ' ' + path + ' -> ' + code + ': ' + res.getContentText().substring(0, 300));
  var text = res.getContentText();
  return text ? JSON.parse(text) : {};
}

function githubAll_(path) {
  var all = [];
  for (var page = 1; page <= 20; page++) {
    var batch = github_('get', path + (path.indexOf('?') >= 0 ? '&' : '?') + 'per_page=100&page=' + page);
    all = all.concat(batch);
    if (batch.length < 100) break;
  }
  return all;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function prop_(name, fallback) {
  var value = PropertiesService.getScriptProperties().getProperty(name);
  if (value === null || value === '') {
    if (fallback !== undefined) return fallback;
    throw new Error('Script Property ' + name + ' is not set (see SETUP.md)');
  }
  return value;
}

function sheet_() {
  var book = SpreadsheetApp.openById(prop_('SHEET_ID'));
  var sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = book.insertSheet(SHEET_NAME);
    sheet.appendRow(COLUMNS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function newTicketId_() {
  var date = Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'yyyyMMdd');
  return 'KK-' + date + '-' + Utilities.getUuid().replace(/-/g, '').substring(0, 6).toUpperCase();
}

/** An error text when over the hourly limits (all reports, and per email address); '' otherwise. */
function rateLimit_(email) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20 * 1000);
  try {
    var cache = CacheService.getScriptCache();
    var hour = Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHH');
    var globalKey = 'rl:all:' + hour;
    var emailKey = 'rl:mail:' + hour + ':' + Utilities.base64EncodeWebSafe(
      Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email.toLowerCase()));
    var all = Number(cache.get(globalKey) || 0);
    var mine = Number(cache.get(emailKey) || 0);
    if (all >= Number(prop_('MAX_PER_HOUR', '30'))) return 'rate limited';
    if (mine >= Number(prop_('MAX_PER_HOUR_PER_EMAIL', '5'))) return 'rate limited (email)';
    cache.put(globalKey, String(all + 1), 3600);
    cache.put(emailKey, String(mine + 1), 3600);
    return '';
  } finally {
    lock.releaseLock();
  }
}

// ── One-time setup and tests (run from the editor) ────────────────────────────

/** Checks the properties, creates the sheet header and the label, installs the 5-minute trigger (once). */
function setup() {
  ['GITHUB_TOKEN', 'REPO', 'SHEET_ID', 'FOLDER_ID', 'MAINTAINER_LOGIN'].forEach(function (p) { prop_(p); });
  sheet_();
  DriveApp.getFolderById(prop_('FOLDER_ID'));

  var label = prop_('LABEL', 'user-report');
  try {
    github_('get', '/labels/' + encodeURIComponent(label));
  } catch (missing) {
    github_('post', '/labels', { name: label, color: 'd93f0b', description: 'Sent from the app\'s "report a problem" form' });
  }

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'poll') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('poll').timeBased().everyMinutes(5).create();
  console.log('setup done: sheet, label "' + label + '", poll trigger every 5 minutes');
}

/** End-to-end test without the app: opens a real issue and emails TEST_EMAIL (a Script Property). */
function testReport() {
  var result = handleReport_({
    description: 'Test report from the relay editor - please close.',
    email: prop_('TEST_EMAIL'),
    source: 'app',
    appVersion: 'test',
    windowsVersion: 'test',
    logsZipBase64: Utilities.base64Encode(Utilities.zip([Utilities.newBlob('hello', 'text/plain', 'info.txt')]).getBytes()),
  });
  console.log(JSON.stringify(result));
}
