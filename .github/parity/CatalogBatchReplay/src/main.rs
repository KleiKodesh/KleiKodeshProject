//! Replays the catalog build's real document batches (dumped by the bench rig: a 4-byte
//! little-endian length, then the batch bytes, repeated) through DocWriter::add_batch, with
//! the catalog schema the host declares. Commits every 30 batches like the build's interim
//! commits, then the final commit and the merge. Usage: catalog-batch-replay <spec.json>
//! <batches.bin> <index dir>
use std::time::Instant;

use seforim_engine::index::documents::DocIndex;
use seforim_engine::index::schema::SchemaSpec;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let spec = std::fs::read_to_string(&args[1]).expect("spec");
    let batches = std::fs::read(&args[2]).expect("batches");
    let dir = std::path::Path::new(&args[3]);
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).unwrap();

    let index = DocIndex::create(dir, SchemaSpec::from_json(&spec).expect("schema")).expect("create");
    let mut writer = index.writer(128 * 1024 * 1024, 0).expect("writer");
    let start = Instant::now();
    let (mut at, mut count, mut docs) = (0usize, 0usize, 0usize);
    while at + 4 <= batches.len() {
        let len = u32::from_le_bytes(batches[at..at + 4].try_into().unwrap()) as usize;
        at += 4;
        docs += writer.add_batch(&batches[at..at + len]).expect("add_batch");
        at += len;
        count += 1;
        if count % 30 == 0 {
            writer.commit(None).expect("commit");
        }
    }
    let added = start.elapsed();
    writer.commit(Some("replay")).expect("final commit");
    let committed = start.elapsed();
    writer.merge_all().expect("merge");
    println!(
        "REPLAY {count} batches, {docs} docs: add {:.1}s, final commit {:.1}s, merge {:.1}s",
        added.as_secs_f64(),
        (committed - added).as_secs_f64(),
        (start.elapsed() - committed).as_secs_f64()
    );
}
