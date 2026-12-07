//! The daily-learning log the calendar shares with Kitvei Hakodesh: `לימוד יומי.csv` in the folder
//! the user picked (registry `HKCU\Software\VB and VBA Program Settings\KitveiHakodesh\DailyLearning`,
//! value `LogFolder`). A port of Core's `DailyLearning/DailyLearningLog.cs`; `tests/parity.rs` runs
//! the same steps through the C# code and compares every answer and every byte of the file.
//!
//! The file is kept so the user can EDIT it in Excel, one row per learned cycle of a day:
//! `Hebrew date, cycle, place, times, review 1, review 2, review 3, review 4`, then the user's own
//! columns. Whatever Excel or LibreOffice do to it is accepted (re-sorted rows, Windows-1255, ';' or
//! tabs, quoted cells, notes with line breaks, a renamed header): every record not changed is
//! written back exactly as it was, a changed row rewrites only its count cells, and new rows go in by
//! date. One day is read by halving the file while it is as this process last wrote it; after an
//! outside edit (or a write by Kitvei Hakodesh) it is read whole.

pub mod hebrew_date;

use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

pub use hebrew_date::{day_key, iso_day_key};

pub const FILE_NAME: &str = "לימוד יומי.csv";
const HEADER: &str = "תאריך,לימוד,מקום,פעמים,חזרה ראשונה - לאחר יום,חזרה שנייה - לאחר שבוע,חזרה שלישית - לאחר חודש,חזרה רביעית - לאחר שלושה חודשים";
/// The count columns: times (0) and reviews 1..4.
pub const REVIEW_COUNT: usize = 4;
const COUNT_COLUMNS: usize = REVIEW_COUNT + 1;
/// Columns before the counts: date, cycle, place.
const FIRST_COUNT: usize = 3;
/// What .NET's StreamWriter.WriteLine ends a line with (Environment.NewLine).
const NEWLINE: &str = if cfg!(windows) { "\r\n" } else { "\n" };

/// A cycle's portion of a day: how many times it was learned, and each review's own count.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mark {
    pub cycle: String,
    pub times: i32,
    /// Reviews 1..4 (index 0..3).
    pub reviews: Vec<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LogError {
    /// The user has not chosen a folder.
    NoFolder,
    /// Open in another program (usually Excel; LibreOffice's lock file counts too).
    Locked,
    /// Moving the log: the new folder already has one.
    Exists,
    BadReview,
    BadDate,
    Other(String),
}

/// Reply of every op: the day's marks, the file, or why it failed.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LogResult {
    pub marks: Vec<Mark>,
    /// The log file; None while the user has not chosen a folder.
    pub path: Option<PathBuf>,
    pub error: Option<LogError>,
}

/// Where the folder setting is kept.
pub trait FolderSetting {
    fn get(&self) -> String;
    fn set(&self, folder: &str) -> io::Result<()>;
}

/// The setting Kitvei Hakodesh uses (HKCU; nothing off Windows).
pub struct Registry;

#[cfg(windows)]
const SUBKEY: &str = r"Software\VB and VBA Program Settings\KitveiHakodesh\DailyLearning";

impl FolderSetting for Registry {
    #[cfg(windows)]
    fn get(&self) -> String {
        use winreg::{RegKey, enums::HKEY_CURRENT_USER};
        RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(SUBKEY)
            .and_then(|k| k.get_value::<String, _>("LogFolder"))
            .unwrap_or_default()
    }
    #[cfg(windows)]
    fn set(&self, folder: &str) -> io::Result<()> {
        use winreg::{RegKey, enums::HKEY_CURRENT_USER};
        RegKey::predef(HKEY_CURRENT_USER).create_subkey(SUBKEY)?.0.set_value("LogFolder", &folder)
    }
    #[cfg(not(windows))]
    fn get(&self) -> String {
        String::new()
    }
    #[cfg(not(windows))]
    fn set(&self, _: &str) -> io::Result<()> {
        Ok(())
    }
}

/// One process-wide gate (the C# `Gate`), and the file and its write time right after this process
/// last wrote it (sorted, UTF-8, ',').
static GATE: Mutex<Option<(PathBuf, SystemTime)>> = Mutex::new(None);

pub struct Log<S: FolderSetting = Registry> {
    pub setting: S,
}

impl Default for Log<Registry> {
    fn default() -> Self {
        Log { setting: Registry }
    }
}

impl<S: FolderSetting> Log<S> {
    pub fn folder(&self) -> String {
        self.setting.get()
    }

