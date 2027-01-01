// The installer's screens and what their buttons do: what Build/installer-rs/src/ui can do, in simpler windows.
// Every text is a [Hebrew, English] pair. Nothing is installed: a run is played by a timer.

const EMAIL = 'kleikodeshproject@gmail.com';
const OFFLINE_WEBVIEW2 = 'go.microsoft.com/fwlink/?linkid=2124701';

const PRODUCTS = [
  { id: 'addin', title: ['תוסף לוורד', 'Word add-in'] },
  { id: 'kitvei', title: ['כתבי הקודש', 'Kitvei Hakodesh'] },
  { id: 'tutor', title: ['הקלדה עיוורת', 'Touch Typing'] },
];
// The first window's one sentence for each choice; the add-in's is the list of its panes (PANES).
const CHOICES = {
  kitvei: ['ספריה תורנית מבית אוצריא במחשב ובוורד, חיפוש והצגת קבצים אישיים', 'A Torah library by Otzaria, on your computer and in Word; search and view your own files'],
  tutor: ['תוכנה ללימוד הקלדה עיוורת בצורה בוגרת וחכמה', 'Learn touch typing in a smart, grown-up way'],
  calendar: ['לוח שנה בחלון משלו, עם זמני היום, לימוד יומי ותזכורות', 'A calendar in its own window, with zmanim, daily learning and reminders'],
};
const OPEN_WITH = ['הוסף את כתבי הקודש ל"פתח באמצעות" עבור קבצי PDF', 'Add Kitvei Hakodesh to "Open with" for PDF files'];
const OPTIONS = ['אפשרויות התוכנה', 'Program options'];
const PARTS = ['הוספה או הסרה של רכיבים', 'Add or remove parts'];
const REMOVE = ['הסרת פרוייקט כלי קודש', 'Remove the Klei Kodesh Project'];
const CHOOSE_LIBRARY = ['בחר את מאגר הספרים', 'Choose the book library'];
const ALLOWED_SITES = ['בחר אתרים מורשים בתוסף לוורד', 'Choose the allowed sites in the Word add-in'];
// The programs whose library Kitvei can read, in the order it looks for them (Core SeforimDbPathResolver.DefaultLocations).
const LIBRARIES = {
  otzaria: ['המאגר של אוצריא', "Otzaria's library"], zayit: ['המאגר של זית', "Zayit's library"], pardes: ['המאגר של פרדס', "Pardes's library"],
};
const NO_WORD = ['אי אפשר להתקין: וורד לא נמצא במחשב הזה.', 'Cannot be installed: Word was not found on this computer.'];
const CALENDAR = { id: 'calendar', title: ['לוח שנה', 'Calendar'] };

// The panes as the first window lists them: its own order and plainer names.
const KITVEI_PANE = ['ספרייה תורנית', 'Torah library'];
const PANES = [
  ['עיצוב תורני', 'Torah formatting'], ['ניקוד', 'Nakdan'], ['חיפוש מתקדם', 'Advanced search'],
  KITVEI_PANE, ['קיוויקס', 'Kiwix'], ['אתרים תורניים', 'Torah websites'],
];

const CLEAN_INDEXES = [
  { title: ['אינדקס החיפוש בהיברו-בוקס', 'HebrewBooks search index'], size: '3.4 GB' },
  { title: ['אינדקסי החיפוש בקבצים אישיים', 'Search indexes of personal files'], size: '229 MB' },
];
// What was saved outside the install folder.
const EXTERNAL = [
  { title: ['אינדקס החיפוש בספרייה', 'Library search index'], path: 'D:\\Indexes\\FtsIndex', on: true },
  { title: CLEAN_INDEXES[1].title, path: 'D:\\Indexes\\UserSpaceIndexes', on: true },
  { title: CLEAN_INDEXES[0].title, path: 'D:\\Indexes\\HebrewBooksIndexes', on: true },
  { title: ['תיקיית ספרי היברו-בוקס שהורדו וכל מה שבה', 'The folder of downloaded HebrewBooks books and everything in it'], path: 'D:\\HebrewBooks', on: false },
];

