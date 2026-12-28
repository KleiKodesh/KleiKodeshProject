# Speed, v0.3.4 -> `wip/regex-speed` e6e47890 (run 52104529476, full library v44, one runner)

The one-book rows of the engine columns now include the book step.

| query | hits | Dart warm (max) | C# warm (max) | Otzaria warm | Dart cold | C# cold | Otzaria cold | engine warm: engine-first / text / locate; total; count without hits |

# Speed, v0.3.4 -> `wip/regex-speed` 162da4ef (run 52096629186, full library v44, one runner)

Without the later review fixes. Same hits but for regexes. Open: regex-line-quote, regex-line-alt, regex-book-line-big (Dart), relevance-words.

| query | hits before / after | Dart warm before / after | engine first before / after | all hits before / after | count before / after | Otzaria warm |
|---|---|---|---|---|---|---|
| and-common | 130,535 / 130,535 | 6 ms / 7 ms | 5 ms / 5 ms | 50 ms / 49 ms | 27 ms / 27 ms | 9 ms |
| and-medium | 21,446 / 21,446 | 5 ms / 6 ms | 5 ms / 5 ms | 13 ms / 13 ms | 15 ms / 9 ms | 3 ms |
| and-rare | 157 / 157 | 7 ms / 8 ms | 4 ms / 4 ms | 7 ms / 6 ms | 12 ms / 4 ms | 6 ms |
| phrase-common | 69,717 / 69,717 | 14 ms / 15 ms | 13 ms / 13 ms | 74 ms / 73 ms | 73 ms / 73 ms | 24 ms |
| phrase-medium | 5,316 / 5,316 | 14 ms / 16 ms | 12 ms / 13 ms | 23 ms / 24 ms | 22 ms / 22 ms | 10 ms |
| phrase-rare | 67 / 67 | 13 ms / 14 ms | 10 ms / 10 ms | 12 ms / 12 ms | 10 ms / 10 ms | 10 ms |
| dist-ordered-common | 82,895 / 82,895 | 13 ms / 15 ms | 13 ms / 13 ms | 76 ms / 77 ms | 77 ms / 76 ms | 57 ms |
| dist-ordered-medium | 11,300 / 11,300 | 13 ms / 13 ms | 11 ms / 11 ms | 23 ms / 23 ms | 23 ms / 23 ms | 16 ms |
| dist-ordered-rare | 68 / 68 | 13 ms / 14 ms | 10 ms / 10 ms | 12 ms / 12 ms | 10 ms / 10 ms | 10 ms |
| fuzzy2-common | 3,316,425 / 3,316,425 | 42 ms / 42 ms | 40 ms / 39 ms | 147 ms / 142 ms | 76 ms / 73 ms | 64 ms |
| fuzzy2-medium | 850,549 / 850,549 | 23 ms / 25 ms | 24 ms / 23 ms | 52 ms / 51 ms | 38 ms / 37 ms | 51 ms |
| fuzzy2-rare | 170,498 / 170,498 | 18 ms / 18 ms | 17 ms / 16 ms | 27 ms / 26 ms | 26 ms / 24 ms | 50 ms |
| fuzzy2-long-common | 188,106 / 188,106 | 23 ms / 23 ms | 21 ms / 21 ms | 32 ms / 32 ms | 31 ms / 30 ms | 65 ms |
| fuzzy2-long-rare | 2,289 / 2,289 | 22 ms / 22 ms | 21 ms / 19 ms | 23 ms / 21 ms | 28 ms / 20 ms | 75 ms |
| regex-common | 1,148,481 / 1,148,481 | 5 ms / 7 ms | 6 ms / 5 ms | 47 ms / 49 ms | 21 ms / 22 ms | n/a |
| regex-medium | 127,126 / 127,126 | 4 ms / 6 ms | 4 ms / 4 ms | 12 ms / 13 ms | 12 ms / 8 ms | n/a |
| regex-rare | 404 / 404 | 5 ms / 6 ms | 4 ms / 4 ms | 6 ms / 5 ms | 11 ms / 4 ms | n/a |
| regex-line-common | 21,724 / 21,724 | 15 ms / 15 ms | 6 ms / 7 ms | 46 ms / 49 ms | 45 ms / 49 ms | n/a |
| regex-line-medium | 7,844 / 7,844 | 10 ms / 14 ms | 8 ms / 13 ms | 19 ms / 21 ms | 18 ms / 20 ms | n/a |
| regex-line-rare | 46 / 46 | 5 ms / 7 ms | 4 ms / 5 ms | 5 ms / 6 ms | 4 ms / 5 ms | n/a |
| regex-line-scan | 2,247,837 / 2,247,837 | 27 ms / 28 ms | 5 ms / 6 ms | 101 ms / 102 ms | 130 ms / 133 ms | n/a |
| regex-line-alt | 22,331 / 22,331 | 33 ms / 55 ms | 19 ms / 41 ms | 66 ms / 91 ms | 66 ms / 90 ms | n/a |
| regex-line-gap | 4,117 / 4,117 | 28 ms / 32 ms | 20 ms / 21 ms | 96 ms / 98 ms | 94 ms / 97 ms | n/a |
| regex-line-words | 307,370 / 307,370 | 137 ms / 123 ms | 16 ms / 17 ms | 189 ms / 195 ms | 193 ms / 200 ms | n/a |
| regex-line-partial | 2,206 / 2,206 | 13 ms / 16 ms | 9 ms / 11 ms | 27 ms / 29 ms | 27 ms / 29 ms | n/a |
| regex-line-end | 1,377 / 1,377 | 147 ms / 150 ms | 17 ms / 17 ms | 140 ms / 138 ms | 140 ms / 135 ms | n/a |
| regex-line-class | 5,315 / 5,315 | 27 ms / 30 ms | 21 ms / 22 ms | 67 ms / 67 ms | 66 ms / 67 ms | n/a |
| regex-line-long | 671 / 671 | 0.02 min / 0.02 min | 0.02 min / 0.02 min | 0.02 min / 0.02 min | 0.02 min / 0.02 min | n/a |
| regex-line-quote | 4,953 / 3,923 | 56 ms / 404 ms | 25 ms / 220 ms | 45 ms / 411 ms | 43 ms / 411 ms | n/a |
| regex-line-letters | 653,269 / 7 | 0.18 min / 885 ms | 0.03 min / 917 ms | 0.03 min / 917 ms | 0.03 min / 908 ms | n/a |
| same-section-common | 495,270 / 495,270 | 32 ms / 36 ms | 36 ms / 33 ms | 52 ms / 49 ms | 46 ms / 44 ms | 41 ms |
| same-section-medium | 82,144 / 82,144 | 17 ms / 18 ms | 21 ms / 15 ms | 26 ms / 20 ms | 29 ms / 18 ms | 15 ms |
| same-section-rare | 278 / 278 | 12 ms / 10 ms | 13 ms / 7 ms | 15 ms / 9 ms | 20 ms / 7 ms | 8 ms |
| regex-book-word-big | 133,274 / 152,275 | 0.03 min / 689 ms | 0.03 min / 0.02 min | 0.03 min / 0.02 min | 0.03 min / 616 ms | n/a |
| regex-book-word-small | 969 / 1,415 | 0.03 min / 43 ms | 0.03 min / 0.02 min | 0.03 min / 0.02 min | 0.03 min / 594 ms | n/a |
| regex-book-words-small | 1,584 / 1,584 | 838 ms / 33 ms | 829 ms / 27 ms | 830 ms / 28 ms | 833 ms / 27 ms | n/a |
| regex-book-line-big | 29 / 45 | 688 ms / 0.02 min | 666 ms / 622 ms | 667 ms / 623 ms | 660 ms / 602 ms | n/a |
| regex-book-line-small | 1,584 / 1,584 | 268 ms / 30 ms | 284 ms / 20 ms | 285 ms / 21 ms | 271 ms / 21 ms | n/a |
| relevance-words-common | 130,535 / 130,535 | 9 ms / 18 ms | 8 ms / 16 ms | 56 ms / 77 ms | 27 ms / 28 ms | n/a |
| relevance-words-medium | 21,446 / 21,446 | 7 ms / 17 ms | 7 ms / 14 ms | 28 ms / 35 ms | 15 ms / 10 ms | n/a |
| relevance-words-rare | 157 / 157 | 20 ms / 13 ms | 19 ms / 9 ms | 21 ms / 11 ms | 12 ms / 4 ms | n/a |


