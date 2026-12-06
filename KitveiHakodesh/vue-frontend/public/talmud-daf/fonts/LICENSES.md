# The faces this app serves, and what licenses them

**THIS IS A COPY, AND THE APP'S IS THE ORIGINAL** --
`daf-stages-app/public/fonts/LICENSES.md` in the `talmud-bavli-project` tree.
The site paints the app's own reconstruction of the daf, so the two set the same
faces or they draw different dapim; this copy travels with the site because the
site is its own repository and has to stand alone.

**THIS FOLDER HOLDS SIX FILES: the three the site SETS and the three PFT files
it no longer does.** The set ones are `Vilna-Regular`, `Vilna-Bold` and
`Rashi-Regular`, the corrected faces described in the next section. The PFT trio
stays because it is the metrics the pour was measured against, and so the
control for any comparison.

The other alternatives the sections below weigh -- the Mekorot pair, and the
rejected Oy Vey cut -- live in the app's `public/fonts/` and are not duplicated
here, since nothing on the site loads them. A swap would copy across whichever
is wanted.

Checked 2026-09-10 and again 2026-09-17, by reading each font's own `name`
table rather than the page that offered it -- an aggregator's "free for
personal use" is not a licence, and the folder a font sits in is not evidence
either.

## WHAT THE SITE SETS TODAY: THE CORRECTED VILNA AND RASHI -- LICENCE UNRESOLVED

**The SITE sets `Vilna-Regular`, `Vilna-Bold` and `Rashi-Regular`** (the user's
instruction, 2026-09-17: "these fonts indeed look promising wire them up in the
demo website"). Supplied by the user as OTFs and converted here to woff2 with
`fontTools`, outlines untouched. They name themselves `VILNA מתוקן DP` and
`Rashi DP`, v1.00, March 2022, built with FontCreator 13.

**THE LICENCE IS OPEN, AND IS FLAGGED RATHER THAN SETTLED** (the user's call,
asked and answered the same day: commit, and record it as unresolved). The files
carry **no licence information at all** -- no name ID 13, no name ID 14, no
designer, no vendor. Name ID 0 reads:

```
Typeface © (your company). 2022. All Rights Reserved
```

which is FontCreator's own placeholder left unfilled, so it identifies nobody
and grants nothing. **That is the same gap the PFT faces have**, and the same
caution applies: settle it before the site is promoted beyond a demo.

**THEY CAME FROM `onlinewebfonts.com/search?q=vilna`** (the user, 2026-09-17,
"as far as i can tell"), and that is a reason for MORE care rather than less.
An aggregator's "free fonts" banner is not a licence -- it is the rule this file
opens with -- and that site is a repackager: the `BAWS Vilna Bold` taken from it
earlier the same day was a **Beit Alef commercial face**, complete with Itamar
Natan's name and a licence URL in its own name table, scrambled so it could not
be used. So the placeholder copyright here says nothing about whether these
outlines are anyone's to give away.

**THEY ARE PROBABLY NOT THE BEIT ALEF FACE, WHICH IS THE FIRST THING CHECKED.**
Compared glyph by glyph against that file's outlines (unscrambled, then scaled
to a common cap height), the median width difference is **3.5%**, where the same
face would sit near zero. So `VILNA מתוקן DP` is a different drawing, not a
renamed copy of the commercial one -- which removes the worst case but does not
supply a licence. The figure is close enough to the noise floor to be worth
re-checking with the IoU tool
(`font-from-the-print/compare-with-the-shipped-fonts.py`) if it ever matters.

**WHAT WOULD SETTLE IT** is identifying the original face by name, or asking
whoever supplied the folder. Until then the safe reading is that the licence is
UNKNOWN, not that it is free.

**THE APP HAS NOT MOVED, AND THE TWO ARE MEANT TO MATCH.** `daf-stages-app/src/
text-layer.css` still sets the PFT faces, so the site and the app now draw
different letterforms -- deliberate for now, since the instruction named the
site, but it is a divergence to close.