    pub fn current_path(&self) -> Option<PathBuf> {
        let folder = self.folder();
        (!folder.is_empty()).then(|| Path::new(&folder).join(FILE_NAME))
    }

    /// The marks of one day (a day key, yyyymmdd).
    pub fn day(&self, day: i32) -> LogResult {
        let path = self.current_path();
        let mut result = LogResult { path: path.clone(), ..Default::default() };
        let Some(path) = path else { return result };
        if !path.is_file() || !valid_day(day) {
            return result;
        }
        let gate = GATE.lock().unwrap_or_else(|e| e.into_inner());
        let rows = (|| -> io::Result<Vec<Row>> {
            let own = gate
                .as_ref()
                .is_some_and(|(p, t)| *p == path && fs::metadata(&path).and_then(|m| m.modified()).ok() == Some(*t));
            if own {
                rows_of_day(&mut BufReader::new(File::open(&path)?), day)
            } else {
                Ok(read_all(&path)?.records.into_iter().filter(|r| r.day == day).collect())
            }
        })();
        drop(gate);
        match rows {
            Ok(rows) => result.marks = marks_of(&rows),
            Err(e) => result.error = Some(io_error(&e)),
        }
        result
    }

    /// The marks of several days, in the order asked.
    pub fn days(&self, days: &[i32]) -> Vec<LogResult> {
        days.iter().map(|&d| self.day(d)).collect()
    }

    /// One more time learned - the portion itself (`review` 0) or one of its reviews (1..4), on the
    /// portion's own day - and returns that day.
    pub fn mark(&self, day: i32, cycle: &str, place: &str, review: usize) -> LogResult {
        if review > REVIEW_COUNT {
            return LogResult { error: Some(LogError::BadReview), ..Default::default() };
        }
        self.rewrite(day, |rows| {
            if let Some(at) = rows.iter().position(|r| r.day == day && r.cycle == cycle) {
                let n = rows[at].counts[review].wrapping_add(1);
                rows[at] = rows[at].with_count(review, n);
                return;
            }
            // New row by date: after the last row of that day or earlier; existing rows never move.
            let after = rows.iter().rposition(|r| r.day != UNREADABLE && r.day <= day);
            let before = rows.iter().position(|r| r.day != UNREADABLE && r.day > day);
            let at = after.map(|a| a + 1).or(before).unwrap_or(rows.len());
            let mut counts = [0; COUNT_COLUMNS];
            counts[review] = 1;
            let row = Row {
                day,
                hebrew_date: hebrew_date::format(day),
                cycle: cycle.to_string(),
                place: place.to_string(),
                counts,
                raw: None,
                fields: None,
            };
            rows.insert(at, row);
        })
    }

    /// One time fewer of the portion or a review; a row with nothing left goes. Returns the day.
    pub fn unmark(&self, day: i32, cycle: &str, review: usize) -> LogResult {
        if review > REVIEW_COUNT {
            return LogResult { error: Some(LogError::BadReview), ..Default::default() };
        }
        self.rewrite(day, |rows| {
            let Some(at) = rows.iter().position(|r| r.day == day && r.cycle == cycle && r.counts[review] > 0) else {
                return;
            };
            let row = rows[at].with_count(review, rows[at].counts[review] - 1);
            // All counts at 0: the row goes, unless the user wrote something of their own on it.
            if row.counts.iter().any(|&n| n > 0) || row.has_own_cells() {
                rows[at] = row;
            } else {
                rows.remove(at);
            }
        })
    }

    /// Uses another folder; an existing log moves along with it.
    pub fn move_to(&self, folder: &str) -> LogResult {
        let fail = |error| LogResult { path: self.current_path(), error: Some(error), ..Default::default() };
        if folder.trim().is_empty() {
            return fail(LogError::NoFolder);
        }
        let to = Path::new(folder).join(FILE_NAME);
        let moved = (|| -> io::Result<Option<LogError>> {
            fs::create_dir_all(folder)?;
            let _gate = GATE.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(from) = self.current_path().filter(|f| f.is_file())
                && !same_path(&from, &to)
            {
                if to.exists() {
                    return Ok(Some(LogError::Exists));
                }
                move_file(&from, &to)?;
            }
            self.setting.set(folder)?;
            Ok(None)
        })();
        match moved {
            Ok(None) => LogResult { path: Some(to), ..Default::default() },
            Ok(Some(e)) => fail(e),
            Err(e) => fail(io_error(&e)),
        }
    }

