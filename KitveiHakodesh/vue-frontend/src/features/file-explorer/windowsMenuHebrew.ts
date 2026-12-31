import type { ShellMenuItem } from '@/webview-host/fileExplorerApi'

/**
 * Hebrew names for the lines of Windows' menu, for an app in Hebrew on a Windows in another language (user, 2026-12-30). By the
 * command's own name, which is the same in every language, else by its English text. What is not known keeps its text, as does a
 * line that is in Hebrew already.
 */
const BY_VERB: Record<string, string> = {
  open: 'פתיחה', opennewwindow: 'פתיחה בחלון חדש', opennewtab: 'פתיחה בכרטיסייה חדשה', edit: 'עריכה', print: 'הדפסה', printto: 'הדפסה אל', new: 'חדש',
  cut: 'גזירה', copy: 'העתקה', paste: 'הדבקה', pastelink: 'הדבקת קיצור דרך', link: 'יצירת קיצור דרך', delete: 'מחיקה', rename: 'שינוי שם',
  properties: 'מאפיינים', copyaspath: 'העתקה כנתיב', previousversions: 'שחזור גרסאות קודמות', 'windows.modernshare': 'שיתוף',
  pintohome: 'הצמדה לגישה מהירה', unpinfromhome: 'ביטול ההצמדה לגישה מהירה', pintohomefile: 'הוספה למועדפים',
  pintostartscreen: 'הצמדה לתפריט התחלה', unpinfromstartscreen: 'ביטול ההצמדה לתפריט התחלה', taskbarpin: 'הצמדה לשורת המשימות', taskbarunpin: 'ביטול ההצמדה לשורת המשימות',
  runas: 'הפעלה כמנהל', undo: 'ביטול פעולה', redo: 'ביצוע חוזר', newfolder: 'תיקייה', newlink: 'קיצור דרך', eject: 'הוצאה', format: 'אתחול הכונן',
}
const BY_TEXT: Record<string, string> = {
  'open with': 'פתיחה באמצעות', 'send to': 'שליחה אל', 'give access to': 'מתן גישה אל', 'include in library': 'הכללה בספרייה', share: 'שיתוף', new: 'חדש',
  'add to favorites': 'הוספה למועדפים', 'remove from favorites': 'הסרה מהמועדפים', 'customize this folder': 'התאמה אישית של התיקייה', 'open in terminal': 'פתיחה במסוף',
  'choose another app': 'בחירת תוכנה אחרת', 'search the microsoft store': 'חיפוש ב־Microsoft Store', 'remove access': 'הסרת הגישה', 'specific people': 'אנשים מסוימים',
  'advanced sharing settings': 'הגדרות שיתוף מתקדמות', 'advanced sharing': 'שיתוף מתקדם', 'retrieving libraries': 'הספריות נטענות', 'create new library': 'יצירת ספרייה חדשה',
  'show more options': 'הצגת אפשרויות נוספות', 'configure presets': 'הגדרת תצורות',
  // Send to
  'bluetooth device': 'התקן Bluetooth', 'bluetooth file transfer': 'העברת קבצים ב־Bluetooth', 'compressed (zipped) folder': 'תיקייה מכווצת', 'desktop (create shortcut)': 'שולחן העבודה (יצירת קיצור דרך)',
  documents: 'מסמכים', 'fax recipient': 'נמען פקס', 'mail recipient': 'נמען דואר',
  // New
  folder: 'תיקייה', shortcut: 'קיצור דרך', 'text document': 'מסמך טקסט', 'rich text document': 'מסמך טקסט עשיר', 'rich text format': 'מסמך טקסט עשיר', 'bitmap image': 'תמונת מפת סיביות',
  'microsoft word document': 'מסמך Microsoft Word', 'microsoft excel worksheet': 'גיליון Microsoft Excel', 'microsoft powerpoint presentation': 'מצגת Microsoft PowerPoint',
  'microsoft access database': 'מסד נתונים של Microsoft Access', 'microsoft publisher document': 'מסמך Microsoft Publisher', 'opendocument drawing': 'ציור OpenDocument',
}
/** Lines made of a known phrase and a program's name. */
const BY_PATTERN: [RegExp, string][] = [
  [/^open with (.+)$/i, 'פתיחה באמצעות $1'], [/^edit with (.+)$/i, 'עריכה באמצעות $1'], [/^edit in (.+)$/i, 'עריכה ב־$1'], [/^scan with (.+)$/i, 'סריקה באמצעות $1'],
  [/^play with (.+)$/i, 'הפעלה באמצעות $1'], [/^add to (.+)'s playlist$/i, 'הוספה לרשימת ההשמעה של $1'], [/^share with (.+)$/i, 'שיתוף באמצעות $1'],
]

export function hebrewLabel(item: Pick<ShellMenuItem, 'label' | 'verb'>): string {
  const { label } = item
  if (/[\u05D0-\u05EA]/.test(label)) return label
  const verb = BY_VERB[item.verb.toLowerCase()]
  if (verb) return verb
  const plain = label.replace(/(\.\.\.|…)$/, '').trim()
  const text = BY_TEXT[plain.toLowerCase()]
  if (text) return plain === label ? text : `${text}...`
  for (const [pattern, hebrew] of BY_PATTERN) if (pattern.test(plain)) return plain.replace(pattern, hebrew)
  return label
}