# Speed of the regexes, v0.3.4 -> engine master 7c5cf81e (run 52087079410, full library v44, one runner)

"Hits" of a line regex are the candidates that go to the text check. The slower ones are being fixed (stage 7 in RELEASE-0.3.5.md).

| query | hits before / after | Dart warm before / after | engine first before / after | all hits before / after | count before / after | Otzaria warm |
|---|---|---|---|---|---|---|
| and-common | 130,535 / 130,535 | 7 ms / 8 ms | 6 ms / 5 ms | 70 ms / 69 ms | 40 ms / 40 ms | 12 ms |
| and-medium | 21,446 / 21,446 | 6 ms / 7 ms | 5 ms / 5 ms | 17 ms / 17 ms | 19 ms / 13 ms | 5 ms |
| and-rare | 157 / 157 | 9 ms / 10 ms | 5 ms / 4 ms | 8 ms / 8 ms | 14 ms / 4 ms | 9 ms |
| phrase-common | 69,717 / 69,717 | 16 ms / 19 ms | 14 ms / 14 ms | 98 ms / 98 ms | 99 ms / 98 ms | 32 ms |
| phrase-medium | 5,316 / 5,316 | 17 ms / 17 ms | 13 ms / 13 ms | 28 ms / 27 ms | 27 ms / 27 ms | 15 ms |
| phrase-rare | 67 / 67 | 16 ms / 16 ms | 10 ms / 10 ms | 14 ms / 13 ms | 11 ms / 11 ms | 16 ms |
| dist-ordered-common | 82,895 / 82,895 | 16 ms / 18 ms | 14 ms / 13 ms | 103 ms / 104 ms | 105 ms / 104 ms | 88 ms |
| dist-ordered-medium | 11,300 / 11,300 | 14 ms / 16 ms | 13 ms / 12 ms | 28 ms / 28 ms | 28 ms / 28 ms | 26 ms |
| dist-ordered-rare | 68 / 68 | 15 ms / 16 ms | 11 ms / 11 ms | 14 ms / 14 ms | 12 ms / 11 ms | 17 ms |
| fuzzy2-common | 3,316,425 / 3,316,425 | 61 ms / 63 ms | 58 ms / 56 ms | 200 ms / 199 ms | 115 ms / 118 ms | 85 ms |
| fuzzy2-medium | 850,549 / 850,549 | 33 ms / 38 ms | 34 ms / 34 ms | 72 ms / 71 ms | 55 ms / 56 ms | 79 ms |
| fuzzy2-rare | 170,498 / 170,498 | 25 ms / 27 ms | 25 ms / 25 ms | 38 ms / 38 ms | 38 ms / 34 ms | 67 ms |
| fuzzy2-long-common | 188,106 / 188,106 | 37 ms / 36 ms | 34 ms / 33 ms | 48 ms / 46 ms | 46 ms / 44 ms | 99 ms |
| fuzzy2-long-rare | 2,289 / 2,289 | 34 ms / 35 ms | 32 ms / 31 ms | 35 ms / 34 ms | 42 ms / 32 ms | 108 ms |
| regex-common | 1,148,481 / 1,148,481 | 7 ms / 8 ms | 6 ms / 6 ms | 65 ms / 63 ms | 32 ms / 31 ms | n/a |
| regex-medium | 127,126 / 127,126 | 5 ms / 6 ms | 4 ms / 5 ms | 15 ms / 15 ms | 16 ms / 9 ms | n/a |
| regex-rare | 404 / 404 | 6 ms / 7 ms | 5 ms / 4 ms | 7 ms / 6 ms | 13 ms / 4 ms | n/a |
| regex-line-common | 21,724 / 21,724 | 19 ms / 20 ms | 7 ms / 8 ms | 65 ms / 67 ms | 64 ms / 67 ms | n/a |
| regex-line-medium | 7,844 / 7,844 | 12 ms / 21 ms | 9 ms / 17 ms | 24 ms / 31 ms | 23 ms / 30 ms | n/a |
| regex-line-rare | 46 / 46 | 6 ms / 8 ms | 5 ms / 4 ms | 6 ms / 6 ms | 4 ms / 5 ms | n/a |
| regex-line-scan | 2,247,837 / 2,247,837 | 46 ms / 42 ms | 6 ms / 5 ms | 142 ms / 140 ms | 186 ms / 189 ms | n/a |
| regex-line-alt | 22,331 / 22,331 | 37 ms / 75 ms | 27 ms / 55 ms | 95 ms / 126 ms | 95 ms / 125 ms | n/a |
| regex-line-gap | 4,117 / 4,117 | 35 ms / 43 ms | 26 ms / 26 ms | 135 ms / 135 ms | 131 ms / 134 ms | n/a |
| regex-line-words | 307,370 / 307,370 | 194 ms / 189 ms | 19 ms / 20 ms | 269 ms / 278 ms | 281 ms / 283 ms | n/a |
| regex-line-partial | 2,206 / 2,206 | 17 ms / 21 ms | 11 ms / 13 ms | 37 ms / 40 ms | 36 ms / 39 ms | n/a |
| regex-line-end | 1,377 / 1,377 | 206 ms / 219 ms | 21 ms / 22 ms | 198 ms / 201 ms | 197 ms / 198 ms | n/a |
| regex-line-class | 5,315 / 5,315 | 34 ms / 44 ms | 27 ms / 32 ms | 93 ms / 99 ms | 92 ms / 98 ms | n/a |
| regex-line-long | 671 / 671 | 0.02 min / 0.02 min | 0.02 min / 0.02 min | 0.02 min / 0.02 min | 0.02 min / 0.02 min | n/a |
| regex-line-quote | 4,953 / 3,923 | 78 ms / 0.02 min | 34 ms / 329 ms | 63 ms / 0.02 min | 61 ms / 0.02 min | n/a |
| regex-line-letters | 653,269 / 7 | 0.25 min / 0.12 min | 0.04 min / 0.12 min | 0.04 min / 0.12 min | 0.04 min / 0.12 min | n/a |
| same-section-common | 495,270 / 495,270 | 44 ms / 51 ms | 47 ms / 46 ms | 68 ms / 68 ms | 63 ms / 63 ms | 60 ms |
| same-section-medium | 82,144 / 82,144 | 24 ms / 24 ms | 27 ms / 20 ms | 34 ms / 27 ms | 37 ms / 23 ms | 22 ms |
| same-section-rare | 278 / 278 | 15 ms / 13 ms | 15 ms / 8 ms | 18 ms / 10 ms | 23 ms / 8 ms | 13 ms |
| regex-book-word-big | 133,274 / 152,275 | 0.04 min / 0.02 min | 0.04 min / 0.02 min | 0.04 min / 0.02 min | 0.04 min / 853 ms | n/a |
| regex-book-word-small | 969 / 1,415 | 0.04 min / 60 ms | 0.04 min / 0.02 min | 0.04 min / 0.02 min | 0.04 min / 822 ms | n/a |
| regex-book-words-small | 1,584 / 1,584 | 0.02 min / 45 ms | 0.02 min / 38 ms | 0.02 min / 39 ms | 0.02 min / 37 ms | n/a |
| regex-book-line-big | 29 / 45 | 938 ms / 0.03 min | 922 ms / 826 ms | 923 ms / 828 ms | 917 ms / 796 ms | n/a |
| regex-book-line-small | 1,584 / 1,584 | 403 ms / 41 ms | 370 ms / 26 ms | 372 ms / 28 ms | 368 ms / 27 ms | n/a |