    fn rewrite(&self, day: i32, change: impl FnOnce(&mut Vec<Row>)) -> LogResult {
        let Some(path) = self.current_path() else {
            return LogResult { error: Some(LogError::NoFolder), ..Default::default() };
        };
        if !valid_day(day) {
            return LogResult { path: Some(path), error: Some(LogError::BadDate), ..Default::default() };
        }
        let mut temp = path.clone().into_os_string();
        temp.push(".tmp");
        let temp = PathBuf::from(temp);
        let written = (|| -> io::Result<Option<LogError>> {
            let mut gate = GATE.lock().unwrap_or_else(|e| e.into_inner());
            let mut file = if path.exists() {
                read_all(&path)?
            } else {
                LogFile { header: HEADER.to_string(), separator: ',', records: Vec::new() }
            };
            change(&mut file.records);
            let mut text = String::from("\u{feff}");
            text.push_str(&file.header);
            text.push_str(NEWLINE);
            // Every record where it was; only changed rows are re-written.
            for row in &file.records {
                match &row.raw {
                    Some(raw) => text.push_str(raw),
                    None => text.push_str(&row.format(file.separator)),
                }
                text.push_str(NEWLINE);
            }
            File::create(&temp)?.write_all(text.as_bytes())?;
            // Open in another program: Excel locks the file itself; LibreOffice leaves
            // ".~lock.<name>#" beside it instead (its own later save would overwrite this write).
            if open_in_libre_office(&path) {
                let _ = fs::remove_file(&temp);
                return Ok(Some(LogError::Locked));
            }
            if path.exists() {
                drop(open_exclusive(&path)?);
            }
            fs::rename(&temp, &path)?;
            // The halving read needs one ',' line per row, in date order; otherwise read whole.
            *gate = if file.separator == ',' && file.fits_halving_read() {
                Some((path.clone(), fs::metadata(&path)?.modified()?))
            } else {
                None
            };
            Ok(None)
        })();
        match written {
            Ok(None) => self.day(day),
            Ok(Some(e)) => LogResult { path: Some(path), error: Some(e), ..Default::default() },
            Err(e) => {
                let _ = fs::remove_file(&temp);
                LogResult { path: Some(path), error: Some(io_error(&e)), ..Default::default() }
            }
        }
    }
}

/// A row copied twice in Excel counts twice; a count set to 0 is not learned.
fn marks_of(rows: &[Row]) -> Vec<Mark> {
    let mut marks: Vec<Mark> = Vec::new();
    for r in rows {
        let mark = match marks.iter_mut().find(|m| m.cycle == r.cycle) {
            Some(m) => m,
            None => {
                marks.push(Mark { cycle: r.cycle.clone(), times: 0, reviews: vec![0; REVIEW_COUNT] });
                marks.last_mut().unwrap()
            }
        };
        mark.times = mark.times.wrapping_add(r.counts[0]);
        for k in 1..=REVIEW_COUNT {
            mark.reviews[k - 1] = mark.reviews[k - 1].wrapping_add(r.counts[k]);
        }
    }
    marks.retain(|m| m.times > 0 || m.reviews.iter().any(|&n| n > 0));
    marks
}

/// A day key the C# (DateTime) accepts.
fn valid_day(day: i32) -> bool {
    let (y, m, d) = (day / 10000, (day / 100 % 100) as u32, (day % 100) as u32);
    (1..=9999).contains(&y) && iso_day_key(&format!("{y:04}-{m:02}-{d:02}")) == Some(day)
}

fn io_error(e: &io::Error) -> LogError {
    // Sharing / lock violation (Windows).
    if matches!(e.raw_os_error(), Some(32 | 33)) { LogError::Locked } else { LogError::Other(e.to_string()) }
}

/// Fails while another program has the file open (Excel): FileShare.None.
fn open_exclusive(path: &Path) -> io::Result<File> {
    let mut o = OpenOptions::new();
    o.read(true).write(true);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::share_mode(&mut o, 0);
    o.open(path)
}

fn open_in_libre_office(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    path.with_file_name(format!(".~lock.{name}#")).exists()
}

fn same_path(a: &Path, b: &Path) -> bool {
    let full = |p: &Path| std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf()).to_string_lossy().to_uppercase();
    full(a) == full(b)
}

/// File.Move: across volumes too.
fn move_file(from: &Path, to: &Path) -> io::Result<()> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    fs::copy(from, to)?;
    fs::remove_file(from)
}

/// Every record in file order: rows, and lines the app can't read (`UNREADABLE`), which are written
/// back as they were, where they were.
struct LogFile {
    header: String,
    separator: char,
    records: Vec<Row>,
}

