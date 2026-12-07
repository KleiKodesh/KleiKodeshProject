//! The notification XML against Core's own WindowsReminders.cs (tests/fixtures/cs, run on Windows in
//! GitHub Actions): REMINDERS_REFERENCE = its output for tests/fixtures/cases.txt. Without it (or off
//! Windows) only the cases' options are checked.

use std::path::Path;

use reminders::{LocalTime, Reminder, normalized};

fn cases() -> Vec<(String, Reminder)> {
    let text = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/cases.txt")).unwrap();
    text.lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|line| {
            let f: Vec<&str> = line.split('\t').collect();
            let r = Reminder {
                id: String::new(),
                title: f[0].into(),
                note: f[1].into(),
                time: LocalTime::parse(f[2]).unwrap(),
                sound: f[3].into(),
                style: f[4].into(),
                snooze: f[5] == "1",
            };
            (line.to_string(), r)
        })
        .collect()
}

fn ours() -> String {
    let mut o = String::new();
    for (line, r) in cases() {
        let s = normalized(&r, "id12");
        let snooze = if s.snooze { "True" } else { "False" };
        o += &format!(
            "> {line}\n{}|{}|{}|{}|{}|{}|{snooze}\n",
            s.id,
            s.title,
            s.note,
            s.time.format(),
            s.sound,
            s.style
        );
        #[cfg(windows)]
        {
            o += &format!("{}\n", reminders::windows_xml(&reminders::content_xml(&s)).unwrap());
            o += &format!("{}\n", reminders::windows_xml(&reminders::confirmation_xml(&r.title, &r.time)).unwrap());
        }
    }
    o
}

#[test]
fn reminders_match_core() {
    let got = ours();
    assert!(got.contains("|alarm|alarm|True") && got.contains("|default|reminder|False"));
    let Ok(reference) = std::env::var("REMINDERS_REFERENCE") else { return };
    if !cfg!(windows) {
        return;
    }
    let want = std::fs::read_to_string(reference).unwrap();
    let (w, g): (Vec<&str>, Vec<&str>) = (want.lines().collect(), got.lines().collect());
    let bad: Vec<String> =
        w.iter().zip(&g).filter(|(a, b)| a != b).map(|(a, b)| format!("  C#   {a}\n  Rust {b}")).take(10).collect();
    println!("reminders parity: {} lines, {} differ", w.len(), bad.len());
    for b in &bad {
        println!("{b}");
    }
    assert!(w.len() == g.len() && w.len() > 30 && bad.is_empty());
}