# Final: v0.3.4 -> engine master 1fd532ac (run 52110839916, measured at 4f18df4f, same code but one comment; full library v44, one runner)

Hits of a line regex are candidate lines. regex-line-letters: v0.3.4 checked its 653,269 candidates and found 0 results, now 0 too (earlier run's log).

| query | hits before / after | Dart warm before / after | engine first before / after | all hits before / after | count before / after |
|---|---|---|---|---|---|
| and-common | 130,535 / 130,535 | 7 ms / 8 ms | 6 ms / 5 ms | 70 ms / 72 ms | 40 ms / 41 ms |
| and-medium | 21,446 / 21,446 | 6 ms / 7 ms | 5 ms / 5 ms | 17 ms / 18 ms | 19 ms / 14 ms |
| and-rare | 157 / 157 | 9 ms / 10 ms | 5 ms / 4 ms | 8 ms / 7 ms | 14 ms / 4 ms |
| prefix-common | 1,327,998 / 1,327,998 | 16 ms / 18 ms | 16 ms / 17 ms | 76 ms / 80 ms | 44 ms / 46 ms |
| prefix-medium | 127,560 / 127,560 | 6 ms / 7 ms | 5 ms / 5 ms | 15 ms / 15 ms | 16 ms / 10 ms |
| prefix-rare | 303 / 303 | 8 ms / 9 ms | 4 ms / 4 ms | 7 ms / 7 ms | 13 ms / 4 ms |
| infix-common | 2,311,086 / 2,311,086 | 40 ms / 44 ms | 40 ms / 40 ms | 157 ms / 157 ms | 88 ms / 88 ms |
| infix-medium | 136,405 / 136,405 | 7 ms / 8 ms | 6 ms / 6 ms | 18 ms / 18 ms | 18 ms / 12 ms |
| infix-rare | 463 / 463 | 7 ms / 7 ms | 5 ms / 4 ms | 7 ms / 6 ms | 13 ms / 4 ms |
| fuzzy2-common | 3,316,425 / 3,316,425 | 58 ms / 59 ms | 55 ms / 55 ms | 198 ms / 197 ms | 115 ms / 117 ms |
| fuzzy2-medium | 850,549 / 850,549 | 34 ms / 37 ms | 33 ms / 33 ms | 73 ms / 71 ms | 56 ms / 55 ms |
| fuzzy2-rare | 170,498 / 170,498 | 26 ms / 27 ms | 24 ms / 25 ms | 36 ms / 37 ms | 38 ms / 36 ms |
| fuzzy2-long-common | 188,106 / 188,106 | 35 ms / 35 ms | 33 ms / 33 ms | 46 ms / 46 ms | 46 ms / 45 ms |
| fuzzy2-long-rare | 2,289 / 2,289 | 36 ms / 36 ms | 32 ms / 31 ms | 34 ms / 34 ms | 41 ms / 32 ms |
| regex-common | 1,148,481 / 1,148,481 | 7 ms / 8 ms | 6 ms / 6 ms | 63 ms / 64 ms | 32 ms / 32 ms |
| regex-medium | 127,126 / 127,126 | 5 ms / 6 ms | 4 ms / 4 ms | 14 ms / 14 ms | 16 ms / 9 ms |
| regex-rare | 404 / 404 | 6 ms / 7 ms | 4 ms / 4 ms | 6 ms / 6 ms | 14 ms / 4 ms |
| regex-line-common | 21,724 / 21,724 | 18 ms / 21 ms | 7 ms / 8 ms | 66 ms / 70 ms | 65 ms / 70 ms |
| regex-line-medium | 7,844 / 7,844 | 13 ms / 12 ms | 10 ms / 9 ms | 24 ms / 18 ms | 24 ms / 17 ms |
| regex-line-rare | 46 / 46 | 6 ms / 8 ms | 4 ms / 4 ms | 6 ms / 6 ms | 4 ms / 4 ms |
| regex-line-scan | 2,247,837 / 2,247,837 | 40 ms / 40 ms | 5 ms / 5 ms | 139 ms / 134 ms | 185 ms / 183 ms |
| regex-line-alt | 22,331 / 22,331 | 38 ms / 69 ms | 26 ms / 54 ms | 95 ms / 128 ms | 94 ms / 128 ms |
| regex-line-gap | 4,117 / 4,117 | 33 ms / 37 ms | 24 ms / 24 ms | 132 ms / 137 ms | 130 ms / 135 ms |
| regex-line-words | 307,370 / 307,370 | 185 ms / 197 ms | 18 ms / 18 ms | 268 ms / 283 ms | 280 ms / 297 ms |
| regex-line-partial | 2,206 / 2,206 | 17 ms / 21 ms | 11 ms / 13 ms | 37 ms / 41 ms | 36 ms / 40 ms |
| regex-line-end | 1,377 / 1,377 | 207 ms / 220 ms | 21 ms / 19 ms | 199 ms / 207 ms | 198 ms / 207 ms |
| regex-line-class | 5,315 / 5,315 | 34 ms / 45 ms | 26 ms / 29 ms | 93 ms / 99 ms | 92 ms / 98 ms |
| regex-line-long | 671 / 671 | 0.02 min / 0.02 min | 0.02 min / 0.02 min | 0.02 min / 0.02 min | 0.02 min / 0.02 min |
| regex-line-quote | 4,953 / 3,923 | 79 ms / 218 ms | 34 ms / 147 ms | 63 ms / 237 ms | 60 ms / 240 ms |
| regex-line-letters | 653,269 / 7 | 0.25 min / 894 ms | 0.04 min / 914 ms | 0.04 min / 915 ms | 0.04 min / 897 ms |
| regex-book-word-big | 133,274 / 152,275 | 0.04 min / 0.02 min | 0.04 min / 0.04 min | 0.04 min / 0.04 min | 0.04 min / 96 ms |
| regex-book-word-small | 969 / 1,415 | 0.04 min / 38 ms | 0.04 min / 38 ms | 0.04 min / 39 ms | 0.04 min / 13 ms |
| regex-book-words-small | 1,584 / 1,584 | 0.02 min / 50 ms | 0.02 min / 41 ms | 0.02 min / 43 ms | 0.02 min / 43 ms |
| regex-book-line-big | 29 / 45 | 939 ms / 81 ms | 921 ms / 102 ms | 922 ms / 104 ms | 914 ms / 17 ms |
| regex-book-line-small | 1,584 / 1,584 | 377 ms / 45 ms | 369 ms / 29 ms | 371 ms / 30 ms | 363 ms / 30 ms |
| relevance-common | 859,494 / 859,494 | 7 ms / 8 ms | 6 ms / 6 ms | 51 ms / 49 ms | 27 ms / 27 ms |
| relevance-medium | 127,059 / 127,059 | 7 ms / 7 ms | 6 ms / 5 ms | 20 ms / 19 ms | 16 ms / 9 ms |
| relevance-rare | 293 / 293 | 10 ms / 13 ms | 9 ms / 9 ms | 11 ms / 11 ms | 13 ms / 4 ms |
| relevance-words-common | 130,535 / 130,535 | 11 ms / 14 ms | 10 ms / 12 ms | 80 ms / 83 ms | 39 ms / 40 ms |
| relevance-words-medium | 21,446 / 21,446 | 9 ms / 13 ms | 8 ms / 10 ms | 36 ms / 27 ms | 19 ms / 13 ms |
| relevance-words-rare | 157 / 157 | 24 ms / 11 ms | 23 ms / 6 ms | 26 ms / 9 ms | 14 ms / 4 ms |