impl LogFile {
    /// One line per record (no line break inside a cell) and the rows in date order.
    fn fits_halving_read(&self) -> bool {
        let mut last = 0;
        for r in &self.records {
            let line = r.raw.clone().unwrap_or_else(|| r.format(','));
            if line.contains(['\n', '\r']) {
                return false;
            }
            if r.day == UNREADABLE {
                continue;
            }
            if r.day < last {
                return false;
            }
            last = r.day;
        }
        true
    }
}

/// The text cut into records at line ends outside quotes (a quoted cell may hold a line break).
fn split_records(text: &str) -> Vec<String> {
    let mut records = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '"' {
            quoted = !quoted; // a doubled quote flips twice: still inside
        }
        if !quoted && (c == '\n' || c == '\r') {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            records.push(std::mem::take(&mut current));
            continue;
        }
        current.push(c);
    }
    if !current.is_empty() {
        records.push(current);
    }
    records
}

/// The whole file, in whatever encoding and separator Excel or LibreOffice left it.
fn read_all(path: &Path) -> io::Result<LogFile> {
    let mut bytes = Vec::new();
    File::open(path)?.read_to_end(&mut bytes)?;
    let text = match String::from_utf8(bytes) {
        Ok(t) => t,
        Err(e) => encoding_rs::WINDOWS_1255.decode_without_bom_handling(e.as_bytes()).0.into_owned(),
    };
    let records = split_records(text.trim_start_matches('\u{feff}'));
    let first = records.first().map(String::as_str).unwrap_or("");
    let separator = separator_of(first);
    let first_is_row = Row::parse(first, separator).is_some();
    let header = if first_is_row || first.trim().is_empty() { HEADER.to_string() } else { first.to_string() };
    let mut file = LogFile { header, separator, records: Vec::new() };
    for record in records.iter().skip(if first_is_row { 0 } else { 1 }) {
        if let Some(row) = Row::parse(record, separator) {
            file.records.push(row);
        } else if !record.trim().trim_matches(separator).is_empty() {
            file.records.push(Row::unreadable_line(record));
        }
    }
    Ok(file)
}

/// ',' as written here; Excel in some regions saves ';', LibreOffice may save tabs. Read from the
/// first line (the header).
fn separator_of(line: &str) -> char {
    if line.contains('\t') {
        '\t'
    } else if line.contains(';') && !line.contains(',') {
        ';'
    } else {
        ','
    }
}

/// Halves the sorted (own-written) file down to the day, then reads that day only.
fn rows_of_day(stream: &mut BufReader<File>, day: i32) -> io::Result<Vec<Row>> {
    let (mut low, mut high) = (0u64, stream.get_ref().metadata()?.len());
    // Invariant: every line starting before `low` is earlier than `day`.
    while high - low > 256 {
        let mid = (low + high) / 2;
        stream.seek(SeekFrom::Start(mid))?;
        skip_line(stream)?;
        let line_start = stream.stream_position()?;
        let Some(line) = read_line(stream)? else {
            high = mid;
            continue;
        };
        match Row::parse(&line, ',') {
            Some(row) if row.day >= day => high = mid,
            _ => low = line_start,
        }
    }
    stream.seek(SeekFrom::Start(low))?;
    if low > 0 {
        skip_line(stream)?;
    }
    let mut rows = Vec::new();
    while let Some(line) = read_line(stream)? {
        let Some(row) = Row::parse(&line, ',') else { continue }; // header or a line the app can't read
        if row.day > day {
            break;
        }
        if row.day == day {
            rows.push(row);
        }
    }
    Ok(rows)
}

fn read_byte(stream: &mut BufReader<File>) -> io::Result<Option<u8>> {
    let mut b = [0u8];
    Ok((stream.read(&mut b)? == 1).then_some(b[0]))
}

fn skip_line(stream: &mut BufReader<File>) -> io::Result<()> {
    while let Some(b) = read_byte(stream)? {
        if b == b'\n' {
            break;
        }
    }
    Ok(())
}

fn read_line(stream: &mut BufReader<File>) -> io::Result<Option<String>> {
    let mut bytes = Vec::with_capacity(128);
    let mut end = true;
    while let Some(b) = read_byte(stream)? {
        end = false;
        if b == b'\n' {
            break;
        }
        bytes.push(b);
    }
    if end && bytes.is_empty() {
        return Ok(None);
    }
    let s = String::from_utf8_lossy(&bytes);
    Ok(Some(s.trim_end_matches('\r').trim_start_matches('\u{feff}').to_string()))
}

/// `day` of a line the app can't read (kept as written).
const UNREADABLE: i32 = -1;