const SCENES = {
  welcome: 'First install', 'no-word': 'First install, no Word',
  progress: 'Installing', 'progress-close': 'Installing: close Word', 'progress-hidden-word': 'Installing: hidden Word',
  'progress-dotnet': 'Installing: .NET missing', 'progress-vsto': 'Installing: VSTO missing',
  library: 'Library', 'library-found': 'Library: others found', 'library-started': 'Library: download started', 'library-offline': 'Library: no connection',
  options: 'Program options', sites: 'Allowed sites',
  done: 'Done', 'done-webview2': 'Done: WebView2 missing', 'done-failed': 'Failed',
  'update-minor': 'Update (minor)', 'update-major': 'Update (major)', 'whats-new': "What's new", 'clean-indexes': 'Clean install: indexes',
  manage: 'Change installation', parts: 'Change: parts, Kitvei unticked', remove: 'Remove', 'remove-data': 'Remove: outside data', 'remove-old-windows': 'Remove: Windows older than 10',
};
const OUTCOMES = { ok: 'All goes well', close: 'Word is open', hidden: 'Hidden Word', fail: 'Fails', webview2: 'WebView2 missing', dotnet: '.NET missing', vsto: 'VSTO missing' };

/** Microsoft's parts that nothing can be installed without: the installer stops before it changes anything. */
const REQUIRED = { dotnet: '.NET Framework 4.8', vsto: 'VSTO Runtime' };

const svg = (view, body) => `<svg viewBox="0 0 ${view} ${view}">${body}</svg>`;
const TICK = svg(12, '<path d="M2 6.5 L5 9.5 L10 3" fill="none" stroke-width="1.8"/>');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The state a scene opens in. */
function sceneState(scene, sites) {
  const starts = (p) => scene.startsWith(p);
  const update = starts('update') || scene === 'whats-new' || scene === 'clean-indexes';
  const installed = update || starts('manage') || starts('parts') || starts('remove');
  const listed = sites.map((s) => s.IsVisible !== false);
  return {
    page: { 'clean-indexes': 'cleanIndexes', 'whats-new': 'whatsNew', options: 'options', sites: 'sites', parts: 'parts', manage: 'manage' }[scene]
      || ['library', 'progress', 'done', 'remove'].find(starts) || 'welcome',
    // The pages behind this one, for the button that goes back.
    trail: { sites: ['options'], parts: ['manage'], remove: ['manage'], 'remove-data': ['manage'] }[scene] || (update && !starts('update') ? ['welcome'] : []),
    updating: update, first: !installed,
    // The library page: the libraries found on this computer, what is chosen ('' = nothing), and the file picked.
    // 'download' starts at once, in the background; everything else the user chose is set by the last page's button.
    libraries: scene === 'library-found' ? Object.keys(LIBRARIES) : [], library: scene === 'library-started' ? 'download' : '', file: '', unreachable: scene === 'library-offline',
    // 0: an ordinary update; 1 and 2 (a minor, a major version): a clean install is recommended, and 2 ticks it.
    updateKind: { 'update-minor': 1, 'update-major': 2 }[scene] || 0,
    products: PRODUCTS.map((p) => {
      const available = !(scene === 'no-word' && p.id === 'addin');
      return { id: p.id, available, installed, selected: available && !(scene === 'parts' && p.id === 'kitvei') };
    }),
    calendar: true, calendarInstalled: installed,
    deleteKitvei: true, clean: scene === 'update-major', cleanTicks: [false, false],
    desktop: false, openWith: true, macros: false, sites: listed,
    saved: { desktop: false, openWith: true, macros: false, sites: listed, library: '' },
    external: scene === 'remove-data' ? EXTERNAL.map((e) => e.on) : [],
    oldWindows: scene === 'remove-old-windows',
    progress: 0.42, step: ['מעתיק קבצים', 'Copying files'], action: 'apply', fromManage: false,
    question: { 'progress-close': 'close', 'progress-hidden-word': 'hidden', 'progress-dotnet': 'dotnet', 'progress-vsto': 'vsto' }[scene] || '',
    failed: scene === 'done-failed', cancelled: false, webview2: scene === 'done-webview2',
    failure: ['העתקת הקבצים נכשלה', 'Copying the files failed'],
    launch: ['addin', 'kitvei', 'tutor', 'calendar'], copied: false,
  };
}

/** One installer window. `look`: {en, dark, outcome, version, sites, notes}; `onChange` is told after every change. */
class InstallerWindow {
  constructor(look, state, onChange = () => {}) {
    this.look = look;
    this.s = state;
    this.onChange = onChange;
    this.el = document.createElement('div');
    this.el.addEventListener('click', (e) => {
      const target = e.target.closest('[data-act]');
      if (target) this.act(...target.dataset.act.split(':'));
    });
    this.el.addEventListener('keydown', (e) => {
      if (e.key === ' ' && e.target.matches('.check, .press')) {
        e.preventDefault();
        e.target.click();
      }
    });
    this.render();
  }

