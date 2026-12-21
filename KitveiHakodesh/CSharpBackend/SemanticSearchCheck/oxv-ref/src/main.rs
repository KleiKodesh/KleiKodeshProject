//! oxv-ref <set dir> <queries.f32> <out.txt>: (and the install parity's commands, install_parity.rs) the set's info, sampled decoded vectors, and scans of every query
//! (all books, k 1 / 150 / 2000, two book filters, one thread) in the text form OxvParityCheck.cs writes too.
use std::collections::HashSet;
use std::fmt::Write as _;
use std::path::Path;
use std::time::Instant;

use seforim_vectors::oxv::OxvFile;
use seforim_vectors::scan::{ScanPenalties, ScanRequest, SlotRef, VectorHit};
use seforim_vectors::set::SegmentSet;

mod install_parity;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn hit_line(out: &mut String, h: &VectorHit) {
    write!(out, "{} {} {} {} {:08x} {:08x} {:08x} |", hex(&h.key), h.seg, h.slot, h.window, h.score.to_bits(), h.applied_penalty.to_bits(), h.window_penalty.to_bits()).unwrap();
    for r in &h.records {
        write!(out, " {}:{}:{}:{}", r.book, r.hint, r.window, r.anchor.map_or("-".to_string(), |a| hex(&a))).unwrap();
    }
    out.push('\n');
}