/// One record. `day`: the civil day (yyyymmdd) from the Hebrew date. `raw`: the line as read,
/// written back untouched while the row is unchanged. `counts`: times and reviews 1..4. `fields`:
/// the line's columns as read (None for a new row): a changed count rewrites only its own cells.
#[derive(Clone)]
struct Row {
    day: i32,
    hebrew_date: String,
    cycle: String,
    place: String,
    counts: [i32; COUNT_COLUMNS],
    raw: Option<String>,
    fields: Option<Vec<String>>,
}

impl Row {
    fn unreadable_line(line: &str) -> Row {
        Row {
            day: UNREADABLE,
            hebrew_date: String::new(),
            cycle: String::new(),
            place: String::new(),
            counts: [0; COUNT_COLUMNS],
            raw: Some(line.to_string()),
            fields: None,
        }
    }

    fn with_count(&self, index: usize, value: i32) -> Row {
        let mut r = self.clone();
        r.counts[index] = value.max(0);
        r.raw = None;
        r
    }

    /// The user wrote something of their own on the row - past the count columns, or words in a
    /// review cell: the row is theirs to delete.
    fn has_own_cells(&self) -> bool {
        self.fields.as_ref().is_some_and(|f| {
            f.iter().enumerate().any(|(i, c)| {
                if i >= FIRST_COUNT + COUNT_COLUMNS { !c.trim().is_empty() } else { i > FIRST_COUNT && is_words(c) }
            })
        })
    }

    /// Times always as a number; a review cell stays empty until that review is marked, and words
    /// the user wrote in an unmarked review cell stay.
    fn format(&self, separator: char) -> String {
        let mut cells = match &self.fields {
            Some(f) => f.clone(),
            None => vec![self.hebrew_date.clone(), self.cycle.clone(), self.place.clone()],
        };
        while cells.len() < FIRST_COUNT + COUNT_COLUMNS {
            cells.push(String::new());
        }
        for k in 0..COUNT_COLUMNS {
            if k > 0 && self.counts[k] == 0 && is_words(&cells[FIRST_COUNT + k]) {
                continue;
            }
            cells[FIRST_COUNT + k] =
                if k == 0 || self.counts[k] > 0 { self.counts[k].to_string() } else { String::new() };
        }
        // Trailing empty review cells are left off a new row, so it reads like a short line in Excel.
        if self.fields.is_none() {
            while cells.len() > FIRST_COUNT + 1 && cells.last().is_some_and(String::is_empty) {
                cells.pop();
            }
        }
        cells.iter().map(|c| field(c, separator)).collect::<Vec<_>>().join(&separator.to_string())
    }

    /// None for a header or a line whose first column is not a Hebrew date.
    fn parse(line: &str, separator: char) -> Option<Row> {
        let line = line.trim_end_matches('\r');
        let f = split(line, separator);
        if f.len() < 2 {
            return None;
        }
        let day = hebrew_date::parse(&f[0])?;
        // Times: empty or words = learned once, a number = the count (0 = not learned).
        // A review: a number = its count; empty or words = not reviewed.
        let mut counts = [0; COUNT_COLUMNS];
        for (k, count) in counts.iter_mut().enumerate() {
            let cell = f.get(FIRST_COUNT + k).map(|c| c.trim()).unwrap_or("");
            *count = match int(cell) {
                Some(n) => n.max(0),
                None if k == 0 => 1,
                None => 0,
            };
        }
        Some(Row {
            day,
            hebrew_date: f[0].trim().to_string(),
            cycle: f[1].trim().to_string(),
            place: f.get(2).map(|c| c.trim().to_string()).unwrap_or_default(),
            counts,
            raw: Some(line.to_string()),
            fields: Some(f),
        })
    }
}

/// int.TryParse(NumberStyles.Integer, invariant): optional white space and sign, digits.
fn int(cell: &str) -> Option<i32> {
    let t = cell.trim();
    let digits = t.strip_prefix(['+', '-']).unwrap_or(t);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    t.parse().ok()
}

/// A cell with text that is not a count.
fn is_words(cell: &str) -> bool {
    !cell.trim().is_empty() && int(cell).is_none()
}

fn field(value: &str, separator: char) -> String {
    if value.contains([separator, '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\"")) // a line break stays, inside the quotes
    } else {
        value.to_string()
    }
}

fn split(line: &str, separator: char) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' && chars.peek() == Some(&'"') {
                current.push('"');
                chars.next();
            } else if c == '"' {
                quoted = false;
            } else {
                current.push(c);
            }
        } else if c == '"' {
            quoted = true;
        } else if c == separator {
            fields.push(std::mem::take(&mut current));
        } else {
            current.push(c);
        }
    }
    fields.push(current);
    fields
}
