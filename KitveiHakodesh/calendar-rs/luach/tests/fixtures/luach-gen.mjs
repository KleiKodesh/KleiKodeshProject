// Writes what the app's calendar widget shows for each day, from hebcal itself: the reference
// luach/tests/parity.rs checks the Rust port against.
//   MODE=small (default): every day of 5787, plus every 211th day of 1800-2400 (committed fixture)
//   MODE=full SHARD=0..5: every day of one century, 1800-2400 (GitHub Actions)
// OUT = output file. The logic below copies the widget's (vue-frontend/src/features/hebrew-calendar:
// useWeeklyView.ts buildWeek, MonthlyView.vue, isShownModernHoliday.ts, the label helpers), without
// the times, and hebrewCalendarLearning.ts getDailyLearning, and the fast days of fastTimes.ts fastEdges:
// unlike hebcal, a fast on a Friday has its end too.
import { writeFileSync } from 'node:fs'
import { HDate, HebrewCalendar, Location, flags, Event, gematriya, getSedra, Locale } from '@hebcal/core'
import * as learning from '@hebcal/learning'
import {
  DafYomi, MishnaYomiIndex, NachYomiIndex, NachYomiEvent, YerushalmiYomiEvent, yerushalmiYomi, vilna,
  DailyRambamEvent, dailyRambam1, DailyRambam3Event, dailyRambam3, KitzurShulchanAruchEvent, kitzurShulchanAruch,
  ChofetzChaimEvent, chofetzChaim, PsalmsEvent, dailyPsalms, PerekYomiEvent, perekYomi, DirshuAmudYomiEvent,
} from '@hebcal/learning'

const MODE = process.env.MODE || 'small'
const SHARD = Number(process.env.SHARD || 0)
const OUT = process.env.OUT || new URL('./luach-reference.json', import.meta.url)

const SHOWN_MODERN_HOLIDAYS = new Set(['Yom HaShoah', 'Yom HaZikaron', "Yom HaAtzma'ut", 'Yom Yerushalayim'])
const isShownEvent = (e) => !(e.getFlags() & flags.MODERN_HOLIDAY) || SHOWN_MODERN_HOLIDAYS.has(e.basename())
const strip = (s) => s.replace(/[֑-ֽֿ-ׇ]/g, '')
const dayGem = (hd) => (hd.renderGematriya().split(' ')[0] ?? String(hd.getDate())).replace(/[׳״]/g, '')
const yearGem = (hd) => hd.renderGematriya().split(' ').pop()
const FAST_ENDS = strip(new Event(new HDate(), 'Fast ends', flags.MINOR_FAST).renderBrief('he'))
const YK_FAST_BEGINS = strip(new Event(new HDate(), 'Fast begins', flags.MAJOR_FAST).render('he'))