**THEY SET LIGHTER THAN THE PRINT.** Mean ink area per em^2 over the 27 letters,
against the PFT cut each replaces:

```
  PFT_vilna   0.110   ->   VILNA DP   0.067    (39% less ink, stem 43.5 -> 35.9)
  PFT_Rashi   0.106   ->   Rashi DP   0.072    (32% less ink, stem 48.8 -> 41.9)
```

That is the property that got Romm Vilna rejected on sight in an earlier round
-- it read pale on a daf. These were chosen by eye on a rendered daf all the
same, which is the only test that settles it.

**Rashi is declared at 400 only**, one cut having been supplied, so a `<b>` in a
commentary synthesises exactly as it did under PFT Rashi, which also shipped one
weight.

## THE PFT FACES -- STILL IN THIS FOLDER, NO LONGER SET BY THE SITE

They were swapped for the freely-licensed faces on 2026-09-17 and swapped back
the same day on the user's instruction; the corrected faces above replaced them
on the site later that day. **The app still sets them.** The section below on
their licensing stands in full -- **including the advice not to publish a build
that serves them.**

## THE FREELY-LICENSED FILES IN THIS FOLDER, AND WHAT THEY ARE FOR

| family | file | face | licence | verdict |
|---|---|---|---|---|
| — | `OyVeyLight-Regular.woff2` | OT OyVey Regular, **lightened** | `Fonts.otzar.io/license?font=oyvey` | **DEAD END, see below** |
| — | `OyVeyLight-Bold.woff2` | OT OyVey Bold, **lightened** | as above | **DEAD END** |
| `RashiOFL` 400 | `Mekorot-Rashi.woff2` | Mekorot Regular | OFL 1.1 | a real option, declared and unset |
| `RashiOFL` 700 | `Mekorot-Rashi-Bold.woff2` | Mekorot Bold | OFL 1.1 | as above |

**The Oy Vey pair was rejected on sight after being fitted to PFT as closely as
measurement allows** (the user, 2026-09-17). It is kept as the evidence for that
verdict and as the tool's worked example, NOT as a face waiting to be switched
on -- see "What was tried and is GONE".

**Mekorot is a different case and is still live.** It is the one properly
licensed RASHI face measured here that carries the full alphabet and the Hebrew
abbreviation marks, it was set for a few hours on 2026-09-17 with no complaint
against it, and it went back to the alias only because the Vilna half of the
swap failed. Pointing `RASHI_FONT_FAMILY`'s family at it remains one line.

**A swap, if one is ever made:** the `src` lines in `src/text-layer.css`, a
`Rashi` 700 face, the same in `demo-website/css/site.css`, and a matching row in
the `FACES` list in `src/export/run-the-export.ts`, which must agree with the
stylesheet face for face.

**Oy Vey carries a licence URL in name ID 14**, which is exactly what the PFT
files lacked, and **the user holds specific permission for this face**. It is
upem 1000 like every other face here, covers the alphabet with finals, geresh,
gershayim, and the period and colon the print sets as diamonds, and ships **two
real cuts** -- which is why it could replace a Vilna that the lemma and header
rules need a genuine 700 from.

### BOTH CUTS ARE LIGHTENED, AND THE PARAMETERS ARE SOLVED AGAINST PFT