  dispose() {
    clearTimeout(this.runTimer);
    this.el.remove();
  }

  tr(pair) { return pair[this.look.en ? 1 : 0]; }
  product(id) { return this.s.products.find((p) => p.id === id); }
  selected(id) { return this.product(id).selected; }

  // ── Parts ──

  text(pair, cls = '', attrs = '') {
    return `<div class="t ${cls}" ${attrs}>${esc(Array.isArray(pair) ? this.tr(pair) : pair)}</div>`;
  }
  button(pair, act, { primary = false, on = true } = {}) {
    return `<button class="button ${primary ? 'primary' : ''} ${on ? '' : 'off'}" data-act="${act}" ${on ? '' : 'disabled'}>${esc(this.tr(pair))}</button>`;
  }
  checkbox(checked, act, on = true) {
    return `<div class="check ${checked ? 'on' : checked === null ? 'some' : ''} ${on ? '' : 'off'}" ${on ? `data-act="${act}" tabindex="0"` : ''} role="checkbox" aria-checked="${checked ?? 'mixed'}"><span>${TICK}</span></div>`;
  }
  icon(id, size) {
    const file = { addin: 'kleikodesh-logo.png', kleikodesh: 'kleikodesh-logo.png', kitvei: 'kitvei-logo.svg', calendar: 'calendar.svg', tutor: 'tutor.png' }[id];
    const badge = id === 'addin' ? `<span class="badge">${ICONS.addin}</span>` : '';
    return `<span class="icon" style="width:${size}px;height:${size}px"><img src="/installer/images/${file}" alt="">${badge}</span>`;
  }
  title(title) { return `<div class="title">${this.text(title)}</div>`; }
  /** A card with a box to tick. `checked`: true, false, or null for some of them. */
  tickCard(act, checked, title, { caption = '', icon = '', on = true } = {}) {
    return `<div class="h choice ${on ? '' : 'off'}" ${on ? `data-act="${act}"` : ''}>${this.checkbox(checked, act, on)}${icon ? this.icon(icon, 40) : ''}
      <div class="v fill">${this.text(title, 'semi')}${caption ? this.text(caption, 'wrap muted') : ''}</div></div>`;
  }
  /** A card that does its work as soon as it is pressed; `opens`: it opens a page, and has an arrow. */
  pressCard(act, title, { caption = '', icon = '', on = true, opens = false } = {}) {
    return `<div class="h choice ${on ? 'press' : 'off'}" role="button" ${on ? `data-act="${act}" tabindex="0"` : ''}>${icon ? this.icon(icon, 40) : ''}
      <div class="v fill">${this.text(title, 'semi')}${caption ? this.text(caption, 'wrap muted') : ''}</div>${opens ? '<span class="chevron"></span>' : ''}</div>`;
  }
  /** A card that only says something. */
  infoCard(title, caption = '') {
    return `<div class="v choice info">${this.text(title, 'wrap')}${caption ? this.text(caption, 'wrap muted') : ''}</div>`;
  }
  /** Every window: a heading, cards, and the bottom row with the email, language and theme at its start. */
  page(title, cards, buttons, { before = '', after = '', cls = '' } = {}) {
    return `<div class="v page ${cls}"><div class="v body">${this.title(title)}${before}${cards ? `<div class="v choices">${cards}</div>` : ''}${after}</div>
      <div class="h buttons">${this.footerTools()}<div class="fill"></div>${buttons}</div></div>`;
  }
  ok() { return this.button(['אישור', 'OK'], 'back', { primary: true }); }

  footerTools() {
    const label = this.s.copied ? `<span class="chip">${this.tr(['הועתק ✓', 'Copied ✓'])}</span>` : this.text(['דוא״ל:', 'Email:']);
    return `<div class="h email">${label}<div class="t" data-act="copyEmail">${EMAIL}</div></div>
      <div class="bar-button semi" data-act="lang">${this.look.en ? 'עב' : 'EN'}</div>
      <div class="bar-button" data-act="theme">${this.look.dark ? ICONS.sun : ICONS.moon}</div>`;
  }

  // ── Screens ──

  /** A first install: what to install, the installation, then the library and the options. An update and Change open these as pages of their own. */
  get wizard() { return this.s.first; }
  get anything() { return this.s.calendar || this.s.products.some((p) => p.selected); }
  steps() { return [...(this.selected('kitvei') ? ['library'] : []), 'options']; }
  /** The buttons of a page that is a step after a first install, or was opened from another page. */
  stepButtons() {
    if (!this.wizard) return this.ok();
    const steps = this.steps();
    const at = steps.indexOf(this.s.page);
    return (at > 0 ? this.button(['הקודם', 'Back'], 'step:-1') : '')
      + this.button(at === steps.length - 1 ? ['סיום', 'Finish'] : ['הבא', 'Next'], 'step:1', { primary: true });
  }

