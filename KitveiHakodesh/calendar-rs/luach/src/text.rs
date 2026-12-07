//! Hebrew text: gematriya (port of @hebcal/hdate `gematriya.js`), hebcal's translations, and the
//! clean-ups the calendar widget applies before it shows a string.

use unicode_normalization::UnicodeNormalization;

pub const GERESH: char = '\u{05F3}';
pub const GERSHAYIM: char = '\u{05F4}';

fn letter(n: u32) -> char {
    const TABLE: [(u32, char); 22] = [
        (1, 'א'),
        (2, 'ב'),
        (3, 'ג'),
        (4, 'ד'),
        (5, 'ה'),
        (6, 'ו'),
        (7, 'ז'),
        (8, 'ח'),
        (9, 'ט'),
        (10, 'י'),
        (20, 'כ'),
        (30, 'ל'),
        (40, 'מ'),
        (50, 'נ'),
        (60, 'ס'),
        (70, 'ע'),
        (80, 'פ'),
        (90, 'צ'),
        (100, 'ק'),
        (200, 'ר'),
        (300, 'ש'),
        (400, 'ת'),
    ];
    TABLE.iter().find(|(v, _)| *v == n).map(|(_, c)| *c).expect("gematriya digit")
}

fn digits(mut num: u32) -> Vec<u32> {
    let mut out = Vec::new();
    while num > 0 {
        if num == 15 || num == 16 {
            out.push(9);
            out.push(num - 9);
            break;
        }
        let mut incr = 100;
        let mut i = 400;
        while i > num {
            if i == incr {
                incr /= 10;
            }
            i -= incr;
        }
        out.push(i);
        num -= i;
    }
    out
}

/// Hebrew numeral with geresh / gershayim, as hebcal writes it (thousands, except 5000, before a geresh).
pub fn gematriya(num: u32) -> String {
    assert!(num > 0, "gematriya of {num}");
    let mut s = String::new();
    let thousands = num / 1000;
    if thousands > 0 && thousands != 5 {
        for d in digits(thousands) {
            s.push(letter(d));
        }
        s.push(GERESH);
    }
    let ds = digits(num % 1000);
    if ds.len() == 1 {
        s.push(letter(ds[0]));
        s.push(GERESH);
        return s;
    }
    for (i, d) in ds.iter().enumerate() {
        if i + 1 == ds.len() {
            s.push(GERSHAYIM);
        }
        s.push(letter(*d));
    }
    s
}

/// hebcal `Locale.lookupTranslation(id, 'he')`.
pub fn lookup(id: &str) -> Option<&'static str> {
    let table = crate::he_po::HE;
    table.binary_search_by(|(k, _)| (*k).cmp(id)).ok().map(|i| table[i].1)
}

/// hebcal `Locale.gettext(id, 'he')`: the translation, or the id itself.
pub fn gettext(id: &str) -> String {
    lookup(id).map_or_else(|| id.to_string(), str::to_string)
}

/// hebcal's `.replace(/'/g, '’')`.
pub fn curly(s: &str) -> String {
    s.replace('\'', "’")
}

/// `String.prototype.normalize()` (NFC).
pub fn nfc(s: &str) -> String {
    s.nfc().collect()
}

/// The widget's `strip`: removes niqqud and cantillation (U+0591-05BD, U+05BF-05C7; the maqaf U+05BE stays).
pub fn strip(s: &str) -> String {
    s.chars().filter(|c| !matches!(*c, '\u{0591}'..='\u{05BD}' | '\u{05BF}'..='\u{05C7}')).collect()
}

/// Removes geresh and gershayim.
pub fn strip_geresh(s: &str) -> String {
    s.chars().filter(|c| *c != GERESH && *c != GERSHAYIM).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numerals() {
        assert_eq!(gematriya(15), "ט״ו");
        assert_eq!(gematriya(5787), "תשפ״ז");
        assert_eq!(gematriya(1), "א׳");
        assert_eq!(gematriya(300), "ש׳");
        assert_eq!(gematriya(6001), "ו׳א׳");
    }

    #[test]
    fn table_is_sorted_for_binary_search() {
        let t = crate::he_po::HE;
        assert!(t.windows(2).all(|w| w[0].0 < w[1].0));
        assert_eq!(gettext("Tevet"), "טֵבֵת");
    }
}