**As drawn, Oy Vey was far too heavy** (the user, 2026-09-17: "the oy vey font
is too heavy", then "the bold is too bold and the spacing is too dense between
letters", then "keep working on all parameters till we get it as close to the
pft font as possible").

`font-from-the-print/lighten-a-face-to-match-the-print.py` is the tool, and it
SEARCHES rather than takes a number: it scores a candidate on three figures at
once against the PFT cut it is replacing, and reports what it chose.

```
                      stem     fill      ink
  PFT regular         44.04   88.79%   0.1100    <- the target
  OyVey regular       78.82   95.47%   0.1209    <- 1.8x the stroke, and crowded
  OyVeyLight regular  44.14   89.66%   0.0870    <- delta 17.5, width_back 0.25

  PFT bold            42.59   88.54%   0.1258    <- the target
  OyVey bold          69.82   95.72%   0.1251
  OyVeyLight bold     42.45   90.28%   0.0976    <- delta 13.0, width_back 0.05
```

**The three figures are all needed, and each was learned by getting it wrong:**

- **stem**, the median stroke. Fitting INK alone left the stems at 68 against
  44, because ink follows a letter's large shapes rather than its strokes -- the
  first attempt matched ink exactly and still read as a bold.
- **fill**, inked width over advance: the SPACING. Ignoring it is what made the
  second attempt dense, at 94.9% fill against PFT's 88.8%.
- **ink**, overall blackness.

**`ink` lands low (0.087 against 0.110) and that is a DESIGN difference, not a
miss.** Oy Vey's letterforms are more open than PFT's, so at a matched stroke
and a matched fill it carries less total ink. Forcing ink to match would put
the stems back where the complaint started.

**HOW THE LIGHTENING WORKS:** every contour is offset inward, then the glyph is
scaled back to its original HEIGHT while keeping most of the narrowing as side
bearing -- that `width_back` fraction is part of what buys the spacing back.

### The SPACING is a separate fit, and it took three tries

**Matching the fill was not enough** (the user's third report: "space between
letters is still too small"). Two things were wrong and neither shows in the
fill figure:

- **The bearings were split evenly, 24/24, where PFT splits them 9/45.** A
  Hebrew letter is read right to left, so the RIGHT bearing is the leading edge
  and is where the eye sees the gap. An even split halves the gap that shows
  while hiding the rest on the other side. `left_share` is taken from the
  reference directly -- 0.167 for the regular, 0.292 for the bold.
- **The advances were never widened, and Oy Vey's are ~3% narrower than PFT's.**
  The letters were always going to set tight however the ink was cut. The
  advances ARE scaled now, by one factor for the whole alphabet so the ratios
  between letters do not move.

```
                       adv     lsb    rsb    gap
  PFT regular         480.0    9.0   45.0   54.0
  OyVeyLight regular  480.0   11.0   55.0   66.0
  PFT bold            515.0   17.0   44.0   61.0
  OyVeyLight bold     449.0   18.0   44.0   62.0
```

**`FILL_RELIEF` is the knob to turn if it is still wrong**, and the only one:
1.0 puts the fill exactly on PFT's, and it ships at **0.97** because an exact
match still read tight -- Oy Vey's letterforms are wider and squarer, so the
same fill reads denser in them than in the print. The delta and `width_back`
are fitted to the STROKE, and moving those to fix spacing would put the weight
back where the first report started.

**THE BOLD IS LIGHTENED TOO, AND THE CONTRAST SURVIVES.** Oy Vey's bold is
LIGHTER than its own regular in the source (stem 69.8 against 78.8 -- the cuts
are mismatched), so it needed its own smaller delta rather than the regular's.
The result keeps the lemma readable: bold/regular ink ratio **1.123, against
PFT's own 1.143**. PFT's bold is only 14% blacker than its regular, so a lemma
separates by letterform rather than by heavy strokes, and this pair does the
same. Verified by rendering a daf, not by the table above.

**It has NOT been through the IoU tool** that judged Frank Ruhl and Romm Vilna
below. The letterform is the user's call on sight, and that is how this one was
chosen.

**One thing to look at rather than verify in Node:** the pour's fit pass was
measured against the PFT metrics, so a different face can move where a line
breaks. There is no `size-adjust` anywhere and deliberately so -- see
`src/text-layer.css`.

## The PFT faces -- PROPRIETARY, NO LICENCE, AND SET ALL THE SAME

`PFT_vilnaHebrew.woff2`, `PFT_vilna BoldHebrew.woff2`, `PFT_RashiHebrew.woff2`.

Every one says `Copyright (c) 2010 by ELi Fried. All rights reserved.` in name
ID 0 and carries **no name ID 13 and no name ID 14** -- it asserts copyright
and grants nothing. They came from `github.com/Yiddishe-Kop/Shas-Vilna`, which
has **no LICENSE file** (the GitHub API returns `license: null`) and a
three-line README that never mentions them, so that repository could not have
passed on a right it did not hold.

`fsType` is 0 (Installable Embedding) on all three, which is evidence of
permissive INTENT and is not a licence: it governs embedding, not
redistribution.

**The app, the export and the site all declare them**, and they are also the
face EMBEDDED into a scan by `scripts/write-ocr-into-a-scan.mjs` -- the strongest
case of the three, since shipping an unlicensed face inside a document someone
keeps and may pass on is a different thing from setting one on a page.

They are also **the reference the pour was measured against**: every `--scale-x`
in the generated website data and every fit decision in stage 6 was computed
against these metrics, which is why they would stay in this folder even if
nothing set them.

**So the standing advice is unchanged:**

- **do not publish a build that serves these three** while the question is open;
- **written permission from Eli Fried would settle it** and is worth asking for
  -- these are 2010-era fonts given away in the frum world, so a yes is likely;
- and if the answer is no, the swap is ready and costs a handful of filenames --
  see the section above.

## The free Rashi -- declared as `RashiOFL`, and set by nothing

| file | family, cut | designer | licence |
|---|---|---|---|
| `Mekorot-Rashi.woff2` | Mekorot Regular | Alan Hoenig | OFL 1.1 |
| `Mekorot-Rashi-Bold.woff2` | Mekorot Bold | Alan Hoenig | OFL 1.1 |

From `github.com/googlefonts/mekorot`, relicensed OFL by Google Fonts at
v2.000 and rebuilt from `.glyphs` sources. OFL 1.1 permits embedding,
subsetting, modification and commercial use, and the notice is in name ID 13 of
both files here.

**The swap was made on 2026-09-17 and reverted the same day, and it cost the
one line promised here in both directions.** `src/text-layer.css` has declared
this as `RashiOFL` since 2026-09-10, set by nothing, precisely so that such a
day would cost a filename rather than a rebuild. For a few hours Mekorot was the
`Rashi` family itself at both weights; it is back to the alias now.
`RASHI_FONT_FAMILY` never changed through any of it, being
`"Rashi", "Vilna", serif` all along -- which is why the swap is a `src` line and
never a code change.

It was kept (the user's instruction, 2026-09-10) because it is the one properly
licensed Rashi face measured here that carries the full alphabet **and** the
Hebrew abbreviation marks -- and that is what made it ready when it was wanted.

### What the subset does to it, and why it is still OFL

- **Cut to the daf's own characters**: `U+05B0-05F5` plus the ASCII the text
  actually uses. Measured against the library text: 39 distinct rendered
  characters across 1,500 files, all covered but a single stray `_`.
- **`U+05F3` and `U+05F4` are MAPPED IN.** Mekorot leaves geresh and gershayim
  unmapped while holding the outlines as `quoteright` and `quotedblright`. The
  library text uses the Hebrew codepoints exclusively -- 11,085 across 400
  sampled files, against ZERO curly quotes -- so without this every
  abbreviation on every Rashi line would print as tofu. Two `cmap` entries, no
  outline drawn.
- **The notices are put back.** `fonttools subset` drops name IDs 0, 9, 13 and
  14; OFL requires the copyright and licence travel with the font, so they are
  rewritten after subsetting.

OFL's Reserved Font Name clause means a MODIFIED font may not be distributed
under a reserved name. This keeps the original family name because the changes
are a subset and two cmap entries, not a new design -- but if the outlines are
ever edited, rename the family.

## What was tried and is GONE

**OY VEY WAS A DEAD END** (the user's verdict, 2026-09-17), and it is the third
free Vilna to be tried and put down. It is licensed, it covers the alphabet and
the marks, it ships two weights, and the user holds specific permission for it
-- everything the licence question wants -- and it still did not work on a daf.

**As drawn it was unusable**: a median stem of 78.8 units against PFT's 44.0,
nearly twice the stroke, filling 95.5% of its advance against PFT's 88.8%. A
page set in it read as a page set entirely in bold, and crowded.

**Lightening it took four rounds and each one was wrong in a way the previous
round's measurements could not see** -- which is the lesson worth keeping:

1. Fitted on INK alone. Matched 0.11004 exactly and still read as a bold: ink
   follows a letter's large shapes, not its strokes, so the stems stayed at 68.
2. Fitted on stem AND fill, with the glyph scaled back to full width. Matched
   both and read DENSE, because restoring the width closed the side bearing.
3. Bearings kept narrow. Matched the total white per letter (48.0 against 52.5)
   and STILL read tight -- the split was even, 24/24, where PFT puts 9 left and
   45 right, and in Hebrew the right bearing is the leading edge.
4. Advances scaled and bearings split like PFT's. This one measured right and
   looked right: stem 44.1 against 44.0, fill 89.7% against 88.8%.

**And after all that the answer was still no.** The cut that ships in
`OyVeyLight-*.woff2` is as close to PFT as measurement can bring it, and the
faces were reverted the same day. So the finding is not that the fitting failed
-- it succeeded -- but that **matching a face's metrics does not make it that
face**: Oy Vey's letterforms are wider, squarer and more open, which is why its
ink sits at 0.087 where PFT's is 0.110 at a matched stroke and a matched fill,
and no parameter closes that without breaking the letters.

The work is kept because it is sound and reusable: `LICENSES.md`'s fitting
sections above, and `font-from-the-print/lighten-a-face-to-match-the-print.py`,
which will fit ANY face to a reference on stroke, fill and spacing. **It has not
been through the IoU tool** that judged the two below, and on this evidence that
is the measurement a candidate should face FIRST -- before anyone spends four
rounds matching the weight of a letterform that was never the right shape.

**Frank Ruhl Libre** (Yanek Iontef, OFL 1.1) served as Vilna for part of
2026-09-10 and was deleted. It matched the PFT face on WEIGHT -- 104% of the
ink, 102% of the density -- and that is what made it look plausible. It is
**not a Vilna letterform**, and this project's own IoU tool says so, glyph by
glyph at a common cap height against `PFT_Vilna`:

```
  Frank Ruhl Bold     0.664 mean IoU,  0/27 letters above 0.85
  Romm Vilna          0.842 mean IoU, 14/27 above 0.85
  Mekorot-Vilna       0.763 mean IoU,  3/27 above 0.85
  PFT_Rashi (control) 0.539 -- A DIFFERENT ALPHABET
```

**0.664 against a different alphabet's 0.539 is the whole finding.** Weight and
letterform are separate questions, and matching one says nothing about the
other. The user saw it immediately -- *"that doesn't look like a vilna font
either"* -- before any of this was measured.

**Romm Vilna** (Ross Ilan Elovitz 2025, OFL 1.1, in
`github.com/aharonium/fonts`) is the only free face measured here that IS the
Vilna letterform. It went in first and came out the same day on the user's
verdict -- *"this free version is ugly"* -- and the numbers agree: 74.5% of the
old face's ink and 87.5% of its density, so it sets thin and pale where the daf
is black. It needed a 19% `size-adjust` where Frank Ruhl needed 4%, which is
itself the evidence that Frank Ruhl was proportioned like the print while being
the wrong shape. Romm Vilna remains a reasonable OFL Vilna for anyone wanting a
lighter page.

**Neither is in `public/fonts/` any more**, and `src/text-layer.css` has no
`size-adjust`: that property existed to make a substitute set at the width the
pour was measured against, and the PFT faces ARE that measurement. That stayed
true through the 2026-09-17 swap -- Oy Vey and Mekorot are both upem 1000, so
nothing needs correcting for scale, and a per-face correction would be
correcting the reference rather than the face.

## `PFT_DavidLibrePunct.woff2` -- OFL, and deleted

A 3-glyph subset of David Libre (`Copyright 2016 The David Libre Project
Authors`, OFL 1.1) holding `period` and `colon` alone, for faces that lacked
them. `scripts/add-punctuation-to-the-faces.py` put both marks into the PFT
faces themselves, so nothing declared this family any more.
