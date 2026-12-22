//! The Rust side of the install / compact / verify parity (OxvInstallParityCheck.cs runs the same steps in C#):
//! `gen-release`, the scripted steps (`steps`), the set lock held from another process (`lock-hold` / `lock-try`).
//! Every step prints its report (elapsed times left out) or its error kind tag, then the set's state: pointers,
//! generations (set.json with created_at masked), segment files and verdicts (reasons left out).
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use seforim_vectors::install::compact::{compact, CompactionPolicy, LiveKeySource};
use seforim_vectors::install::retire::retire_previous;
use seforim_vectors::install::scrub::scrub;
use seforim_vectors::install::{error_kind, install, verify_segment};
use seforim_vectors::oxv::{write_segment, TestBook, TestCodec, TestSegment, TestSlot};
use seforim_vectors::{coverage, Error, Result};
use sha2::{Digest, Sha256};

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn sha(b: &[u8]) -> String {
    hex(&Sha256::digest(b))
}

/// The synthetic release: a base, a delta (extras, foreign records, tombstones, occurrence snapshots with windows and
/// aliases, a key shipped again) and a second delta, unstamped (OxvInstallParityCheck stamps them and writes the
/// manifests). Keys `k * 7919`, base book b holding keys 1 + b * 4000 .. at hints 0..4000.
pub fn gen_release(dir: &Path, codec: &str) {
    let codec = match codec {
        "f32" => TestCodec::F32,
        "i8vec" => TestCodec::I8Vec,
        _ => TestCodec::Rot,
    };
    let dims = 64;
    let mut seed = 0x9E37_79B9_7F4A_7C15u64;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let mut vector = move || -> Vec<f32> {
        let v: Vec<f32> = (0..dims).map(|_| (next() % 2001) as f32 / 1000.0 - 1.0).collect();
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        v.iter().map(|x| x / n).collect()
    };
    fs::create_dir_all(dir).expect("dir");
    let mut books = Vec::new();
    for b in 0..5u32 {
        let slots = (0..4000u32)
            .map(|i| TestSlot { key: (1 + b as u64 * 4000 + i as u64) * 7919, hint: i, window: if i % 97 == 5 { 1 } else { 0 }, vector: vector() })
            .collect();
        let extras = if b == 1 { (0..50).map(|i| (i * 13, 5000 + i)).collect() } else { Vec::new() };
        books.push(TestBook { name: format!("id:{}", 100 + b), slots, extras, foreign: Vec::new() });
    }
    let base = TestSegment { dims, codec, delta: false, from: 0, to: 1, tag: "t1".into(), books, occurrences: Vec::new(), tombstones: Vec::new() };
    write_segment(&dir.join("base.oxv"), &base).expect("base");
    // delta 1 -> 2: new slots in an old book (one of them key 2's, shipped again) and a new book, foreign records of base
    // slots (one of them a key no segment holds), two tombstones, snapshots of base keys in both books
    let mut next_key = 30_000u64;
    let mut dbooks = Vec::new();
    for (bi, name) in ["id:101", "id:200"].iter().enumerate() {
        let mut slots: Vec<TestSlot> = (0..3000u32)
            .map(|i| {
                next_key += 1;
                TestSlot { key: next_key * 7919, hint: 9000 + i, window: 0, vector: vector() }
            })
            .collect();
        if bi == 0 {
            slots.push(TestSlot { key: 2 * 7919, hint: 12_500, window: 0, vector: vector() });
        }
        let mut foreign: Vec<(u64, u32)> = (0..40u64).map(|i| ((1 + i * 31 + bi as u64) * 7919, 7000 + i as u32)).collect();
        foreign.push((999_999 * 7919, 7999));
        dbooks.push(TestBook { name: name.to_string(), slots, extras: Vec::new(), foreign });
    }
    let mut occurrences = Vec::new();
    for i in 0..30u64 {
        let k = (1 + i * 31) * 7919; // foreign keys of book 0 (id:101)
        occurrences.push((k, 0, 7000 + i as u32, 0, false));
        occurrences.push((k, 0, 7100 + i as u32, (i % 3) as u8, false));
        occurrences.push((k, 0, 7200 + i as u32, 0, i % 4 == 0));
    }
    let delta = TestSegment {
        dims,
        codec,
        delta: true,
        from: 1,
        to: 2,
        tag: "t2".into(),
        books: dbooks,
        occurrences,
        tombstones: vec![7919 * 3, 7919 * 4, 7919 * 8001],
    };
    write_segment(&dir.join("delta.oxv"), &delta).expect("delta");
    // delta 2 -> 3: a new book and a dead base slot's replacement
    let slots = (0..500u32)
        .map(|i| {
            next_key += 1;
            TestSlot { key: next_key * 7919, hint: i, window: 0, vector: vector() }
        })
        .collect();
    let delta2 = TestSegment {
        dims,
        codec,
        delta: true,
        from: 2,
        to: 3,
        tag: "t3".into(),
        books: vec![TestBook { name: "id:300".into(), slots, extras: Vec::new(), foreign: vec![(5 * 7919, 4)] }],
        occurrences: Vec::new(),
        tombstones: vec![7919 * 6],
    };
    write_segment(&dir.join("delta2.oxv"), &delta2).expect("delta2");
}

