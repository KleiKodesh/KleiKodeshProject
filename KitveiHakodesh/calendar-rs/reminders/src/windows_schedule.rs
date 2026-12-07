//! Windows' notification schedule (WinRT ToastNotificationManager), as WindowsReminders.cs uses it.

use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::DateTime;
use windows::UI::Notifications::{
    ScheduledToastNotification, ToastNotification, ToastNotificationManager, ToastNotifier,
};
use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
use windows::Win32::System::Time::{
    FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTimeEx, TzSpecificLocalTimeToSystemTimeEx,
};
use windows::core::{GUID, HSTRING};
use winreg::RegKey;
use winreg::enums::HKEY_CURRENT_USER;

use crate::{APP_ID, LocalTime, Reminder, ReminderError, confirmation_xml, content_xml, normalized, read_back};

fn err(e: windows::core::Error) -> ReminderError {
    ReminderError::Windows(format!("{} (0x{:08X})", e.message(), e.code().0).trim().to_string())
}

fn io(e: std::io::Error) -> ReminderError {
    ReminderError::Windows(e.to_string())
}

pub fn list(from: (i32, u32, u32), to: (i32, u32, u32)) -> Result<Vec<Reminder>, ReminderError> {
    let start = LocalTime { year: from.0, month: from.1, day: from.2, hour: 0, minute: 0 };
    let last = LocalTime { year: to.0, month: to.1, day: to.2, hour: 0, minute: 0 };
    if !start.valid() || !last.valid() {
        return Err(ReminderError::BadDate);
    }
    let mut out = Vec::new();
    for toast in notifier()?.GetScheduledToastNotifications().map_err(err)? {
        let at = to_local(toast.DeliveryTime().map_err(err)?)?;
        // From the start of `from` to the end of `to` (minutes do not matter: whole days).
        let day = (at.year, at.month, at.day);
        if day < from || day > to {
            continue;
        }
        out.push(read(&toast, at)?);
    }
    out.sort_by_key(|r| r.time.format());
    Ok(out)
}

pub fn save(reminder: &Reminder) -> Result<Reminder, ReminderError> {
    if reminder.time <= now()? {
        return Err(ReminderError::Past);
    }
    let notifier = notifier()?;
    if !reminder.id.is_empty() {
        remove(&notifier, &reminder.id)?;
    }
    // Windows refuses longer ids (0x803E0120).
    let id = if reminder.id.is_empty() { new_id()? } else { reminder.id.clone() };
    let saved = normalized(reminder, &id);
    let toast =
        ScheduledToastNotification::CreateScheduledToastNotification(&xml(&content_xml(&saved))?, to_utc(&saved.time)?)
            .map_err(err)?;
    toast.SetId(&HSTRING::from(&id)).map_err(err)?;
    toast.SetTag(&HSTRING::from(&id)).map_err(err)?;
    if !has_shown_notification() {
        let first = ToastNotification::CreateToastNotification(&xml(&confirmation_xml(&reminder.title, &saved.time))?)
            .map_err(err)?;
        notifier.Show(&first).map_err(err)?;
    }
    notifier.AddToSchedule(&toast).map_err(err)?;
    Ok(saved)
}

pub fn delete(id: &str) -> Result<(), ReminderError> {
    remove(&notifier()?, id)
}

fn remove(notifier: &ToastNotifier, id: &str) -> Result<(), ReminderError> {
    for toast in notifier.GetScheduledToastNotifications().map_err(err)? {
        if toast.Id().map_err(err)? == *id {
            notifier.RemoveFromSchedule(&toast).map_err(err)?;
        }
    }
    Ok(())
}