  /** Every pane of the add-in; the library is in Word only when Kitvei Hakodesh is installed too. */
  panes() {
    return PANES.filter((name) => name !== KITVEI_PANE || this.selected('kitvei')).map((name) => this.tr(name)).join(', ') + this.tr([' ועוד...', ' and more...']);
  }

  partCards() {
    return [...PRODUCTS, CALENDAR].map((p, i) => {
      const { selected, available, installed } = p === CALENDAR ? { selected: this.s.calendar, available: true, installed: this.s.calendarInstalled } : this.s.products[i];
      const caption = !available ? NO_WORD : installed && !selected ? (p.id === 'kitvei' ? ['יוסר מהמחשב ומהתוסף לוורד', 'Will be removed from this computer and from the Word add-in'] : ['יוסר מהמחשב', 'Will be removed from this computer']) : p.id === 'addin' ? this.panes() : CHOICES[p.id];
      return this.tickCard(p === CALENDAR ? 'toggle:calendar' : `product:${i}`, selected, p.title, { caption, icon: p.id, on: available });
    }).join('');
  }
  welcome() {
    if (!this.wizard) return this.update();
    return this.page(['סמן את הרכיבים שברצונך להתקין', 'Select the parts you want to install'], this.partCards(),
      this.button(['התקן', 'Install'], 'install', { primary: true, on: this.anything }) + this.button(['ביטול', 'Cancel'], 'quit'));
  }
  /** The same cards, opened from an update or from Change. */
  parts() {
    const leaves = this.product('kitvei').installed && !this.selected('kitvei');
    return this.page(['סמן את הרכיבים הרצויים', 'Select the parts you want'], this.partCards()
      + (leaves ? this.tickCard('toggle:deleteKitvei', this.s.deleteKitvei, ['מחק גם את הקבצים ואינדקסי החיפוש של כתבי הקודש, ואת מאגר הספרים שהורד', 'Also delete the files and search indexes of Kitvei Hakodesh, and the downloaded library']) : ''), this.ok());
  }

  update() {
    const { s } = this;
    const deletes = ['מוחקת קודם הגדרות, מטמון ואינדקס הספרייה', 'Deletes settings, caches and the library index first'];
    return this.page([`עדכון לגרסה ${this.look.version}`, `Update to version ${this.look.version}`],
      this.pressCard('open:whatsNew', ['מה חדש בגרסה זו', "What's new in this version"], { opens: true })
        + this.pressCard('open:parts', PARTS, { opens: true }) + this.pressCard('open:options', OPTIONS, { opens: true })
        + this.tickCard('toggle:clean', s.clean, s.updateKind ? ['התקנה נקייה (מומלץ)', 'Clean install (recommended)'] : ['התקנה נקייה', 'Clean install'], { caption: deletes }),
      this.button(['עדכן', 'Update'], 'install', { primary: true, on: this.anything }) + this.button(['ביטול', 'Cancel'], 'quit'));
  }
  cleanIndexes() {
    return this.page(['סמן מה עוד למחוק בהתקנה הנקייה', 'Select what else the clean install should delete'],
      CLEAN_INDEXES.map((k, i) => this.tickCard(`list:cleanTicks:${i}`, this.s.cleanTicks[i], k.title,
        { caption: [`תופס \u2066${k.size}\u2069. בנייה מחדש עשויה להימשך זמן רב`, `Takes ${k.size}. Building it again can take a long time`] })).join(''),
      this.button(['הקודם', 'Back'], 'back') + this.button(['עדכן', 'Update'], 'run:apply', { primary: true }));
  }