// ── hebrewCalendarLearning.ts (copied; errors give null, as there) ──────────────
const TRACTATE_HE = {
  Berakhot: 'ברכות', Peah: 'פאה', Demai: 'דמאי', Kilayim: 'כלאים', Sheviit: 'שביעית', Terumot: 'תרומות',
  Maasrot: 'מעשרות', 'Maaser Sheni': 'מעשר שני', Challah: 'חלה', Orlah: 'ערלה', Bikkurim: 'ביכורים', Shabbat: 'שבת',
  Eruvin: 'עירובין', Pesachim: 'פסחים', Shekalim: 'שקלים', Yoma: 'יומא', Sukkah: 'סוכה', Beitzah: 'ביצה',
  'Rosh Hashanah': 'ראש השנה', Taanit: 'תענית', Megillah: 'מגילה', 'Moed Katan': 'מועד קטן', Chagigah: 'חגיגה',
  Yevamot: 'יבמות', Ketubot: 'כתובות', Nedarim: 'נדרים', Nazir: 'נזיר', Sotah: 'סוטה', Gittin: 'גיטין',
  Kiddushin: 'קידושין', 'Bava Kamma': 'בבא קמא', 'Bava Metzia': 'בבא מציעא', 'Bava Batra': 'בבא בתרא',
  Sanhedrin: 'סנהדרין', Makkot: 'מכות', Shevuot: 'שבועות', Eduyot: 'עדויות', 'Avodah Zarah': 'עבודה זרה',
  Avot: 'אבות', Horayot: 'הוריות', Zevachim: 'זבחים', Menachot: 'מנחות', Chullin: 'חולין', Bekhorot: 'בכורות',
  Arakhin: 'ערכין', Temurah: 'תמורה', Keritot: 'כריתות', Meilah: 'מעילה', Tamid: 'תמיד', Middot: 'מידות',
  Kinnim: 'קינים', Kelim: 'כלים', Oholot: 'אהלות', Negaim: 'נגעים', Parah: 'פרה', Tahorot: 'טהרות',
  Mikvaot: 'מקוואות', Niddah: 'נידה', Makhshirin: 'מכשירין', Zavim: 'זבים', 'Tevul Yom': 'טבול יום',
  Yadayim: 'ידיים', Oktzin: 'עוקצין',
}
const stripNiqqud = (s) => s.replace(/[֑-ֽֿ-ׇ]/g, '')
const stripGeresh = (s) => s.replace(/[׳״]/g, '')
const clean = (s) => stripGeresh(stripNiqqud(s))
const numToHe = (n) => { try { return gematriya(n).replace(/[׳״]/g, '') } catch { return String(n) } }
const convertVerseHe = (v) => v.replace(/\d+/g, (m) => numToHe(parseInt(m)))
const numsToGem = (s) => clean(s).replace(/\d+/g, (m) => numToHe(parseInt(m)))
function formatMishnaYomi(entry) {
  if (!entry.length) return ''
  const tractate = TRACTATE_HE[entry[0].k] ?? entry[0].k
  const verses = entry.map((e) => convertVerseHe(e.v))
  if (verses.length === 2) {
    const [ch1, v1] = verses[0].split(':')
    const [ch2, v2] = verses[1].split(':')
    if (ch1 === ch2) return `${tractate} ${ch1}:${v1}-${v2}`
    return `${tractate} ${verses.join(', ')}`
  }
  return `${tractate} ${verses[0]}`
}
const myIdx = new MishnaYomiIndex()
const nyIdx = new NachYomiIndex()
const tryOr = (f) => { try { return f() } catch { return null } }
function getDailyLearning(hd) {
  return {
    dafYomi: tryOr(() => clean(new DafYomi(hd).render('he'))),
    mishnaYomi: tryOr(() => formatMishnaYomi(myIdx.lookup(hd))),
    nachYomi: tryOr(() => clean(new NachYomiEvent(hd, nyIdx.lookup(hd)).render('he'))),
    yerushalmiVilna: tryOr(() => { const r = yerushalmiYomi(hd, vilna); return r ? clean(new YerushalmiYomiEvent(hd, r).renderBrief('he')) : null }),
    rambam1: tryOr(() => clean(new DailyRambamEvent(hd, dailyRambam1(hd)).render('he'))),
    rambam3: tryOr(() => numsToGem(new DailyRambam3Event(hd, dailyRambam3(hd)).render('he'))),
    kitzurShulchanAruch: tryOr(() => { const r = kitzurShulchanAruch(hd); return r ? clean(new KitzurShulchanAruchEvent(hd, r).renderBrief('he')) : null }),
    chofetzChaim: tryOr(() => numsToGem(new ChofetzChaimEvent(hd, chofetzChaim(hd)).renderBrief('he'))),
    psalms: tryOr(() => numsToGem(new PsalmsEvent(hd, dailyPsalms(hd)).render('he'))),
    perekYomi: tryOr(() => clean(new PerekYomiEvent(hd, perekYomi(hd)).render('he'))),
    dirshuAmudYomi: tryOr(() => clean(new DirshuAmudYomiEvent(hd).renderBrief('he'))),
  }
}

