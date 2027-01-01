// What can be downloaded now, and how big it is: read from the same place the app downloads from, never written here.
// The library is the newest stable release of Otzaria/SeforimLibrary (Core SeforimLibraryReleaseFeed).
const Downloads = {
  /** undefined: not known yet; null: cannot be reached; else { version, library }, the library's size in bytes. */
  now: undefined,
  reading: null,

  read(again = false) {
    if (again) { this.now = undefined; this.reading = null; }
    this.reading ??= this.ask().then((found) => { this.now = found; }, () => { this.now = null; });
    return this.reading;
  },

  async ask() {
    // GitHub answers 60 questions an hour: the live updates of this page would use them up, so an answer serves ten minutes.
    const kept = JSON.parse(localStorage.getItem('installer-mockup-downloads') || 'null');
    if (kept && Date.now() - kept.at < 600000) return kept.found;
    const answer = await fetch('https://api.github.com/repos/Otzaria/SeforimLibrary/releases?per_page=30', { signal: AbortSignal.timeout(10000) });
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
    const database = (r) => r.assets.filter((a) => /^seforim-schema\d+\.db\.zst(\.part-\d+)?$/.test(a.name));
    const release = (await answer.json()).find((r) => !r.prerelease && !r.draft && database(r).length);
    if (!release) throw new Error('no library release');
    const found = { version: release.tag_name.split('-')[0], library: database(release).reduce((total, file) => total + file.size, 0) };
    localStorage.setItem('installer-mockup-downloads', JSON.stringify({ at: Date.now(), found }));
    return found;
  },
};