  /** Right after the installation, when Kitvei Hakodesh was chosen: its library of books. */
  library() {
    const { s } = this;
    // undefined while asking; null when the place cannot be reached.
    const online = s.unreachable ? null : Downloads.now;
    if (online === undefined) Downloads.read().then(() => this.s.page === 'library' && this.render());
    // Held together left to right, or the Hebrew line shows "GB 2.02".
    const gb = (bytes) => `\u2066${(bytes / 1024 ** 3).toFixed(2)} GB\u2069`;

    // Every row does its work as soon as it is pressed, so none is marked as chosen.
    const row = (id, name, caption, on = true) => this.pressCard(`library:${id}`, name, { caption, on });
    // The service of Kitvei Hakodesh downloads it, and Kitvei's own catalog page shows how far it is. Choosing another library stops it.
    const download = s.library === 'download' ? ['ההורדה התחילה ותימשך ברקע', 'The download has started and continues in the background']
      : online === undefined ? ['בודק את גודל ההורדה...', 'Checking the size of the download...']
      : !online ? ['אי אפשר להוריד כרגע: אין גישה לשרת ההורדות', 'Cannot be downloaded now: the download server cannot be reached']
      : [`הורדה של ${gb(online.library)}`, `A download of ${gb(online.library)}`];
    const rows = [
      ...s.libraries.map((id) => row(id, LIBRARIES[id], s.library === id ? ['המאגר שנבחר', 'The chosen library'] : ['נמצא במחשב, אין צורך להוריד', 'Found on this computer, nothing to download'])),
      row('download', ['הורדת מאגר הספרים', 'Download the library'], download, !!online),
      row('file', ['בחירת מאגר מהמחשב', 'Choose a library from this computer'], s.file ? [`\u2066${s.file}\u2069`, s.file] : ['בחירת קובץ seforim.db במיקום אחר במחשב', 'Choose a seforim.db file elsewhere on this computer']),
    ].join('');
    const again = online === null ? `<div class="h note">${this.text(['בדיקה חוזרת', 'Check again'], 'link', 'data-act="checkDownloads"')}</div>` : '';
    return this.page(CHOOSE_LIBRARY, rows, this.stepButtons(), { before: again });
  }
  /** A card with how far something has come. */
  trackCard(status, percent) {
    return `<div class="v choice info">${this.text(status)}<div class="track"><b style="width:${percent}%"></b></div></div>`;
  }
  /** A library was chosen: on to the next step, or back to where the page was opened. */
  leaveLibrary() { return this.wizard ? this.act('step', 1) : this.act('back'); }
  /** The system's own file window. A page is told only the file's name, the real installer its full path. */
  pickLibrary() {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.db' });
    input.onchange = () => {
      Object.assign(this.s, { library: 'file', file: input.files[0].name });
      this.leaveLibrary();
    };
    input.click();
  }

  options() {
    const { s } = this;
    const addin = this.selected('addin');
    const kitvei = this.selected('kitvei');
    return this.page(OPTIONS, [
      kitvei || this.selected('tutor') || s.calendar ? this.tickCard('toggle:desktop', s.desktop, ['צור קיצורי דרך בשולחן העבודה', 'Create desktop shortcuts']) : '',
      kitvei ? this.tickCard('toggle:openWith', s.openWith, OPEN_WITH) : '',
      addin ? this.tickCard('toggle:macros', s.macros, ['התקן פקודות מאקרו (VBA) עבור התוסף לוורד', 'Install VBA macros for the Word add-in']) : '',
      addin ? this.pressCard('open:sites', ALLOWED_SITES, { opens: true }) : '',
      kitvei && !this.wizard ? this.pressCard('open:library', CHOOSE_LIBRARY, { opens: true }) : '',
    ].join(''), this.stepButtons());
  }
  /** The sites of the add-in's Websites pane, opened from the options. */
  sites() {
    const { s } = this;
    const on = s.sites.filter(Boolean).length;
    const list = this.look.sites.map((site, i) => `<div class="h site" data-act="list:sites:${i}">${this.checkbox(s.sites[i], `list:sites:${i}`)}${this.text(site.Name, 'elide fill')}</div>`).join('');
    return this.page(ALLOWED_SITES, '', this.ok(), { cls: 'listing', after: `
      <div class="h choice all" data-act="allSites">${this.checkbox(on === s.sites.length ? true : on ? null : false, 'allSites')}${this.text(['בחר הכל', 'Select all'], 'semi fill')}</div>
      <div class="view sites">${list}</div>` });
  }

  whatsNew() {
    const kinds = { new: ['חדש', 'New'], improved: ['שיפורים', 'Improved'], fixed: ['תיקונים', 'Fixed'] };
    const own = (x) => [x.he, x.en];
    const lines = this.look.notes.sections.map((sec) => this.text(kinds[sec.kind], 'wrap semi kind') + sec.areas.map((area) =>
      this.text(own(area), 'wrap semi') + area.changes.map((c) => this.text(`•  ${this.tr(own(c))}`, 'wrap muted')).join('')).join('')).join('');
    return this.page([`מה חדש בגרסה ${this.look.version}`, `What's new in version ${this.look.version}`], '', this.ok(), { cls: 'listing', after: `<div class="view notes">${lines}</div>` });
  }