/// The live index the `compact refresh` step asks: base book b (`id:10b`) holds every other one of its keys, each one
/// line later than the segment says; any other book is not in the index.
struct FakeLive(u32);

impl LiveKeySource for FakeLive {
    fn library_version(&self) -> u32 {
        self.0
    }
    fn book_keys(&self, book: &str, out: &mut Vec<(u32, u64)>) -> Result<bool> {
        let Some(b) = book.strip_prefix("id:10").and_then(|d| d.parse::<u64>().ok()) else { return Ok(false) };
        for i in (0..4000u64).step_by(2) {
            out.push((i as u32 + 1, (1 + b * 4000 + i) * 7919));
        }
        out.push((5000, 0));
        Ok(true)
    }
}

fn tag(e: &Error) -> String {
    error_kind(e).map_or("cancelled".into(), |k| k.tag().into())
}

/// The set's state after a step, in the text OxvInstallParityCheck.cs writes too.
pub fn state(dir: &Path, out: &mut String) {
    for name in ["CURRENT", "PREVIOUS"] {
        match fs::read(dir.join(name)) {
            Ok(b) => match serde_json::from_slice::<serde_json::Value>(&b) {
                Ok(v) => writeln!(out, "  {name} gen {} set {}", v["generation"], v["set"].as_str().unwrap_or("?")).unwrap(),
                Err(_) => writeln!(out, "  {name} unreadable").unwrap(),
            },
            Err(_) => writeln!(out, "  {name} none").unwrap(),
        }
    }
    let mut names: Vec<String> = fs::read_dir(dir).map(|it| it.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    names.sort();
    for name in &names {
        let path = dir.join(name);
        if name.starts_with("gen-") && path.is_dir() {
            let mut files: Vec<String> = fs::read_dir(&path).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            files.sort();
            for f in files {
                let bytes = fs::read(path.join(&f)).unwrap();
                writeln!(out, "  {name}/{f} {}", sha(&masked(&f, &bytes))).unwrap();
            }
        } else if name == "segments" {
            let mut files: Vec<String> = fs::read_dir(&path).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            files.sort();
            for f in files {
                let bytes = fs::read(path.join(&f)).unwrap();
                if f.ends_with(".corrupt") {
                    let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
                    writeln!(out, "  segments/{f} verdict {}", v["sha256"].as_str().unwrap_or("?")).unwrap();
                } else {
                    writeln!(out, "  segments/{f} {} {}", bytes.len(), sha(&bytes)).unwrap();
                }
            }
        } else if !matches!(name.as_str(), "CURRENT" | "PREVIOUS" | ".lock") {
            writeln!(out, "  other {name}").unwrap();
        }
    }
}

/// set.json's created_at masked (the time of the write).
fn masked(file: &str, bytes: &[u8]) -> Vec<u8> {
    if file != "set.json" {
        return bytes.to_vec();
    }
    let text = String::from_utf8_lossy(bytes).into_owned();
    let key = "\"created_at\": \"";
    match text.find(key) {
        Some(at) => {
            let start = at + key.len();
            let end = start + text[start..].find('"').unwrap_or(0);
            format!("{}<masked>{}", &text[..start], &text[end..]).into_bytes()
        }
        None => bytes.to_vec(),
    }
}

/// Flips the first vector byte of the first segment CURRENT names (both sides alike).
fn damage(dir: &Path) {
    let pointer: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("CURRENT")).unwrap()).unwrap();
    let doc: serde_json::Value = serde_json::from_slice(&fs::read(dir.join(pointer["set"].as_str().unwrap())).unwrap()).unwrap();
    let path = dir.join(doc["segments"][0]["file"].as_str().unwrap());
    let mut b = fs::read(&path).unwrap();
    let sections = u32::from_le_bytes(b[28..32].try_into().unwrap()) as usize;
    let at = (0..sections).map(|i| 224 + i * 40).find(|&at| u16::from_le_bytes([b[at], b[at + 1]]) == 0x0012).unwrap();
    let off = u64::from_le_bytes(b[at + 8..at + 16].try_into().unwrap()) as usize;
    b[off] ^= 0xFF;
    fs::write(&path, b).unwrap();
}