/// oxv-ref gen <dir> <f32|i8vec|rot>: a synthetic set (base + delta: extras, foreign records and their links,
/// occurrence snapshots with windows and aliases, dead slots) for the parity check beside Otzaria's real sets.
fn gen(dir: &Path, codec: &str) {
    use seforim_vectors::oxv::{write_segment, TestBook, TestCodec, TestSegment, TestSlot};
    let codec = match codec { "f32" => TestCodec::F32, "i8vec" => TestCodec::I8Vec, _ => TestCodec::Rot };
    let dims = 64;
    let mut seed = 0x2545_F491_4F6C_DD1Du64;
    let mut next = move || { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; seed };
    let vector = |next: &mut dyn FnMut() -> u64| -> Vec<f32> {
        let v: Vec<f32> = (0..dims).map(|_| (next() % 2001) as f32 / 1000.0 - 1.0).collect();
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        v.iter().map(|x| x / n).collect()
    };
    let mut key = 1u64;
    let mut books = Vec::new();
    for b in 0..5u32 {
        let mut slots = Vec::new();
        for i in 0..4000u32 {
            slots.push(TestSlot { key: key * 7919, hint: i, window: if i % 97 == 5 { 1 } else { 0 }, vector: vector(&mut next) });
            key += 1;
        }
        let extras = if b == 1 { (0..50).map(|i| (i * 13, 5000 + i)).collect() } else { Vec::new() };
        books.push(TestBook { name: format!("id:{}", 100 + b), slots, extras, foreign: Vec::new() });
    }
    let base_path = dir.with_extension("base.oxv");
    let delta_path = dir.with_extension("delta.oxv");
    let base = TestSegment { dims, codec, delta: false, from: 0, to: 1, tag: "t1".into(), books, occurrences: Vec::new(), tombstones: Vec::new() };
    write_segment(&base_path, &base).expect("base");
    // the delta: new slots in a new book and one old book, foreign records of base slots, snapshots
    let mut dbooks = Vec::new();
    for (bi, name) in ["id:101", "id:200"].iter().enumerate() {
        let mut slots = Vec::new();
        for i in 0..3000u32 {
            slots.push(TestSlot { key: key * 7919, hint: 9000 + i, window: 0, vector: vector(&mut next) });
            key += 1;
        }
        let foreign = (0..40u64).map(|i| ((1 + i * 31 + bi as u64) * 7919, 7000 + i as u32)).collect();
        dbooks.push(TestBook { name: name.to_string(), slots, extras: Vec::new(), foreign });
    }
    let mut occurrences = Vec::new();
    for i in 0..30u64 {
        let k = (1 + i * 101) * 7919;
        occurrences.push((k, 0, 100 + i as u32, 0, false));
        occurrences.push((k, 1, 200 + i as u32, (i % 3) as u8, false));
        occurrences.push((k, 1, 300 + i as u32, 0, i % 4 == 0));
    }
    let delta = TestSegment { dims, codec, delta: true, from: 1, to: 2, tag: "t2".into(), books: dbooks, occurrences, tombstones: vec![7919 * 3, 7919 * 4] };
    write_segment(&delta_path, &delta).expect("delta");
    let links: Vec<Option<(u16, u32)>> = (0..2u64).flat_map(|bi| (0..40u64).map(move |i| {
        let slot = (i * 31 + bi) as u32;
        if i % 9 == 8 { None } else { Some((0u16, slot)) }
    })).collect();
    let dead_base: Vec<u32> = (0..20000).step_by(333).collect();
    let dead_delta: Vec<u32> = vec![5, 77, 4000];
    seforim_vectors::set::write_test_set(dir, 2, &[(&base_path, dead_base, None), (&delta_path, dead_delta, Some(links))]).expect("set");
    std::fs::remove_file(base_path).ok();
    std::fs::remove_file(delta_path).ok();
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    match args[1].as_str() {
        // the install / compact / verify parity (OxvInstallParityCheck.cs)
        "gen-release" => return install_parity::gen_release(Path::new(&args[2]), &args[3]),
        "steps" => return install_parity::run(&args[2], Path::new(&args[3]), Path::new(&args[4]), Path::new(&args[5])),
        "lock-hold" => return install_parity::lock_hold(Path::new(&args[2]), args[3].parse().expect("seconds")),
        "lock-try" => return install_parity::lock_try(Path::new(&args[2])),
        _ => {}
    }
    if args[1] == "gen" {
        gen(Path::new(&args[2]), &args[3]);
        return;
    }
    let (dir, queries, out_path) = (Path::new(&args[1]), &args[2], &args[3]);
    let t = Instant::now();
    let set = SegmentSet::open(dir).expect("open");
    eprintln!("time open rust {:.1} ms", t.elapsed().as_secs_f64() * 1e3);
    let mut out = String::new();
    let info = set.info(None);
    writeln!(out, "set gen {} recovered {} dims {} codec {} libver {} tag {} live {} dead {} books {} bytes {}", info.generation, info.recovered_from_previous, info.dims, info.codec, info.library_version, info.library_release_tag, info.slots_live, info.slots_dead, info.books, info.bytes_on_disk).unwrap();
    for s in &info.segments {
        writeln!(out, "segment {} {} {} {} {} {} {} {} {}", s.file, s.kind, s.from_library_version, s.to_library_version, s.slots, s.slots_dead, s.foreign, s.foreign_unresolved, s.size).unwrap();
        let file = OxvFile::open(&dir.join(&s.file)).expect("segment");
        let oi = file.info();
        writeln!(out, "oxv {} {} {} {} {} {} {} {} {} {} {} {}", oi.format, oi.kind, oi.dims, oi.codec, oi.library_release_tag, oi.from_library_version, oi.to_library_version, oi.slots, oi.extras, oi.occurrences, oi.foreign, oi.tombstones).unwrap();
        for b in &oi.books {
            writeln!(out, "book {} {} {}", b.name, b.records, b.lines).unwrap();
        }
        let n = file.slot_count();
        let mut samples: Vec<u32> = (0..n).step_by((n as usize / 200).max(1)).collect();
        if n > 0 {
            samples.push(n - 1);
        }
        for slot in samples {
            let v = file.vector(slot);
            writeln!(out, "vector {slot} {}", v.iter().map(|x| format!("{:08x}", x.to_bits())).collect::<Vec<_>>().join("")).unwrap();
        }
    }
    let mut names = set.book_names();
    names.sort();
    let small: HashSet<String> = names.iter().take(3).cloned().collect();
    let mid: HashSet<String> = names.iter().step_by(50).cloned().collect();
    let bytes = std::fs::read(queries).expect("queries");
    let floats: Vec<f32> = bytes.chunks_exact(4).map(|c| f32::from_le_bytes(c.try_into().unwrap())).collect();
    let dims = set.dims();
    let penalties = ScanPenalties { window: 0.04, alias: 0.04 };
    let (mut total_ms, mut after_first) = (0f64, 0f64);
    for (qi, q) in floats.chunks_exact(dims).enumerate() {
        let modes: [(&str, usize, Option<&HashSet<String>>, usize); 6] =
            [("all", 150, None, 0), ("k1", 1, None, 0), ("k2000", 2000, None, 0), ("small", 150, Some(&small), 0), ("mid", 150, Some(&mid), 0), ("one-thread", 150, None, 1)];
        for (name, k, books, threads) in modes {
            let threads = if threads == 0 { seforim_vectors::scan::default_scan_threads() } else { threads };
            let t = Instant::now();
            let hits = set.scan(q, &ScanRequest { top_k: k, books, threads }, penalties, None).expect("scan");
            let ms = t.elapsed().as_secs_f64() * 1e3;
            total_ms += ms;
            if qi > 0 {
                after_first += ms;
            }
            eprintln!("time query {qi} {name} rust {ms:.2} ms");
            writeln!(out, "scan {qi} {name} {}", hits.len()).unwrap();
            for h in &hits {
                hit_line(&mut out, h);
            }
            if name == "all" {
                let slots: Vec<SlotRef> = hits.iter().take(50).map(|h| SlotRef { seg: h.seg, slot: h.slot, key: h.key }).collect();
                let scores = set.score_slots(&[q], &slots, None).expect("score");
                writeln!(out, "scores {}", scores[0].iter().map(|s| s.map_or("-".into(), |v| format!("{:08x}", v.to_bits()))).collect::<Vec<_>>().join(" ")).unwrap();
                // the "also" path: the hits' slots past the top 10, weighed beside a k 10 scan
                let also: Vec<SlotRef> = hits.iter().skip(10).take(40).map(|h| SlotRef { seg: h.seg, slot: h.slot, key: h.key }).collect();
                let merged = set.scan_with(q, &ScanRequest { top_k: 10, books: Some(&small), threads }, &also, penalties, None).expect("scan_with");
                writeln!(out, "also {qi} {}", merged.len()).unwrap();
                for h in &merged {
                    hit_line(&mut out, h);
                }
            }
        }
    }
    eprintln!("time scans total rust {total_ms:.1} ms, after the first query {after_first:.1} ms");
    std::fs::write(out_path, out).expect("write");
}