// The app's daily-learning list (features/home/homeDailyLearningItems.ts, labels from
// i18n/locales/he/home.json "daily"): what the calendar shows and writes to the learning log.
// Copied without the book targets; a builder that throws or returns null gives no item.
const HOME_LABEL = {
  parsha: 'פרשת השבוע', nach: 'נ"ך יומי', tehillim: 'תהילים יומי', mishnaYomit: 'משנה יומית', perekYomi: 'פרק יומי',
  avot: 'פרקי אבות', dafYomi: 'דף יומי', dafWeekly: 'דף שבועי', amudYomi: 'עמוד יומי', yerushalmi: 'ירושלמי יומי',
  chofetzChaim: 'חפץ חיים', shmirasHalashon: 'שמירת הלשון', kitzur: 'קיצור שולחן ערוך', rambam1: 'רמב"ם פרק אחד',
  rambam3: 'רמב"ם שלושה פרקים',
}
const heading = (t) => t.replace(/־/g, ' ').replace(/[֑-ֽֿ-ׇ]/g, '').replace(/[׳״'"]/g, '').replace(/\s+/g, ' ').trim()
function parseDafYomiString(dafYomi) {
  const dafIndex = dafYomi.lastIndexOf('דף')
  if (dafIndex === -1) return null
  const tractate = dafYomi.slice(0, dafIndex).trim()
  const dafLetters = dafYomi.slice(dafIndex + 2).trim().replace(/[.:׃]+$/, '').trim()
  return tractate && dafLetters ? { tractate, dafLetters } : null
}
const SHL_GATE = { Hakdamah: 'הקדמה', 'Shar Hazechira': 'שער הזכירה', 'Shar Hatvuna': 'שער התבונה', 'Shar Hatorah': 'שער התורה', 'Chasimas Hasefer': 'חתימת הספר' }
const CC_SECTION = { HilchosLH: 'הלכות לשון הרע', HilchosRechilus: 'הלכות רכילות' }
function homeItems(hebrewDate) {
  const toLetters = (value) => heading(gematriya(value))
  const items = []
  const add = (key, build) => { try { const r = build(); if (r) items.push({ key, label: r[0], location: r[1] }) } catch {} }
  add('weekly-parsha', () => {
    const sedra = getSedra(hebrewDate.getFullYear(), true).lookup(hebrewDate)
    const parshaNumber = Array.isArray(sedra.num) ? sedra.num[0] : sedra.num
    if (sedra.chag || !sedra.parsha[0] || !parshaNumber) return null
    return [HOME_LABEL.parsha, sedra.parsha.map((name) => heading(Locale.gettext(name, 'he'))).join('-')]
  })
  add('nach-yomi', () => {
    const reading = new learning.NachYomiIndex().lookup(hebrewDate)
    const rendered = heading(new learning.NachYomiEvent(hebrewDate, reading).render('he'))
    const lastSpace = rendered.lastIndexOf(' ')
    if (lastSpace <= 0) return null
    return [HOME_LABEL.nach, `${rendered.slice(0, lastSpace)} ${toLetters(reading.v)}`]
  })
  add('daily-psalms', () => {
    const [a, b] = learning.dailyPsalms(hebrewDate)
    return [HOME_LABEL.tehillim, `תהילים ${toLetters(a)}-${toLetters(b)}`]
  })
  add('mishnah-yomit', () => {
    const first = new learning.MishnaYomiIndex().lookup(hebrewDate)[0]
    if (!first) return null
    const tractate = TRACTATE_HE[first.k] ?? first.k
    const [chapter, mishnah] = first.v.split(':').map((part) => parseInt(part, 10))
    if (!chapter) return null
    return [HOME_LABEL.mishnaYomit, `${tractate} ${toLetters(chapter)}${mishnah ? `:${toLetters(mishnah)}` : ''}`]
  })
  add('perek-yomi', () => {
    const reading = learning.perekYomi(hebrewDate)
    return [HOME_LABEL.perekYomi, `${TRACTATE_HE[reading.k] ?? reading.k} ${toLetters(reading.v)}`]
  })
  add('pirkei-avot', () => {
    const chapters = learning.pirkeiAvot(hebrewDate, false)
    if (!chapters?.length) return null
    return [HOME_LABEL.avot, `פרקי אבות ${chapters.map(toLetters).join('-')}`]
  })
  add('daf-yomi', () => {
    const dafText = heading(new learning.DafYomi(hebrewDate).render('he'))
    return parseDafYomiString(dafText) ? [HOME_LABEL.dafYomi, dafText] : null
  })
  add('daf-weekly', () => {
    const dafText = heading(learning.dafWeekly(hebrewDate).render('he'))
    return parseDafYomiString(dafText) ? [HOME_LABEL.dafWeekly, dafText] : null
  })
  add('amud-yomi', () => {
    const rendered = heading(new learning.DirshuAmudYomiEvent(hebrewDate).render('he'))
    const hebrewPart = rendered.slice(rendered.indexOf(':') + 1).trim()
    return /^(.+?) דף (\S+)(?: ע(א|ב))?$/.exec(hebrewPart) ? [HOME_LABEL.amudYomi, hebrewPart] : null
  })
  add('yerushalmi-yomi', () => {
    const reading = learning.yerushalmiYomi(hebrewDate, learning.vilna)
    if (!reading) return null
    return [HOME_LABEL.yerushalmi, `${TRACTATE_HE[reading.name] ?? reading.name} דף ${toLetters(reading.blatt)}`]
  })
  const rambam = (label, readings) => {
    if (!readings[0]) return null
    const toPerekText = (perek) => (typeof perek === 'number' ? toLetters(perek) : String(perek))
    return [label, readings.reduce((groups, reading) => {
      const name = heading(Locale.gettext(reading.name, 'he'))
      const perek = toPerekText(reading.perek)
      const last = groups[groups.length - 1]
      if (last?.name === name) { if (!last.perakim.includes(perek)) last.perakim.push(perek) }
      else groups.push({ name, perakim: [perek] })
      return groups
    }, []).map((g) => `${g.name} ${g.perakim.join(' ')}`).join(', ')]
  }
  add('rambam-1', () => rambam(HOME_LABEL.rambam1, [learning.dailyRambam1(hebrewDate)]))
  add('rambam-3', () => rambam(HOME_LABEL.rambam3, learning.dailyRambam3(hebrewDate)))
  add('chofetz-chaim', () => {
    const reading = learning.chofetzChaim(hebrewDate)
    const section = CC_SECTION[reading.k]
    const [klal = NaN] = String(reading.b ?? '').split('.').map((part) => parseInt(part, 10))
    const klalLetters = klal > 0 ? toLetters(klal) : null
    return [HOME_LABEL.chofetzChaim, section && klalLetters ? `${section} כלל ${klalLetters}` : `חפץ חיים ${reading.b}-${reading.e}`]
  })
  add('shemirat-halashon', () => {
    const reading = learning.shemiratHaLashon(hebrewDate)
    if (!reading) return null
    const chapter = Math.floor(Number(reading.b))
    const chapterLetters = chapter > 0 ? toLetters(chapter) : null
    const gate = SHL_GATE[reading.k]
    return [HOME_LABEL.shmirasHalashon, [`חלק ${toLetters(reading.bk)}`, gate, chapterLetters && gate !== 'הקדמה' ? `פרק ${chapterLetters}` : null].filter(Boolean).join(' ')]
  })
  add('kitzur-shulchan-aruch', () => {
    const reading = learning.kitzurShulchanAruch(hebrewDate)
    if (!reading) return null
    return [HOME_LABEL.kitzur, heading(new learning.KitzurShulchanAruchEvent(hebrewDate, reading).renderBrief('he'))]
  })
  return items
}

const LOCATIONS = { true: Location.lookup('Jerusalem'), false: Location.lookup('New York') }

// shabbatEnd.ts isHoly / holyDayEdges.
function isHoly(hd, il) {
  return hd.getDay() === 6 || (HebrewCalendar.getHolidaysOnDate(hd, il) ?? []).some((e) => (e.getFlags() & flags.CHAG) !== 0)
}
function holyDayEdges(hd, il) {
  const today = isHoly(hd, il)
  const tonight = isHoly(hd.next(), il)
  const day = hd.getDay()
  return { candles: !tonight ? null : today && day !== 5 ? 'afterNightfall' : 'beforeSunset', ends: today && (!tonight || day === 6) }
}

function weekDay(hd, dayEvents, il) {
  const d = { holidays: [], parasha: null, ...holyDayEdges(hd, il), omer: null, chanukahCandles: null,
    shabbatMevarchim: null, molad: null, yomKippurKatan: null, fastStart: null, fastEnd: null }
  for (const e of dayEvents) {
    if (!isShownEvent(e) || e.getDesc() === 'Candle lighting' || e.getDesc() === 'Havdalah') continue
    const f = e.getFlags()
    if (f & flags.PARSHA_HASHAVUA) d.parasha = strip(e.render('he')).replace(/^פרשת\s+/, '')
    else if (f & flags.OMER_COUNT) d.omer = strip(e.render('he'))
    else if (f & flags.CHANUKAH_CANDLES) d.chanukahCandles = strip(e.render('he'))
    else if (f & flags.SHABBAT_MEVARCHIM) d.shabbatMevarchim = strip(e.render('he'))
    else if (f & flags.MOLAD) d.molad = strip(e.render('he'))
    else if (f & flags.YOM_KIPPUR_KATAN) {
      // hebcal's fast start / end events of the day also carry this flag.
      if (e.getDesc() !== 'Fast begins' && e.getDesc() !== 'Fast ends') d.yomKippurKatan = strip(e.render('he'))
    } else if (f & flags.MINOR_FAST || f & flags.MAJOR_FAST) {
      const desc = e.getDesc()
      if (desc === 'Fast begins' || desc === 'Fast ends') {
        const edge = desc === 'Fast ends' ? 'end' : f & flags.MAJOR_FAST ? 'majorStart' : 'minorStart'
        const fast = [strip(e.renderBrief('he')), edge]
        if (edge === 'end') d.fastEnd = fast
        else d.fastStart = fast
      } else d.holidays.push(strip(e.render('he')))
    } else if (f & (flags.CHAG | flags.MINOR_FAST | flags.MAJOR_FAST | flags.ROSH_CHODESH | flags.SPECIAL_SHABBAT | flags.MODERN_HOLIDAY | flags.CHOL_HAMOED | flags.MINOR_HOLIDAY | flags.LIGHT_CANDLES)) {
      d.holidays.push(strip(e.render('he')))
    }
  }
  if (d.fastStart?.[1] === 'minorStart' && hd.getDay() === 5 && hd.getMonth() !== 1) d.fastEnd = [FAST_ENDS, 'end']
  if (hd.getMonth() === 7 && hd.getDate() === 9) d.fastStart = [YK_FAST_BEGINS, 'majorStart']
  return d
}

function monthCell(dayEvents) {
  const c = { holidays: [], parasha: null }
  for (const e of dayEvents) {
    if (!isShownEvent(e)) continue
    const f = e.getFlags()
    if (f & flags.PARSHA_HASHAVUA) c.parasha = strip(e.render('he')).replace(/^פרשת\s+/, '')
    else if (f & (flags.CHAG | flags.MINOR_FAST | flags.MAJOR_FAST | flags.ROSH_CHODESH | flags.SPECIAL_SHABBAT | flags.MODERN_HOLIDAY | flags.CHOL_HAMOED | flags.MINOR_HOLIDAY | flags.CHANUKAH_CANDLES)) {
      c.holidays.push(strip(e.render('he')))
    }
  }
  return c
}

const byAbs = (events) => {
  const m = new Map()
  for (const e of events) {
    const k = e.getDate().abs()
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(e)
  }
  return m
}

/** Every day from abs `a` to `b` (inclusive), keeping those `keep` accepts. */
function days(a, b, keep, out) {
  for (let start = a; start <= b; start += 400) {
    const end = Math.min(b, start + 399)
    const range = { start: new HDate(start), end: new HDate(end) }
    for (const il of [true, false]) {
      const week = byAbs(HebrewCalendar.calendar({ ...range, sedrot: true, candlelighting: true, location: LOCATIONS[il], il,
        omer: true, shabbatMevarchim: true, molad: true, yomKippurKatan: true }))
      const month = byAbs(HebrewCalendar.calendar({ ...range, sedrot: true, il }))
      for (let abs = start; abs <= end; abs++) {
        if (!keep(abs)) continue
        const hd = new HDate(abs)
        out.push({ abs, il, week: weekDay(hd, week.get(abs) ?? [], il), month: monthCell(month.get(abs) ?? []),
          dayGem: dayGem(hd), yearGem: yearGem(hd), learning: il ? getDailyLearning(hd) : undefined, items: il ? homeItems(hd) : undefined })
      }
    }
  }
}

const absOf = (y, m, d) => new HDate(new Date(y, m - 1, d)).abs()
const out = []
if (MODE === 'small') {
  const a = new HDate(1, 7, 5787).abs()
  const b = new HDate(1, 7, 5788).abs() - 1
  days(a, b, () => true, out)
  days(absOf(1800, 1, 1), absOf(2400, 12, 31), (abs) => abs % 211 === 0 && (abs < a || abs > b), out)
} else {
  const y0 = 1800 + SHARD * 100
  days(absOf(y0, 1, 1), absOf(y0 + 99, 12, 31), () => true, out)
}
writeFileSync(OUT, JSON.stringify({ hebcal: '6.1.0', mode: MODE, shard: SHARD, days: out }))
console.log(out.length, 'days ->', String(OUT))
