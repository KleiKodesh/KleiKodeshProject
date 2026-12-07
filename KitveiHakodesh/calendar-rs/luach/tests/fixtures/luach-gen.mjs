// Writes what the app's calendar widget shows for each day, from hebcal itself: the reference
// luach/tests/parity.rs checks the Rust port against.
//   MODE=small (default): every day of 5787, plus every 211th day of 1800-2400 (committed fixture)
//   MODE=full SHARD=0..5: every day of one century, 1800-2400 (GitHub Actions)
// OUT = output file. The logic below copies the widget's (vue-frontend/src/features/hebrew-calendar:
// useWeeklyView.ts buildWeek, MonthlyView.vue, isShownModernHoliday.ts, the label helpers), without
// the times, and hebrewCalendarLearning.ts getDailyLearning; with one fix: on Yom Kippur Katan the day's name is shown, not the fast's end time.
import { writeFileSync } from 'node:fs'
import { HDate, HebrewCalendar, Location, flags, Event, gematriya } from '@hebcal/core'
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

const LOCATIONS = { true: Location.lookup('Jerusalem'), false: Location.lookup('New York') }

function weekDay(hd, dayEvents) {
  const d = { holidays: [], parasha: null, candles: false, havdalah: false, omer: null, chanukahCandles: null,
    shabbatMevarchim: null, molad: null, yomKippurKatan: null, fastStart: null, fastEnd: null }
  for (const e of dayEvents) {
    if (!isShownEvent(e)) continue
    const f = e.getFlags()
    if (f & flags.PARSHA_HASHAVUA) d.parasha = strip(e.render('he')).replace(/^פרשת\s+/, '')
    else if (f & flags.LIGHT_CANDLES) d.candles = true
    else if (f & flags.YOM_TOV_ENDS || f & flags.LIGHT_CANDLES_TZEIS) d.havdalah = true
    else if (f & flags.OMER_COUNT) d.omer = strip(e.render('he'))
    else if (f & flags.CHANUKAH_CANDLES) d.chanukahCandles = strip(e.render('he'))
    else if (f & flags.SHABBAT_MEVARCHIM) d.shabbatMevarchim = strip(e.render('he'))
    else if (f & flags.MOLAD) d.molad = strip(e.render('he'))
    else if (f & flags.YOM_KIPPUR_KATAN) {
      // The fix: hebcal's fast start / end events of the day also carry this flag.
      if (e.getDesc() !== 'Fast begins' && e.getDesc() !== 'Fast ends') d.yomKippurKatan = strip(e.render('he'))
    } else if (f & flags.MINOR_FAST || f & flags.MAJOR_FAST) {
      const desc = e.getDesc()
      if (desc === 'Fast begins' || desc === 'Fast ends') {
        const edge = desc === 'Fast ends' ? 'end' : f & flags.MAJOR_FAST ? 'majorStart' : 'minorStart'
        const fast = [strip(e.renderBrief('he')), edge]
        if (edge === 'end') d.fastEnd = fast
        else d.fastStart = fast
      } else d.holidays.push(strip(e.render('he')))
    } else if (f & (flags.CHAG | flags.MINOR_FAST | flags.MAJOR_FAST | flags.ROSH_CHODESH | flags.SPECIAL_SHABBAT | flags.MODERN_HOLIDAY | flags.CHOL_HAMOED | flags.MINOR_HOLIDAY)) {
      d.holidays.push(strip(e.render('he')))
    }
  }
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
        out.push({ abs, il, week: weekDay(hd, week.get(abs) ?? []), month: monthCell(month.get(abs) ?? []),
          dayGem: dayGem(hd), yearGem: yearGem(hd), learning: il ? getDailyLearning(hd) : undefined })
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
