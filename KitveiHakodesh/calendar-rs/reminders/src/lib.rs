//! One-off reminders kept by Windows itself, shared with Kitvei Hakodesh: each is a scheduled
//! notification under the app's id (`KleiKodesh.KitveiHakodesh`), which Windows shows at its time even
//! when no app is running. There is no file: Windows' schedule is the list, so a reminder set here
//! shows in the app's calendar and the other way round. A reminder leaves the list once it has fired.
//! A port of Core's `Reminders/WindowsReminders.cs`; the notification's XML is checked against it
//! (tests/parity.rs, on Windows).

#[cfg(windows)]
mod windows_schedule;

/// XML as Windows reads it back (XmlDocument.LoadXml, GetXml): what tests/parity.rs compares.
#[cfg(windows)]
#[doc(hidden)]
pub fn windows_xml(text: &str) -> Result<String, ReminderError> {
    windows_schedule::get_xml(text)
}

/// The app's id in Windows' notifications (the installer and Kitvei Hakodesh register the same one).
pub const APP_ID: &str = "KleiKodesh.KitveiHakodesh";

/// A one-off reminder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reminder {
    /// Its id in Windows' schedule; empty for a new one.
    pub id: String,
    pub title: String,
    /// A second line under the title (optional).
    pub note: String,
    /// Local date and time it fires.
    pub time: LocalTime,
    /// One of [`SOUNDS`]' names, or "none".
    pub sound: String,
    /// "brief" (slides away), "reminder" (stays until closed), "alarm" (stays, sound repeats).
    pub style: String,
    /// A snooze button (5/10/30/60 minutes) beside "close".
    pub snooze: bool,
}

/// A local date and time, to the minute.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct LocalTime {
    pub year: i32,
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
}

impl LocalTime {
    /// yyyy-MM-ddTHH:mm, as Kitvei Hakodesh writes it.
    pub fn parse(s: &str) -> Option<LocalTime> {
        let b = s.as_bytes();
        if b.len() != 16 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' {
            return None;
        }
        let n = |r: std::ops::Range<usize>| {
            s[r.clone()].bytes().all(|c| c.is_ascii_digit()).then(|| s[r].parse::<u32>().ok()).flatten()
        };
        let t =
            LocalTime { year: n(0..4)? as i32, month: n(5..7)?, day: n(8..10)?, hour: n(11..13)?, minute: n(14..16)? };
        t.valid().then_some(t)
    }

    pub fn valid(&self) -> bool {
        let dim = match self.month {
            2 if (self.year % 4 == 0 && self.year % 100 != 0) || self.year % 400 == 0 => 29,
            2 => 28,
            4 | 6 | 9 | 11 => 30,
            1..=12 => 31,
            _ => return false,
        };
        self.year >= 1 && (1..=dim).contains(&self.day) && self.hour < 24 && self.minute < 60
    }

    pub fn format(&self) -> String {
        format!("{:04}-{:02}-{:02}T{:02}:{:02}", self.year, self.month, self.day, self.hour, self.minute)
    }
}

/// The sounds offered: our name -> Windows' sound. The looping ones repeat, alarm style only.
pub const SOUNDS: [(&str, &str); 8] = [
    ("default", "ms-winsoundevent:Notification.Default"),
    ("reminder", "ms-winsoundevent:Notification.Reminder"),
    ("sms", "ms-winsoundevent:Notification.SMS"),
    ("mail", "ms-winsoundevent:Notification.Mail"),
    ("im", "ms-winsoundevent:Notification.IM"),
    ("alarm", "ms-winsoundevent:Notification.Looping.Alarm"),
    ("alarm2", "ms-winsoundevent:Notification.Looping.Alarm2"),
    ("call", "ms-winsoundevent:Notification.Looping.Call"),
];

fn looping(sound: &str) -> bool {
    matches!(sound, "alarm" | "alarm2" | "call")
}

fn sound_uri(sound: &str) -> Option<&'static str> {
    SOUNDS.iter().find(|(n, _)| *n == sound).map(|(_, u)| *u)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReminderError {
    BadDate,
    /// The time has passed.
    Past,
    /// Windows refused, or this is not Windows.
    Windows(String),
}

/// The reminders still to come between two dates (both included), by time.
pub fn list(from: (i32, u32, u32), to: (i32, u32, u32)) -> Result<Vec<Reminder>, ReminderError> {
    #[cfg(windows)]
    return windows_schedule::list(from, to);
    #[cfg(not(windows))]
    {
        let _ = (from, to);
        Err(not_windows())
    }
}

/// Adds a reminder, or replaces the one with its id. Returns it as saved, with its id.
pub fn save(reminder: &Reminder) -> Result<Reminder, ReminderError> {
    if !reminder.time.valid() {
        return Err(ReminderError::BadDate);
    }
    #[cfg(windows)]
    return windows_schedule::save(reminder);
    #[cfg(not(windows))]
    Err(not_windows())
}