  progress() {
    const { s } = this;
    const stop = this.button(['ביטול', 'Cancel'], 'answer:no');
    if (s.question === 'close') {
      return this.page(['כדי להמשיך יש לסגור את וורד', 'Word must be closed to continue'], this.infoCard(['אם יש מסמכים פתוחים, תופיע שאלה אם לשמור אותם', 'You will be asked to save any open documents']),
        this.button(['סגור והמשך', 'Close and continue'], 'answer:yes', { primary: true }) + stop);
    }
    if (s.question === 'hidden') {
      return this.page(['וורד פועל ברקע ויש לסגור אותו', 'Word is running in the background and must be closed'],
        this.infoCard(['אין לו חלון פתוח. אם יש בו מסמך שלא נשמר, השינויים בו יאבדו', 'It has no open window. If it holds an unsaved document, the changes in it will be lost']),
        this.button(['סגור והמשך', 'Close and continue'], 'answer:yes', { primary: true }) + stop);
    }
    if (REQUIRED[s.question]) {
      const name = REQUIRED[s.question];
      return this.page(['חסר במחשב רכיב של מיקרוסופט', 'A Microsoft component is missing'],
        this.pressCard('launch', [`הורדת \u2066${name}\u2069`, `Download ${name}`], { caption: ['התקן את הרכיב ולאחר מכן לחץ על המשך', 'Install it, then press Continue'] }),
        this.button(['המשך', 'Continue'], 'answer:yes', { primary: true }) + stop);
    }
    const titles = {
      apply: s.fromManage ? ['שומר את השינויים', 'Saving the changes'] : s.updating ? ['מעדכן את פרוייקט כלי קודש', 'Updating the Klei Kodesh Project'] : ['מתקין את פרוייקט כלי קודש', 'Installing the Klei Kodesh Project'],
      repair: ['מתקן את פרוייקט כלי קודש', 'Repairing the Klei Kodesh Project'], remove: ['מסיר את פרוייקט כלי קודש', 'Removing the Klei Kodesh Project'],
    };
    return this.page(titles[s.action], this.trackCard([`${s.step[0]}...`, `${s.step[1]}...`], s.progress * 100), '', { cls: 'progress' });
  }

  done() {
    const { s } = this;
    const close = (primary = true) => this.button(['סגור', 'Close'], 'quit', { primary });
    const again = this.button(['נסה שוב', 'Try again'], 'retry', { primary: true });
    if (s.cancelled) return this.page(['ההתקנה בוטלה', 'Setup was cancelled'], '', again + close(false));
    if (s.failed) {
      const titles = { apply: s.fromManage ? ['השינויים לא נשמרו', 'The changes were not saved'] : s.updating ? ['העדכון לא הושלם', 'The update did not finish'] : ['ההתקנה לא הושלמה', 'Setup did not finish'], repair: ['התיקון לא הושלם', 'The repair did not finish'], remove: ['ההסרה לא הושלמה', 'The removal did not finish'] };
      return this.page(titles[s.action], this.infoCard(s.failure, ['סגור את כתבי הקודש, וורד ולוח השנה ונסה שוב. אם זה חוזר, הפעל מחדש את המחשב', 'Close Kitvei Hakodesh, Word and the calendar and try again. If it happens again, restart the computer'])
        + this.pressCard('launch', ['פתח את יומן ההתקנה', 'Open the setup log'], { caption: ['אפשר לשלוח אותו אלינו בדוא״ל', 'You can send it to us by email'] }), again + close(false));
    }
    if (s.webview2) {
      return this.page(['נשאר עוד צעד אחד', 'One more step'], this.pressCard('launch', ['הורדת WebView2 של מיקרוסופט', 'Download Microsoft WebView2'],
        { caption: ['בלי הרכיב הזה התוכנה לא תעבוד. הפעל את הקובץ אחרי ההורדה', "The program won't work without it. Run the file after the download"] })
        + this.infoCard(['אין אינטרנט במחשב הזה?', 'No internet on this computer?'], [`הורד את הקובץ במחשב אחר מהכתובת \u2066${OFFLINE_WEBVIEW2}\u2069`, `Download the file on another computer from ${OFFLINE_WEBVIEW2}`]), close());
    }
    const titles = { apply: s.fromManage ? ['השינויים נשמרו', 'The changes were saved'] : s.updating ? ['העדכון הושלם', 'The update is complete'] : ['ההתקנה הושלמה', 'Setup is complete'], repair: ['התיקון הושלם', 'The repair is complete'], remove: ['פרוייקט כלי קודש הוסר', 'The Klei Kodesh Project was removed'] };
    const open = s.launch.map((id) => this.pressCard('launch', id === 'addin' ? ['פתח את וורד', 'Open Word'] : id === 'calendar' ? ['פתח את לוח השנה', 'Open the calendar']
      : [0, 1].map((n) => ['פתח את ', 'Open '][n] + [...PRODUCTS, CALENDAR].find((p) => p.id === id).title[n]), { icon: id })).join('');
    return this.page(titles[s.action], open, (s.fromManage && s.action !== 'remove' ? this.button(['הקודם', 'Back'], 'manage') : '')
      + (s.updating ? this.button(['מה חדש', "What's new"], 'open:whatsNew') : '') + close());
  }