fn read(toast: &ScheduledToastNotification, at: LocalTime) -> Result<Reminder, ReminderError> {
    let content = toast.Content().map_err(err)?;
    let nodes = content.GetElementsByTagName(&HSTRING::from("text")).map_err(err)?;
    let mut texts = Vec::new();
    for i in 0..nodes.Length().map_err(err)? {
        texts.push(nodes.Item(i).map_err(err)?.InnerText().map_err(err)?.to_string());
    }
    let launch = content
        .DocumentElement()
        .and_then(|e| e.GetAttribute(&HSTRING::from("launch")))
        .map(|h| h.to_string())
        .unwrap_or_default();
    Ok(read_back(&toast.Id().map_err(err)?.to_string(), at, &launch, &texts))
}

/// The XML as Windows parses it (also what the parity test compares).
pub(crate) fn xml(text: &str) -> Result<XmlDocument, ReminderError> {
    let doc = XmlDocument::new().map_err(err)?;
    doc.LoadXml(&HSTRING::from(text)).map_err(err)?;
    Ok(doc)
}

pub(crate) fn get_xml(text: &str) -> Result<String, ReminderError> {
    Ok(xml(text)?.GetXml().map_err(err)?.to_string())
}

/// Like Guid.NewGuid().ToString("N")[..12].
fn new_id() -> Result<String, ReminderError> {
    let g = GUID::new().map_err(err)?;
    Ok(format!("{:08x}{:04x}", g.data1, g.data2))
}

/// Windows keeps notification settings for an app once it has shown a notification.
fn has_shown_notification() -> bool {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(format!(r"Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\{APP_ID}"))
        .is_ok()
}

fn notifier() -> Result<ToastNotifier, ReminderError> {
    ensure_registered()?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID)).map_err(err)
}

/// The app id Windows needs to show the notifications (name and icon), per user.
fn ensure_registered() -> Result<(), ReminderError> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(format!(r"Software\Classes\AppUserModelId\{APP_ID}"))
        .map_err(io)?;
    if key.get_value::<String, _>("DisplayName").is_err() {
        key.set_value("DisplayName", &"כתבי הקודש").map_err(io)?;
    }
    Ok(())
}

fn system_time(t: &LocalTime) -> SYSTEMTIME {
    SYSTEMTIME {
        wYear: t.year as u16,
        wMonth: t.month as u16,
        wDay: t.day as u16,
        wHour: t.hour as u16,
        wMinute: t.minute as u16,
        ..Default::default()
    }
}

/// A local time as Windows' DateTime (UTC, 100 ns since 1601), with that date's DST.
fn to_utc(t: &LocalTime) -> Result<DateTime, ReminderError> {
    let mut utc = SYSTEMTIME::default();
    let mut ft = FILETIME::default();
    unsafe {
        TzSpecificLocalTimeToSystemTimeEx(None, &system_time(t), &mut utc).map_err(err)?;
        SystemTimeToFileTime(&utc, &mut ft).map_err(err)?;
    }
    Ok(DateTime { UniversalTime: ((ft.dwHighDateTime as i64) << 32) | ft.dwLowDateTime as i64 })
}

fn to_local(d: DateTime) -> Result<LocalTime, ReminderError> {
    let ft = FILETIME { dwLowDateTime: d.UniversalTime as u32, dwHighDateTime: (d.UniversalTime >> 32) as u32 };
    let (mut utc, mut local) = (SYSTEMTIME::default(), SYSTEMTIME::default());
    unsafe {
        FileTimeToSystemTime(&ft, &mut utc).map_err(err)?;
        SystemTimeToTzSpecificLocalTimeEx(None, &utc, &mut local).map_err(err)?;
    }
    Ok(LocalTime {
        year: local.wYear as i32,
        month: local.wMonth as u32,
        day: local.wDay as u32,
        hour: local.wHour as u32,
        minute: local.wMinute as u32,
    })
}

/// Now, to the minute; a reminder must be later (C#: at <= DateTime.Now is "past").
fn now() -> Result<LocalTime, ReminderError> {
    let local = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    Ok(LocalTime {
        year: local.wYear as i32,
        month: local.wMonth as u32,
        day: local.wDay as u32,
        hour: local.wHour as u32,
        minute: local.wMinute as u32,
    })
}