pub fn delete(id: &str) -> Result<(), ReminderError> {
    #[cfg(windows)]
    return windows_schedule::delete(id);
    #[cfg(not(windows))]
    {
        let _ = id;
        Err(not_windows())
    }
}

#[cfg(not(windows))]
fn not_windows() -> ReminderError {
    ReminderError::Windows("reminders need Windows".into())
}

/// Options checked: an unknown sound or style falls back; a repeating sound only in alarm style.
pub fn normalized(r: &Reminder, id: &str) -> Reminder {
    let style =
        if matches!(r.style.as_str(), "brief" | "reminder" | "alarm") { r.style.clone() } else { "reminder".into() };
    let mut sound = if r.sound == "none" || sound_uri(&r.sound).is_some() { r.sound.clone() } else { "default".into() };
    if looping(&sound) && style != "alarm" {
        sound = "default".into();
    }
    Reminder {
        id: id.to_string(),
        title: r.title.trim().to_string(),
        note: r.note.trim().to_string(),
        time: r.time,
        sound,
        style,
        snooze: r.snooze,
    }
}

/// SecurityElement.Escape.
fn x(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&apos;"),
            '&' => o.push_str("&amp;"),
            c => o.push(c),
        }
    }
    o
}

/// "Open calendar" and "open Kitvei Hakodesh": links of the app's kitveihakodeshapp:// scheme.
const OPEN_BUTTONS: &str = concat!(
    "<action activationType=\"protocol\" arguments=\"kitveihakodeshapp://calendar\" content=\"פתח לוח שנה\"/>",
    "<action activationType=\"protocol\" arguments=\"kitveihakodeshapp://open\" content=\"פתח כתבי הקודש\"/>"
);

/// The notification of a normalized reminder: title, time, note; sound, style and buttons as
/// chosen; the options ride in the launch attribute (kk-reminder|sound|style|snooze), which is how
/// Kitvei Hakodesh reads them back.
pub fn content_xml(r: &Reminder) -> String {
    let title = x(if r.title.is_empty() { "תזכורת" } else { &r.title });
    let scenario = if r.style == "brief" { String::new() } else { format!(" scenario=\"{}\"", r.style) };
    let launch = format!("kk-reminder|{}|{}|{}", r.sound, r.style, r.snooze as u8);
    let mut s = format!("<toast launch=\"{}\"{scenario}><visual><binding template=\"ToastGeneric\">", x(&launch));
    s += &format!("<text>{title}</text><text>{:02}:{:02}</text>", r.time.hour, r.time.minute);
    if !r.note.is_empty() {
        s += &format!("<text>{}</text>", x(&r.note));
    }
    s += "</binding></visual>";
    match sound_uri(&r.sound) {
        Some(uri) if r.sound != "none" => {
            s += &format!("<audio src=\"{uri}\"{}/>", if looping(&r.sound) { " loop=\"true\"" } else { "" })
        }
        _ => s += "<audio silent=\"true\"/>",
    }
    if r.snooze {
        s += "<actions><input id=\"snoozeTime\" type=\"selection\" defaultInput=\"10\">";
        for (minutes, label) in [("5", "5 דקות"), ("10", "10 דקות"), ("30", "חצי שעה"), ("60", "שעה")]
        {
            s += &format!("<selection id=\"{minutes}\" content=\"{label}\"/>");
        }
        s += "</input><action activationType=\"system\" arguments=\"snooze\" hint-inputId=\"snoozeTime\" content=\"נודניק\"/>";
        s += OPEN_BUTTONS;
        s += "<action activationType=\"system\" arguments=\"dismiss\" content=\"סגור\"/></actions>";
    } else {
        // Open buttons always; a reminder or alarm also needs a button to be closed with.
        s += "<actions>";
        s += OPEN_BUTTONS;
        if r.style != "brief" {
            s += "<action activationType=\"system\" arguments=\"dismiss\" content=\"סגור\"/>";
        }
        s += "</actions>";
    }
    s += "</toast>";
    s
}

/// "Reminder set": the title and when, shown once, the first time (Windows delivers scheduled
/// notifications only for an app that has shown one).
pub fn confirmation_xml(title: &str, at: &LocalTime) -> String {
    format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>התזכורת נקבעה</text><text>{} · {:02}/{:02} {:02}:{:02}</text></binding></visual><audio silent=\"true\"/></toast>",
        x(title.trim()),
        at.day,
        at.month,
        at.hour,
        at.minute
    )
}

/// A notification's options back from its launch attribute and text lines.
pub fn read_back(id: &str, time: LocalTime, launch: &str, texts: &[String]) -> Reminder {
    let options: Vec<&str> = launch.split('|').collect();
    let option = |i: usize, fallback: &str| {
        options.get(i).filter(|o| !o.is_empty()).map_or(fallback.to_string(), |o| o.to_string())
    };
    Reminder {
        id: id.to_string(),
        title: texts.first().cloned().unwrap_or_default(),
        note: texts.get(2).cloned().unwrap_or_default(),
        time,
        sound: option(1, "default"),
        style: option(2, "reminder"),
        snooze: option(3, "0") == "1",
    }
}