  /** Opened from Windows's list of installed programs. */
  manage() {
    return this.page(['שינוי ההתקנה', 'Change the installation'], this.pressCard('open:parts', PARTS, { opens: true }) + this.pressCard('open:options', OPTIONS, { opens: true })
      + this.pressCard('run:repair', ['תיקון ההתקנה', 'Repair the installation']) + this.pressCard('open:remove', REMOVE, { opens: true }),
    this.button(['שמור שינויים', 'Save changes'], 'install', { primary: true, on: this.changed }) + this.button(['ביטול', 'Cancel'], 'quit'));
  }
  get changed() {
    const { s } = this;
    return s.products.some((p) => p.selected !== p.installed) || s.calendar !== s.calendarInstalled || Object.keys(s.saved).some((k) => String(s[k]) !== String(s.saved[k]));
  }
  remove() {
    const { s } = this;
    return this.page(REMOVE, this.infoCard(['כל הרכיבים יוסרו מהמחשב', 'All the parts will be removed from this computer'],
      s.oldWindows ? ['התוכנה דורשת Windows 10 ומעלה, ולכן אפשר רק להסיר אותה', 'The program requires Windows 10 or later, so it can only be removed'] : '')
      + EXTERNAL.map((e, i) => (i in s.external ? this.tickCard(`list:external:${i}`, s.external[i], [`מחק גם את ${e.title[0]}`, `Also delete: ${e.title[1]}`], { caption: `\u2066${e.path}\u2069` }) : '')).join(''),
    this.button(['הסר', 'Remove'], 'run:remove', { primary: true }) + this.button(['ביטול', 'Cancel'], s.oldWindows ? 'quit' : 'back'));
  }

  // ── Drawing ──

  render() {
    const { el, look } = this;
    const focus = el.contains(document.activeElement) && document.activeElement.dataset.act;
    const tops = [...el.querySelectorAll('.view')].map((v) => v.scrollTop);
    const samePage = this.drawn === this.s.page;
    this.drawn = this.s.page;
    el.className = `fluent ${look.dark ? 'dark' : ''}`;
    el.dir = look.en ? 'ltr' : 'rtl';
    el.innerHTML = `<div class="titlebar"><img src="/installer/assets/kleikodesh.ico" alt=""><div class="name t">${esc(this.tr(['התקנת פרוייקט כלי קודש ', 'Klei Kodesh Project Setup ']) + look.version)}</div>
      <i>&#xE921;</i><i class="off">&#xE922;</i><i>&#xE8BB;</i></div><div class="client">${this[this.s.page]()}</div>`;
    if (samePage) el.querySelectorAll('.view').forEach((view, i) => { view.scrollTop = tops[i]; });
    if (focus && samePage) el.querySelector(`.button[data-act="${focus}"], .check[data-act="${focus}"], .press[data-act="${focus}"]`)?.focus();
    this.onChange(this.s);
  }

  // ── What the buttons do ──

