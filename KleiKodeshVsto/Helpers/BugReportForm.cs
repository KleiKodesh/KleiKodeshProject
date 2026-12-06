using KitveiHakodesh.Core.Common.BugReport;
using KitveiHakodeshLib.Common;
using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

namespace KleiKodesh.Helpers
{
    /// <summary>
    /// "Report a problem" from the ribbon (issue #400): the same form as the app's (description, email,
    /// "attach logs"), sent through the same code (KitveiHakodeshLib BugReportHost -> Core BugReport): the
    /// logs are the app root's logs\ plus the add-in's own logs\ beside its dll. Not sent: the zip is saved
    /// on the Desktop and the user is told whom to email it to.
    /// </summary>
    internal sealed class BugReportForm : Form
    {
        const string SupportEmail = "kleikodeshproject@gmail.com";

        readonly TextBox _description = new TextBox();
        readonly TextBox _email = new TextBox();
        readonly CheckBox _attachLogs = new CheckBox();
        readonly Label _error = new Label();
        readonly Button _send = new Button();
        readonly Button _cancel = new Button();

        public static void ShowReport()
        {
            using (var form = new BugReportForm()) form.ShowDialog(new WordOwner());
        }

        BugReportForm()
        {
            bool hebrew = !AddinUiLanguage.IsEnglish;
            Text = T("דיווח על תקלה", "Report a problem");
            RightToLeft = hebrew ? RightToLeft.Yes : RightToLeft.No;
            RightToLeftLayout = hebrew;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = false;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.CenterParent;
            Font = new Font("Segoe UI", 9f);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(460, 400);
            Padding = new Padding(12);

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 9 };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            for (int i = 0; i < 7; i++) layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));

            _description.Multiline = true;
            _description.ScrollBars = ScrollBars.Vertical;
            _description.AcceptsReturn = true;
            _description.MaxLength = BugReportSender.MaxDescriptionLength;
            _description.Dock = DockStyle.Fill;

            _email.MaxLength = BugReportSender.MaxEmailLength;
            _email.RightToLeft = RightToLeft.No;
            _email.Dock = DockStyle.Fill;

            _attachLogs.Text = T("צרף קובצי יומן (לוגים) שיעזרו לאתר את התקלה", "Attach log files that help find the problem");
            _attachLogs.Checked = true;
            _attachLogs.AutoSize = true;

            _error.ForeColor = Color.Firebrick;
            _error.AutoSize = true;

            _send.Text = T("שלח", "Send");
            _send.AutoSize = true;
            _send.Click += async (s, e) => await SendAsync();
            _cancel.Text = T("ביטול", "Cancel");
            _cancel.AutoSize = true;
            _cancel.DialogResult = DialogResult.Cancel;
            CancelButton = _cancel;

            var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
            // RightToLeft flow mirrors under RightToLeftLayout: Send ends up at the reading end either way.
            buttons.Controls.Add(_send);
            buttons.Controls.Add(_cancel);

            layout.Controls.Add(Caption(T("מה קרה?", "What happened?"), bold: true));
            layout.Controls.Add(_description);
            layout.Controls.Add(Caption(T("התיאור יפורסם באופן ציבורי (ללא כתובת המייל). אין לכלול פרטים אישיים.",
                "The description is published publicly (without the email address). Do not include personal details."), bold: true, color: Color.DarkOrange));
            layout.Controls.Add(Caption(T("כתובת מייל לתשובה", "Email address for the reply"), bold: true));
            layout.Controls.Add(_email);
            layout.Controls.Add(_attachLogs);
            layout.Controls.Add(Caption(T("כתובת המייל וקובצי היומן נשמרים בפרטיות ואינם מתפרסמים. שם המשתמש במחשב מוסתר מהיומנים.",
                "The email address and the log files are kept private and are not published. The computer's user name is hidden in the logs."), color: SystemColors.GrayText));
            layout.Controls.Add(_error);
            layout.Controls.Add(buttons);
            Controls.Add(layout);
        }

        static string T(string he, string en) => AddinUiLanguage.T(he, en);

        static Label Caption(string text, bool bold = false, Color? color = null) => new Label
        {
            Text = text,
            AutoSize = true,
            MaximumSize = new Size(430, 0),
            Margin = new Padding(3, 8, 3, 2),
            Font = bold ? new Font("Segoe UI", 9f, FontStyle.Bold) : null,
            ForeColor = color ?? SystemColors.ControlText,
        };

        async System.Threading.Tasks.Task SendAsync()
        {
            string description = _description.Text.Trim();
            string email = _email.Text.Trim();
            if (description.Length == 0) { _error.Text = T("נא לתאר את התקלה.", "Please describe the problem."); return; }
            if (!BugReportSender.IsValidEmail(email)) { _error.Text = T("כתובת המייל אינה תקינה.", "The email address is not valid."); return; }
            _error.Text = "";

            _send.Enabled = _cancel.Enabled = _description.Enabled = _email.Enabled = _attachLogs.Enabled = false;
            _send.Text = T("שולח...", "Sending...");
            UseWaitCursor = true;
            BugReportResult result;
            try
            {
                string version = BugReportHost.InstalledVersion();
                var request = new BugReportRequest
                {
                    Description = description,
                    Email = email,
                    AttachLogs = _attachLogs.Checked,
                    Source = "addin",
                    AppVersion = version,
                    AddinVersion = version.Length > 0 ? version : typeof(BugReportForm).Assembly.GetName().Version?.ToString() ?? "",
                    OfficeVersion = WordVersion(),
                };
                request.ExtraLogFolders.Add(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "logs"));
                result = await BugReportHost.SendAsync(request);
            }
            catch (Exception ex)
            {
                AddinLogFile.Append("commands", "bug report failed: " + ex);
                result = new BugReportResult { Error = ex.Message };
            }
            finally { UseWaitCursor = false; }

            if (!string.IsNullOrEmpty(result.Error)) AddinLogFile.Append("commands", "bug report not sent: " + result.Error);
            string message = result.Sent
                ? (result.Issue > 0
                    ? T($"תודה! הדיווח התקבל (פנייה #{result.Issue}). אישור נשלח לכתובת המייל שלכם, והתשובות יגיעו אליה.",
                        $"Thank you! The report was received (ticket #{result.Issue}). A confirmation was sent to your email, and replies will arrive there.")
                    : T("תודה! הדיווח התקבל. אישור נשלח לכתובת המייל שלכם, והתשובות יגיעו אליה.",
                        "Thank you! The report was received. A confirmation was sent to your email, and replies will arrive there."))
                : !string.IsNullOrEmpty(result.SavedZipPath)
                    ? T($"לא ניתן היה לשלוח את הדיווח כעת. הוא נשמר בשולחן העבודה בקובץ:\n{result.SavedZipPath}\nנא לשלוח את הקובץ כקובץ מצורף לכתובת {SupportEmail}.",
                        $"The report could not be sent right now. It was saved on the Desktop as:\n{result.SavedZipPath}\nPlease email the file as an attachment to {SupportEmail}.")
                    : T($"לא ניתן היה לשלוח את הדיווח ולא לשמור אותו. נא לכתוב לנו לכתובת {SupportEmail}.",
                        $"The report could not be sent or saved. Please write to us at {SupportEmail}.");

            var options = AddinUiLanguage.IsEnglish ? 0 : MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign;
            MessageBox.Show(this, message, Text, MessageBoxButtons.OK,
                result.Sent ? MessageBoxIcon.Information : MessageBoxIcon.Warning, MessageBoxDefaultButton.Button1, options);
            DialogResult = DialogResult.OK;
            Close();
        }

        /// <summary>"16.0 (build 18129)" from the running Word itself; the registry probe when Word cannot answer.</summary>
        static string WordVersion()
        {
            try
            {
                var app = Globals.ThisAddIn.Application;
                return "Word " + app.Version + " (build " + app.Build + ")";
            }
            catch { return BugReportHost.OfficeVersion(); }
        }

        /// <summary>Word's main window as the dialog's owner, so it stays above Word and centers on it.</summary>
        sealed class WordOwner : IWin32Window
        {
            public IntPtr Handle
            {
                get
                {
                    try { return new IntPtr(Globals.ThisAddIn.Application.ActiveWindow.Hwnd); }
                    catch { return IntPtr.Zero; }
                }
            }
        }
    }
}
