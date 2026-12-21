//! Reads books from stdin and writes the engine's chunk keys for each to stdout.
//! Per book in (little-endian): u32 rows (u32::MAX ends), per row u32 length + content bytes,
//! u32 notes, per note i64 line_index, i64 char_pos, u8 has_marker, u32 length + body (UTF-8).
//! Per book out: u64 nanoseconds spent in `book_column_values`, u32 rows, per row u32 count + u64 keys.
use seforim_vectors::chunker::{book_column_values, BookNote};
use std::io::{BufReader, BufWriter, Read, Write};

fn u32_of(r: &mut impl Read) -> u32 {
    let mut b = [0u8; 4];
    r.read_exact(&mut b).unwrap();
    u32::from_le_bytes(b)
}

fn i64_of(r: &mut impl Read) -> i64 {
    let mut b = [0u8; 8];
    r.read_exact(&mut b).unwrap();
    i64::from_le_bytes(b)
}

fn bytes_of(r: &mut impl Read) -> Vec<u8> {
    let n = u32_of(r) as usize;
    let mut v = vec![0u8; n];
    r.read_exact(&mut v).unwrap();
    v
}

fn main() {
    let mut input = BufReader::with_capacity(1 << 20, std::io::stdin().lock());
    let mut output = BufWriter::with_capacity(1 << 20, std::io::stdout().lock());
    loop {
        let rows = u32_of(&mut input);
        if rows == u32::MAX {
            break;
        }
        let content: Vec<Vec<u8>> = (0..rows).map(|_| bytes_of(&mut input)).collect();
        let note_count = u32_of(&mut input);
        let notes: Vec<BookNote> = (0..note_count)
            .map(|_| {
                let line_index = i64_of(&mut input);
                let char_pos = i64_of(&mut input);
                let mut m = [0u8; 1];
                input.read_exact(&mut m).unwrap();
                let body = String::from_utf8(bytes_of(&mut input)).unwrap();
                BookNote { line_index, char_pos, has_marker: m[0] != 0, body }
            })
            .collect();
        let refs: Vec<&[u8]> = content.iter().map(Vec::as_slice).collect();
        let t = std::time::Instant::now();
        let keys = book_column_values(&refs, &notes);
        let ns = t.elapsed().as_nanos() as u64;
        output.write_all(&ns.to_le_bytes()).unwrap();
        output.write_all(&(keys.len() as u32).to_le_bytes()).unwrap();
        for row in keys {
            output.write_all(&(row.len() as u32).to_le_bytes()).unwrap();
            for k in row {
                output.write_all(&k.to_le_bytes()).unwrap();
            }
        }
        output.flush().unwrap();
    }
}