  act(name, a, b) {
    const { s } = this;
    const go = (page) => { s.page = page; };
    switch (name) {
      case 'lang': this.look.en = !this.look.en; break;
      case 'theme': this.look.dark = !this.look.dark; break;
      case 'copyEmail':
        navigator.clipboard?.writeText(EMAIL).catch(() => {});
        s.copied = true;
        setTimeout(() => { s.copied = false; this.render(); }, 1500);
        break;
      case 'product': s.products[a].selected = !s.products[a].selected; break;
      case 'toggle': s[a] = !s[a]; break;
      case 'list': s[a][b] = !s[a][b]; break;
      case 'allSites': s.sites = s.sites.map(() => !s.sites.every(Boolean)); break;
      case 'open':
        s.trail.push(s.page);
        go(a);
        break;
      case 'step': {
        const steps = this.steps();
        const to = steps[steps.indexOf(s.page) + Number(a)];
        if (!to) this.saveOptions(); // the last page's button sets everything that was chosen
        go(to || 'done');
        break;
      }
      case 'back': go(s.trail.pop() || 'welcome'); break;
      case 'manage': go('manage'); break;
      case 'library':
        if (a === 'file') return this.pickLibrary();
        s.library = a;
        if (a !== 'download') return this.leaveLibrary();
        break;
      case 'checkDownloads':
        s.unreachable = false;
        Downloads.read(true);
        break;
      case 'install':
        if (s.clean && this.selected('kitvei')) return this.act('open', 'cleanIndexes');
        return this.run('apply');
      case 'run': return this.run(a);
      case 'retry': return this.run(s.action);
      case 'answer': {
        s.question = '';
        if (a === 'no') return this.finish({ cancelled: true });
        this.render();
        return this.play?.();
      }
      case 'quit': this.runTimer && clearTimeout(this.runTimer); this.closed?.(); return undefined;
      default: return undefined; // 'launch': nothing to open here
    }
    return this.render();
  }

  /** Plays a run: the engine's own steps (src/install/mod.rs), at a made-up speed. */
  run(action) {
    const { s, look } = this;
    if (s.page !== 'done') s.fromManage = s.page === 'manage' || s.trail.includes('manage');
    const stop = ['עוצר את שירות כתבי הקודש', 'Stopping the Kitvei Hakodesh service'];
    const copy = ['מעתיק קבצים', 'Copying files'];
    const steps = action === 'remove'
      ? [[stop, 0], [['מסיר את הרישומים', 'Removing registrations'], 0.3], [['מוחק קבצים', 'Deleting files'], 0.6], [null, 1]]
      : [
        [['בודק רכיבים נדרשים', 'Checking requirements'], 0], ...(s.clean && action === 'apply' ? [[['מסיר את ההתקנה הקודמת', 'Removing the previous install'], 0.1]] : []),
        [stop, 0.1], [copy, 0.1], [copy, 0.25], [copy, 0.4], [copy, 0.55], [copy, 0.7], [['רושם את הרכיבים', 'Registering'], 0.75],
        ...(this.selected('kitvei') ? [[['מתקין את שירות כתבי הקודש', 'Installing the Kitvei Hakodesh service'], 0.85]] : []), [['מסיים', 'Finishing'], 0.85], [null, 1],
      ];
    Object.assign(s, { action, page: 'progress', progress: 0, step: ['', ''], question: '', failed: false, cancelled: false, trail: [] });
    let i = 0;
    this.play = () => {
      const [text, at] = steps[i++];
      if (text) s.step = text;
      s.progress = at;
      if (i === 1 && REQUIRED[look.outcome] && action !== 'remove' && !s.asked) {
        // Checked first of all; Continue checks again.
        i = 0;
        Object.assign(s, { question: look.outcome, asked: true });
        return this.render();
      }
      if (i === 2 && ['close', 'hidden'].includes(look.outcome) && !s.asked) {
        Object.assign(s, { question: look.outcome, asked: true });
        return this.render();
      }
      if (look.outcome === 'fail' && s.progress >= 0.4) return this.finish({ failed: true });
      this.render();
      this.runTimer = setTimeout(() => (i < steps.length ? this.play() : this.finish()), 450);
      return undefined;
    };
    s.asked = false;
    clearTimeout(this.runTimer);
    this.play();
  }
  saveOptions() { this.s.saved = Object.fromEntries(Object.keys(this.s.saved).map((k) => [k, this.s[k]])); }
  finish({ failed = false, cancelled = false } = {}) {
    const { s, look } = this;
    clearTimeout(this.runTimer);
    const well = !failed && !cancelled;
    if (well && s.action === 'apply') {
      s.products.forEach((p) => { p.installed = p.selected; });
      s.calendarInstalled = s.calendar;
      // After a first install the options are still to come: they are set by the last page's button.
      if (!s.first) this.saveOptions();
    }
    const have = [...s.products.filter((p) => p.installed).map((p) => p.id), ...(s.calendarInstalled ? ['calendar'] : [])];
    Object.assign(s, {
      // After a first install its library and options come before the last screen.
      page: well && s.first ? this.steps()[0] : 'done', failed, cancelled, launch: s.action === 'remove' ? [] : have,
      webview2: well && s.action !== 'remove' && look.outcome === 'webview2' && (have.includes('kitvei') || have.includes('addin')),
    });
    this.render();
  }
}

/** The icons that take the text's colour; filled by workbench.js from the installer's own files. */
const ICONS = {};
