// The strip above the installer: which screen, language, theme and size; and the live updates.
(async () => {
  const $ = (id) => document.getElementById(id);
  const KEY = 'installer-mockup';
  const json = (url) => fetch(url).then((r) => r.json());
  const [sites, notes, ...icons] = await Promise.all([
    json('/data/sites.json'), json('/data/notes.json'), ...['moon', 'sun', 'addin'].map((n) => fetch(`/installer/images/${n}.svg`).then((r) => r.text())),
  ]);
  [ICONS.moon, ICONS.sun, ICONS.addin] = icons;
  const listed = sites.filter((s) => !s.AllowedUrls);

  const fill = (select, items) => { select.innerHTML = Object.entries(items).map(([v, t]) => `<option value="${v}">${t}</option>`).join(''); };
  fill($('scene'), { all: 'All screens', ...SCENES });
  fill($('outcome'), OUTCOMES);

  // An address such as #scene=options&lang=en&theme=dark opens that screen; a live update puts back what was open.
  const kept = JSON.parse(sessionStorage.getItem(KEY) || '{}');
  const look = { scene: 'welcome', lang: 'he', theme: 'system', zoom: '1', outcome: 'ok', ...kept.look, ...Object.fromEntries(new URLSearchParams(location.hash.slice(1))) };
  if (look.scene !== 'all' && !SCENES[look.scene]) look.scene = 'welcome'; // a screen that is no longer there
  let state = kept.look && kept.look.scene === look.scene ? kept.state : null;
  // What was kept by an older version of screens.js may lack something the screens need now: then the screen starts afresh.
  if (state && Object.keys(sceneState('welcome', listed)).some((key) => !(key in state))) state = null;
  let windows = [];
  // The installer opens in Windows's own light or dark mode and follows it, until its moon button is pressed.
  const system = matchMedia('(prefers-color-scheme: dark)');
  const dark = () => (look.theme === 'system' ? system.matches : look.theme === 'dark');
  system.addEventListener('change', () => { if (look.theme === 'system') show(false); });

  const keep = () => {
    sessionStorage.setItem(KEY, JSON.stringify({ look, state }));
    history.replaceState(null, '', `#${new URLSearchParams({ scene: look.scene, lang: look.lang, theme: look.theme })}`);
  };
  const open = (scene) => {
    const all = look.scene === 'all';
    const w = new InstallerWindow({ en: look.lang === 'en', dark: dark(), outcome: look.outcome, version: '11.2.0', sites: listed, notes },
      (!all && state) || sceneState(scene, listed), (s) => { if (!all) { state = s; keep(); } });
    w.closed = () => show(true);
    const figure = document.createElement('figure');
    figure.style.zoom = look.zoom;
    if (all) figure.innerHTML = `<figcaption>${SCENES[scene]}</figcaption>`;
    figure.dataset.scene = scene;
    figure.append(w.el);
    $('stage').append(figure);
    // The window's own buttons change the language and theme too: the strip follows.
    w.el.addEventListener('click', () => {
      if (all) return;
      look.lang = w.look.en ? 'en' : 'he';
      if (w.look.dark !== dark()) look.theme = w.look.dark ? 'dark' : 'light';
      sync();
      keep();
    });
    return w;
  };
  const sync = () => { for (const k of ['scene', 'lang', 'theme', 'zoom', 'outcome']) $(k).value = look[k]; };
  const show = (fresh) => {
    windows.forEach((w) => w.dispose());
    if (fresh) state = null;
    $('stage').replaceChildren();
    sync();
    windows = (look.scene === 'all' ? Object.keys(SCENES) : [look.scene]).map(open);
    keep();
  };

  for (const k of ['scene', 'lang', 'theme', 'zoom', 'outcome']) {
    $(k).onchange = () => { look[k] = $(k).value; show(k === 'scene'); };
  }
  $('restart').onclick = () => show(true);
  show(false);

  // Live updates: a style change is swapped in place; anything else loads the page again, on the same screen.
  const live = new EventSource('/events');
  live.onopen = () => { $('live').textContent = 'live'; $('live').className = ''; };
  live.onerror = () => { $('live').textContent = 'server stopped'; $('live').className = 'off'; };
  live.addEventListener('css', () => document.querySelectorAll('link[rel=stylesheet]').forEach((l) => { l.href = `${l.href.split('?')[0]}?${Date.now()}`; }));
  live.addEventListener('reload', () => location.reload());
})();