/// The steps of a mode, as OxvInstallParityCheck.cs lists them.
pub fn steps(mode: &str) -> Vec<&'static str> {
    match mode {
        "synthetic" => vec![
            "info", "scrub", "retire", "compact default",
            "verify base.oxv base.manifest.json", "verify delta.oxv base.manifest.json",
            "install delta.oxv delta.manifest.json", "install base.oxv delta.manifest.json",
            "install base.oxv.zst base.manifest.json", "install base.oxv base.manifest.json", "info",
            "install delta.oxv delta.manifest.json", "install delta.oxv delta.manifest.json", "info",
            "compact default", "install delta2.oxv delta2.manifest.json", "info", "retire", "info",
            "compact refresh", "info", "scrub", "install delta2.oxv delta2.manifest.json",
            "damage", "scrub", "info", "retire", "compact force",
            "install base.oxv.zst base.manifest.json", "info", "compact force", "info", "retire", "info", "scrub",
        ],
        // on a volume too small for the base: every install refuses with no_space and leaves nothing installed
        "disk-full" => vec!["install base.oxv.zst base.manifest.json", "info", "install base.oxv base.manifest.json", "info", "scrub"],
        _ => vec![
            "verify delta.oxv delta.manifest.json", "install base.oxv.zst base.manifest.json", "info",
            "install delta.oxv.zst delta.manifest.json", "info", "compact default", "compact force", "info", "scrub", "retire", "info",
        ],
    }
}

