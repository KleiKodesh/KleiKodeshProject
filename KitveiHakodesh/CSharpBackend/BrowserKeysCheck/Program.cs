using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// What WebView2 does with the browser's own key combinations, asked with real key presses (SendInput) in a WinForms
// window, as the app hosts it. Each key in a fresh view, in four ways:
//   default    - the page only listens
//   pageCancel - the page calls preventDefault (what the app does today)
//   browserOff - the host clears IsBrowserAcceleratorKeyEnabled: the page should still get the key
//   popup / popupCancel - as the first two, in a window the page opened (the app's extra windows, AppViewerPopup)
//   handled    - the host sets Handled: neither the page nor the browser should get it
// Run by .github/workflows/browser-keys-check.yml.
static class Program
{
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit, Size = 40)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; }
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

    static readonly string[] Modes = { "default", "pageCancel", "browserOff", "handled", "popup", "popupCancel" };
    static readonly (string name, Keys[] keys)[] Combos =
    {
        ("A (control)", new[] { Keys.A }),
        ("Ctrl+W", new[] { Keys.ControlKey, Keys.W }),
        ("Ctrl+Shift+W", new[] { Keys.ControlKey, Keys.ShiftKey, Keys.W }),
        ("Ctrl+F4", new[] { Keys.ControlKey, Keys.F4 }),
        ("Ctrl+T", new[] { Keys.ControlKey, Keys.T }),
        ("Ctrl+N", new[] { Keys.ControlKey, Keys.N }),
        ("Ctrl+Shift+T", new[] { Keys.ControlKey, Keys.ShiftKey, Keys.T }),
        ("Ctrl+Shift+PageDown", new[] { Keys.ControlKey, Keys.ShiftKey, Keys.PageDown }),
        ("Ctrl+L", new[] { Keys.ControlKey, Keys.L }),
        ("Ctrl+H", new[] { Keys.ControlKey, Keys.H }),
        ("Ctrl+J", new[] { Keys.ControlKey, Keys.J }),
        ("Ctrl+O", new[] { Keys.ControlKey, Keys.O }),
        ("Ctrl+D", new[] { Keys.ControlKey, Keys.D }),
        ("Ctrl+G", new[] { Keys.ControlKey, Keys.G }),
        ("Alt+Home", new[] { Keys.Menu, Keys.Home }),
        ("Alt+D", new[] { Keys.Menu, Keys.D }),
    };

    static readonly string[] PopupKeys = { "A (control)", "Ctrl+W", "Ctrl+Shift+W", "Ctrl+F4", "Ctrl+N" };
    static readonly string Profile = Path.Combine(AppContext.BaseDirectory, "profile");
    static bool ok = true;

    [STAThread]
    static int Main()
    {
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        var root = new Form { ShowInTaskbar = false, Opacity = 0, Size = new System.Drawing.Size(10, 10) };
        root.Shown += async (_, _) =>
        {
            try { await RunAll(); }
            catch (Exception ex) { Console.WriteLine("FAIL " + ex); ok = false; }
            Application.Exit();
        };
        Application.Run(root);
        return ok ? 0 : 1;
    }

    static async Task RunAll()
    {
        var env = await CoreWebView2Environment.CreateAsync(null, Profile);
        Console.WriteLine("WebView2 runtime " + env.BrowserVersionString);
        Console.WriteLine($"{"key",-22}{"mode",-12}{"host saw",-10}{"page saw",-10}{"close asked",-13}other");
        foreach (var combo in Combos)
            foreach (string mode in Modes.Where(m => !m.StartsWith("popup") || PopupKeys.Contains(combo.name)))
                await RunOne(env, combo.name, combo.keys, mode);
    }

    static async Task RunOne(CoreWebView2Environment env, string name, Keys[] keys, string mode)
    {
        bool host = false, page = false, close = false;
        var other = new List<string>();
        using var form = new Form { Size = new System.Drawing.Size(700, 500), TopMost = true, StartPosition = FormStartPosition.CenterScreen };
        var view = new WebView2 { Dock = DockStyle.Fill };
        form.Controls.Add(view);
        form.FormClosing += (_, _) => other.Add("formClosing");
        form.Show();
        await view.EnsureCoreWebView2Async(env);
        using var opener = new WebView2();
        if (mode.StartsWith("popup"))
        {
            form.Controls.Add(opener);
            await opener.EnsureCoreWebView2Async(env);
            var given = new TaskCompletionSource();
            opener.CoreWebView2.NewWindowRequested += (_, e) => { e.NewWindow = view.CoreWebView2; e.Handled = true; given.TrySetResult(); };
            _ = opener.ExecuteScriptAsync("window.popup = window.open('about:blank', '_blank', 'width=600,height=400'); 1");
            await given.Task;
            await Task.Delay(300);
        }
        var controller = (CoreWebView2Controller)typeof(WebView2)
            .GetField("_coreWebView2Controller", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(view);
        uint last = (uint)keys[^1];
        controller.AcceleratorKeyPressed += (_, e) =>
        {
            if (e.VirtualKey != last || e.KeyEventKind is not (CoreWebView2KeyEventKind.KeyDown or CoreWebView2KeyEventKind.SystemKeyDown)) return;
            host = true;
            if (mode == "browserOff") e.IsBrowserAcceleratorKeyEnabled = false;
            if (mode == "handled") e.Handled = true;
        };
        view.CoreWebView2.WindowCloseRequested += (_, _) => close = true;
        view.CoreWebView2.NewWindowRequested += (_, e) => { other.Add("newWindow " + e.Uri); e.Handled = true; };
        view.CoreWebView2.ProcessFailed += (_, e) => other.Add("processFailed " + e.ProcessFailedKind);
        view.CoreWebView2.WebMessageReceived += (_, e) => { if (e.TryGetWebMessageAsString() == "key") page = true; };
        var loaded = new TaskCompletionSource();
        view.NavigationCompleted += (_, _) => loaded.TrySetResult();
        string cancel = mode is "pageCancel" or "popupCancel" ? "e.preventDefault();" : "";
        string listen = "addEventListener('keydown',e=>{" + cancel + "if(!/^(Control|Shift|Alt)/.test(e.code))chrome.webview.postMessage('key')},true);";
        if (mode.StartsWith("popup")) await view.ExecuteScriptAsync(listen);      // the opener's page stays in it, as in the app
        else { view.NavigateToString("<body tabindex=0>keys<script>" + listen + "</script>"); await loaded.Task; }
        SetForegroundWindow(form.Handle);
        view.Focus();
        await Task.Delay(300);
        if (GetForegroundWindow() != form.Handle) other.Add("NOT IN FRONT");
        IntPtr handle = form.Handle;

        Press(keys);
        await Task.Delay(700);

        if (form.IsDisposed) other.Add("form closed");
        else if (GetForegroundWindow() != handle) other.Add("another window in front");
        Console.WriteLine($"{name,-22}{mode,-12}{host,-10}{page,-10}{close,-13}{string.Join(", ", other)}");
        // Without this the other answers mean nothing: the presses did not reach the page.
        if (name.StartsWith("A ") && !page) { Console.WriteLine("FAIL the control key did not reach the page"); ok = false; }
        if (!form.IsDisposed) { view.Dispose(); form.Close(); }
    }

    static void Press(Keys[] keys)
    {
        INPUT Make(Keys k, bool up)
        {
            bool extended = k is Keys.PageDown or Keys.Home;
            return new INPUT { type = 1, ki = new KEYBDINPUT { vk = (ushort)k, scan = (ushort)MapVirtualKey((uint)k, 0), flags = (up ? 2u : 0) | (extended ? 1u : 0) } };
        }
        // One at a time: the accelerator event and the page read the modifier state as it is then.
        foreach (var input in keys.Select(k => Make(k, false)).Concat(keys.Reverse().Select(k => Make(k, true))))
        {
            if (SendInput(1, new[] { input }, Marshal.SizeOf<INPUT>()) != 1) { Console.WriteLine("FAIL SendInput " + Marshal.GetLastWin32Error()); ok = false; }
            System.Threading.Thread.Sleep(30);
        }
    }
}
