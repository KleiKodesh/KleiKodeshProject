//! The Rust log against Core's own C# (tests/fixtures/cs): the same steps (tests/fixtures/scenario.txt),
//! the same answers and the same bytes in the file.
//!
//! LEARNING_LOG_REFERENCE = the C# harness's output (GitHub Actions: freshly made, every day of
//! 1583-2239 with LEARNING_LOG_FULL=1); default: the committed tests/fixtures/log-reference.txt.

use std::cell::RefCell;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use learning_log::{FolderSetting, Log, LogError, LogResult, hebrew_date, iso_day_key};

struct Memory(RefCell<String>);

impl FolderSetting for Memory {
    fn get(&self) -> String {
        self.0.borrow().clone()
    }
    fn set(&self, folder: &str) -> io::Result<()> {
        *self.0.borrow_mut() = folder.to_string();
        Ok(())
    }
}

fn b64(bytes: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::new();
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            s.push(if i <= c.len() { A[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    s
}

fn unb64(s: &str) -> Vec<u8> {
    let v = |c: u8| match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' => 62,
        _ => 63,
    } as u32;
    let mut out = Vec::new();
    for q in s.as_bytes().chunks(4) {
        let pad = q.iter().filter(|&&c| c == b'=').count();
        let n = q.iter().fold(0, |n, &c| n << 6 | if c == b'=' { 0 } else { v(c) });
        out.extend_from_slice(&[(n >> 16) as u8, (n >> 8) as u8, n as u8][..3 - pad]);
    }
    out
}

/// The ways people write a date (same list in cs/Program.cs).
fn variants(d: &str) -> Vec<String> {
    let w: Vec<&str> = d.split(' ').collect();
    let (init, last) = (w[..w.len() - 1].join(" "), w[w.len() - 1]);
    let year: u32 = last
        .chars()
        .filter_map(|c| "אבגדהוזחטיכלמנסעפצקרשת".chars().position(|x| x == c))
        .map(|i| match i {
            0..9 => i as u32 + 1,
            9..18 => (i as u32 - 8) * 10,
            _ => (i as u32 - 17) * 100,
        })
        .sum();
    vec![
        d.to_string(),
        d.replace(['׳', '״'], ""),
        d.replace('׳', "'").replace('״', "\""),
        d.replace('״', "”").replace('׳', "’"),
        format!("{init} ה{last}"),
        format!("{} ב{}", w[0], w[1..].join(" ")),
        d.replace("חשון", "מרחשוון")
            .replace("סיון", "סיוון")
            .replace("אדר א׳", "אדר ראשון")
            .replace("אדר ב׳", "אדר שני"),
        d.replace("חשון", "חשוון").replace("אדר א׳", "אדר א").replace("אדר ב׳", "אדרב"),
        d.replace(' ', "-"),
        format!("  {} ", d.replace(' ', "   ")),
        format!("{init} {}", 5000 + year),
    ]
}

fn opt_key(k: Option<i32>) -> String {
    k.map_or("null".into(), |k| k.to_string())
}

fn run(scenario: &str, root: &Path, full: bool) -> String {
    let _ = fs::remove_dir_all(root);
    fs::create_dir_all(root).unwrap();
    let log = Log { setting: Memory(RefCell::new(String::new())) };
    let at = |rel: &str| -> String {
        if rel.trim().is_empty() { rel.to_string() } else { root.join(rel).to_string_lossy().into_owned() }
    };
    let rel = |p: &Option<PathBuf>| {
        p.as_ref().map_or(String::new(), |p| p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"))
    };
    let show = |r: &LogResult| {
        let marks: Vec<String> = r
            .marks
            .iter()
            .map(|m| {
                format!(
                    "{}:{}:{}",
                    m.cycle,
                    m.times,
                    m.reviews.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(",")
                )
            })
            .collect();
        let error = match &r.error {
            None => "",
            Some(LogError::Locked) => "locked",
            Some(LogError::NoFolder) => "noFolder",
            Some(LogError::Exists) => "exists",
            Some(LogError::BadReview) => "bad review",
            Some(LogError::BadDate) => "bad date",
            Some(LogError::Other(_)) => "other",
        };
        format!("marks={} path={} error={error}\n", marks.join("|"), rel(&r.path))
    };
    // A date the C# rejects reaches the Rust as a day key it rejects too.
    let key = |iso: &str| iso_day_key(iso).unwrap_or(0);
    let review = |s: &str| s.parse::<i64>().unwrap().try_into().unwrap_or(usize::MAX);
    let mut o = String::new();
    for line in scenario.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let f: Vec<&str> = line.split('\t').collect();
        let shown = String::from_utf16_lossy(&line.encode_utf16().take(120).collect::<Vec<_>>());
        o += &format!("> {shown}\n");
        match f[0] {
            "folder" => {
                log.setting.set(&if f.len() > 1 && !f[1].is_empty() { at(f[1]) } else { String::new() }).unwrap()
            }
            "day" => o += &show(&log.day(key(f[1]))),
            "days" => {
                for r in log.days(&f[1].split(',').map(key).collect::<Vec<_>>()) {
                    o += &show(&r);
                }
            }
            "mark" => o += &show(&log.mark(key(f[1]), f[2], f[3], review(f[4]))),
            "unmark" => o += &show(&log.unmark(key(f[1]), f[2], review(f[3]))),
            "move" => o += &show(&log.move_to(&at(f.get(1).copied().unwrap_or("")))),
            "write" => {
                let p = PathBuf::from(at(f[1]));
                fs::create_dir_all(p.parent().unwrap()).unwrap();
                fs::write(p, unb64(f[2])).unwrap();
            }
            "touch" => fs::write(at(f[1]), b"").unwrap(),
            "rm" => fs::remove_file(at(f[1])).unwrap(),
            "dump" => match fs::read(at(f[1])) {
                // .NET writes Environment.NewLine; the reference is made on Linux.
                Ok(mut b) => {
                    if cfg!(windows) {
                        b = String::from_utf8(b).unwrap().replace("\r\n", "\n").into_bytes();
                    }
                    o += &format!("{}\n", b64(&b));
                }
                Err(_) => o += "missing\n",
            },
            "exists" => o += if Path::new(&at(f[1])).exists() { "yes\n" } else { "no\n" },
            "parse" => o += &format!("{}\n", opt_key(hebrew_date::parse(f[1]))),
            "variants" => {
                for v in variants(&hebrew_date::format(key(f[1]))) {
                    o += &format!("{v}\t{}\n", opt_key(hebrew_date::parse(&v)));
                }
            }
            "fmt" => {
                let step = if full { 1 } else { f[3].parse().unwrap() };
                let (from, to) = (key(f[1]), key(f[2]));
                let mut abs = luach::hdate::greg_to_abs(from / 10000, (from / 100 % 100) as u32, (from % 100) as u32);
                loop {
                    let (y, m, d) = luach::HDate::from_abs(abs).greg();
                    let k = hebrew_date::day_key(y, m, d);
                    if k > to {
                        break;
                    }
                    let text = hebrew_date::format(k);
                    o += &format!("{k}\t{text}\t{}\n", opt_key(hebrew_date::parse(&text)));
                    abs += step;
                }
            }
            other => panic!("step {other}"),
        }
    }
    o
}

#[test]
fn log_matches_core() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let reference_path = std::env::var("LEARNING_LOG_REFERENCE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| fixtures.join("log-reference.txt"));
    let full = std::env::var("LEARNING_LOG_FULL").is_ok_and(|v| v == "1");
    let scenario = fs::read_to_string(fixtures.join("scenario.txt")).unwrap();
    let want = fs::read_to_string(&reference_path).unwrap();
    let got = run(&scenario, &Path::new(env!("CARGO_TARGET_TMPDIR")).join("learning-log"), full);
    let (w, g): (Vec<&str>, Vec<&str>) = (want.lines().collect(), got.lines().collect());
    let mut step = "";
    let mut bad = 0;
    for i in 0..w.len().max(g.len()) {
        let (a, b) = (w.get(i).copied().unwrap_or("<end>"), g.get(i).copied().unwrap_or("<end>"));
        if a.starts_with("> ") {
            step = a;
        }
        if a != b {
            bad += 1;
            if bad <= 10 {
                println!("{step}\n  C#   {a}\n  Rust {b}");
            }
        }
    }
    println!("learning-log parity: {} lines, {bad} differ", w.len());
    assert!(w.len() > 1000 && bad == 0, "{bad} lines differ from Core's DailyLearningLog");
}