pub fn run(mode: &str, release: &Path, dir: &Path, out_path: &Path) {
    let mut out = String::new();
    for (n, step) in steps(mode).into_iter().enumerate() {
        let w: Vec<&str> = step.split(' ').collect();
        writeln!(out, "step {n} {step}").unwrap();
        let line = match w[0] {
            "info" => match coverage::dir_info(dir) {
                Ok(i) => {
                    let mut s = format!(
                        "info present {} digest {} family {} libver {} tag {} gen {} live {} dead {} bytes {} needs {} recovered {} chunking {} key {}",
                        i.present, i.identity_digest, i.model_family_id, i.library_version, i.library_release_tag, i.generation, i.slots_live,
                        i.slots_dead, i.bytes_on_disk, i.needs_compaction, i.recovered_from_previous, i.chunking_identity, i.set_key
                    );
                    for g in &i.segments {
                        write!(s, "\n  seg {} {} {} {} {} {} {} {}", g.id, g.kind, g.from_library_version, g.to_library_version, g.slots, g.slots_dead, g.foreign_unresolved, g.size).unwrap();
                    }
                    s
                }
                Err(e) => format!("error {}", tag(&e)),
            },
            "scrub" => match scrub(dir, None) {
                Ok(r) => format!("scrub gen {} segments {} bytes {} superseded {}", r.generation, r.segments, r.bytes_checked, r.superseded),
                Err(e) => format!("error {}", tag(&e)),
            },
            "retire" => match retire_previous(dir, None) {
                Ok(r) => format!("retire gen {} retired {} of {:?} freed {}", r.generation, r.retired, r.retired_generation, r.bytes_freed),
                Err(e) => format!("error {}", tag(&e)),
            },
            "compact" => {
                let policy = CompactionPolicy { force: w[1] == "force", ..Default::default() };
                let live = FakeLive(3);
                let source: Option<&dyn LiveKeySource> = if w[1] == "refresh" { Some(&live) } else { None };
                let policy = if w[1] == "refresh" { CompactionPolicy { force: true, ..policy } } else { policy };
                match compact(dir, &policy, source, None::<&AtomicBool>) {
                    Ok(r) => format!(
                        "compact {} reason {} gen {} bytes {} -> {} slots {} -> {} pruned {} refreshed {}",
                        r.compacted, r.reason, r.generation, r.bytes_before, r.bytes_after, r.slots_before, r.slots_after, r.records_pruned, r.hints_refreshed
                    ),
                    Err(e) => format!("error {}", tag(&e)),
                }
            }
            "verify" => {
                let manifest = fs::read_to_string(release.join(w[2])).unwrap();
                match verify_segment(&release.join(w[1]), Some(&manifest)) {
                    Ok(r) => format!("verify {} {} {} {} {} {} {}", r.segment_id, r.kind, r.from_library_version, r.to_library_version, r.slots, r.blocks, r.manifest_checked),
                    Err(e) => format!("error {}", tag(&e)),
                }
            }
            "install" => {
                let manifest = fs::read_to_string(release.join(w[2])).unwrap();
                match install(dir, &release.join(w[1]), &manifest, Some(&sha(manifest.as_bytes()))) {
                    Ok(r) => format!(
                        "install {} libver {} gen {} segments {} added {} tombstones {} duplicates {} unresolved {} bytes {} needs {} already {}",
                        r.kind, r.library_version, r.generation, r.segments, r.slots_added, r.tombstones_applied, r.duplicates_removed, r.foreign_unresolved,
                        r.bytes_on_disk, r.needs_compaction, r.already_applied
                    ),
                    Err(e) => format!("error {}", tag(&e)),
                }
            }
            "damage" => {
                damage(dir);
                "damaged".into()
            }
            other => panic!("unknown step {other}"),
        };
        writeln!(out, "{line}").unwrap();
        state(dir, &mut out);
    }
    fs::write(out_path, out).expect("write");
}

/// `lock-hold <dir> <seconds>`: takes the set's lock as an install does (std's try_lock) and holds it.
pub fn lock_hold(dir: &Path, seconds: u64) {
    fs::create_dir_all(dir).unwrap();
    let file = fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join(".lock")).unwrap();
    file.try_lock().expect("the lock is free");
    println!("held");
    std::thread::sleep(std::time::Duration::from_secs(seconds));
    drop(file);
}

/// `lock-try <dir>`: what a compaction gets while another process holds the lock.
pub fn lock_try(dir: &Path) {
    match compact(dir, &CompactionPolicy { force: true, ..Default::default() }, None, None) {
        Ok(_) => println!("lock-try taken"),
        Err(e) => println!("lock-try {}", tag(&e)),
    }
}
