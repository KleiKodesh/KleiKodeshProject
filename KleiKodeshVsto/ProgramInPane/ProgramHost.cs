using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using KleiKodesh.Helpers;

namespace KleiKodesh.ProgramInPane
{
    /// <summary>
    /// The task pane's control: starts a program and keeps its main window inside, filling the pane, without a
    /// title bar or border - and keeps it that way when the program changes its own window (maximize, restore).
    /// Word's UI thread never waits on the program: every call to the program's window runs on a worker thread,
    /// and a watchdog lets the window go if the program hangs (a hung window inside Word's pane hangs Word).
    /// </summary>
    public sealed class ProgramHost : UserControl
    {
        static readonly List<ProgramHost> Hosts = new List<ProgramHost>();
        static readonly List<System.Threading.Tasks.Task> Closing = new List<System.Threading.Tasks.Task>();

        /// <summary>Raised on Word's thread when no window could be hosted; the text says why.</summary>
        public event Action<string> Failed;

        Process _process;
        bool _started;
        string _path;                            // the exe started (for a restart in overlay mode)

        // Overlay mode: the program's window stays a normal window of its own, borderless, kept exactly over the pane
        // (no parent in Word: nothing of it can hang Word). For windows Windows won't move into another process's
        // window (Store apps), programs that crash when moved (paint.net), and moves that are refused.
        volatile bool _overlay;
        bool _storeApp;
        int _inset;                              // a title bar we can't remove (Store apps): kept above the pane, cut off
        IntPtr _wordTop, _hookWord, _hookFg, _hookMin, _hookShown;
        WinEventProc _onWordEvent;
        DateTime _takenAt; uint _takenPid; bool _restarted;
        const string SettingsSection = "ProgramInPane";
        static HashSet<string> _overlayPrograms;
        static HashSet<string> OverlayPrograms
        {
            get
            {
                if (_overlayPrograms == null)
                {
                    _overlayPrograms = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    try { _overlayPrograms.UnionWith(SettingsManager.Get(SettingsSection, "OverlayPrograms", "").Split(new[] { '|' }, StringSplitOptions.RemoveEmptyEntries)); }
                    catch (Exception ex) { Log("overlay list unreadable: " + ex.Message); }
                }
                return _overlayPrograms;
            }
        }
        volatile IntPtr _window;                 // the hosted window (zero while waiting for one)
        IntPtr _slotHandle;
        int _slotW, _slotH;
        Panel _mixed;
        IntPtr _mixedHandle;
        SlotThread _slotThread;
        uint _hookedPid;
        IntPtr _hook, _hook2;
        WinEventProc _onWindowEvent;

        // waiting for a main window
        readonly System.Windows.Forms.Timer _tick = new System.Windows.Forms.Timer { Interval = 200 };
        DateTime _waitUntil;
        IntPtr _seen; int _steady, _checks, _hiddenTicks;

        // the program fights our frame changes: after too many in a short time, leave its frame alone
        readonly Queue<DateTime> _fixes = new Queue<DateTime>();
        volatile bool _leaveFrame;

        // worker thread: every call to the program's window (it may block while the program is busy)
        readonly System.Collections.Concurrent.BlockingCollection<Action> _work = new System.Collections.Concurrent.BlockingCollection<Action>();
        readonly Thread _worker;

        // watchdog: the program stopped answering -> its window leaves the pane until it answers again
        System.Threading.Timer _watchdog;
        int _silentMs; volatile bool _detached, _taken;   // _taken: the move into the pane finished

        public ProgramHost()
        {
            Hosts.Add(this);
            _tick.Tick += (s, e) => OnTick();
            _worker = new Thread(() => { foreach (var a in _work.GetConsumingEnumerable()) { try { a(); } catch (Exception ex) { Log("worker: " + ex.Message); } } })
                { IsBackground = true, Name = "ExeInPane worker" };
            _worker.Start();
            // A view of the side pane: swapped out (hidden), popped out (another top-level window) - the window follows.
            VisibleChanged += (s, e) => { if (_overlay && _taken) Safe("shown/hidden", () => Place(false)); };
            ParentChanged += (s, e) => { if (_overlay && _taken) Safe("moved", () => Place(false)); };
            Disposed += (s, e) => { Hosts.Remove(this); EndVeil(); CloseProgram(); _tick.Dispose(); _work.CompleteAdding(); _slotThread?.Dispose(); };
        }

        /// <summary>Word is closing: close every hosted program and wait for them (else Word's exit cuts the wait short).</summary>
        public static void CloseAll()
        {
            foreach (var h in Hosts.ToArray()) h.CloseProgram();
            System.Threading.Tasks.Task.WaitAll(Closing.ToArray(), 4000);
        }

        /// <summary>Takes the main window of a program already running.</summary>
        public void Attach(Process process) { _process = process; BeginWaiting(); }

        /// <summary>Starts the program; its main window is taken once its startup is over.</summary>
        public void Start(string path)
        {
            _path = path;
            if (OverlayPrograms.Contains(path)) { _overlay = true; Log("known to crash when moved in: overlay mode"); }
            // Outside Word's process group (job): a program inside it can't have its window changed by Word (measured:
            // the title-bar removal never returns). Started in its own folder, as a double-click would (Responsa needs it).
            // Out of sight until it is in the pane: started minimized without taking focus from Word, off screen (as a
            // shortcut set to "Run: Minimized" - the start instruction Windows hands the program's first window).
            var si = new STARTUPINFO
            {
                cb = Marshal.SizeOf(typeof(STARTUPINFO)),
                dwFlags = STARTF_USESHOWWINDOW | STARTF_USEPOSITION,
                wShowWindow = SW_SHOWMINNOACTIVE,
                dwX = -32000, dwY = -32000,
            };
            bool ok = CreateProcess(null, "\"" + path + "\"", IntPtr.Zero, IntPtr.Zero, false,
                CREATE_BREAKAWAY_FROM_JOB, IntPtr.Zero, System.IO.Path.GetDirectoryName(path), ref si, out PROCESS_INFORMATION pi);
            int err = Marshal.GetLastWin32Error();
            Log(ok ? "started outside Word's job: pid " + pi.dwProcessId : "start refused, error " + err);
            if (!ok)
            {
                BeginInvoke((Action)(() => Failed?.Invoke(err == 740
                    ? "This program needs administrator rights. Windows does not let Word hold the window of such a program."
                    : "The program could not be started (error " + err + ").")));
                return;
            }
            CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
            _process = Process.GetProcessById(pi.dwProcessId); _started = true;
            BeginWaiting();
        }

        /// <summary>Starts a Store app by its app id; shown over the pane (overlay mode).</summary>
        public void StartApp(string appId)
        {
            try
            {
                var manager = (IApplicationActivationManager)new ApplicationActivationManager();
                BeginVeil();                                                // its frame stays invisible until it is over the pane
                manager.ActivateApplication(appId, null, AO_NOSPLASHSCREEN, out uint pid);   // no splash: it goes straight over the pane
                Log("store app " + appId + " started: pid " + pid);
                _process = Process.GetProcessById((int)pid); _started = true; _storeApp = true; _overlay = true;
                BeginWaiting();
            }
            catch (Exception ex)
            {
                EndVeil();
                Log("store app start failed: " + ex.Message);
                BeginInvoke((Action)(() => Failed?.Invoke("The app could not be started: " + ex.Message)));
            }
        }

        // ---- veil: a Store app can't be started hidden (no STARTUPINFO), so the frame Windows creates for it is made
        // fully transparent the moment it appears, and opaque again once it sits over the pane.
        IntPtr _veilHook, _veiled;
        WinEventProc _onVeil;
        HashSet<IntPtr> _framesBefore;
        bool _veiledWasLayered;
        System.Windows.Forms.Timer _veilTimeout;

        void BeginVeil()
        {
            _framesBefore = new HashSet<IntPtr>();
            EnumWindows((h, l) => { if (ClassOf(h) == "ApplicationFrameWindow") _framesBefore.Add(h); return true; }, IntPtr.Zero);
            _onVeil = OnVeilEvent;
            // Created or shown, in any process (the frame belongs to ApplicationFrameHost, not to the app).
            _veilHook = SetWinEventHook(EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW, IntPtr.Zero, _onVeil, 0, 0, WINEVENT_OUTOFCONTEXT);
            _veilTimeout = new System.Windows.Forms.Timer { Interval = 30000 };                  // never left invisible: not taken in 30 s, shown as it is
            _veilTimeout.Tick += (s, e) => EndVeil();
            _veilTimeout.Start();
        }

        void OnVeilEvent(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time)
        {
            try
            {
                if (evt == EVENT_OBJECT_DESTROY || idObject != 0 || idChild != 0 || _veiled != IntPtr.Zero || hwnd == IntPtr.Zero) return;
                if (GetAncestor(hwnd, GA_ROOT) != hwnd || _framesBefore.Contains(hwnd) || ClassOf(hwnd) != "ApplicationFrameWindow") return;
                long ex = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
                _veiledWasLayered = (ex & WS_EX_LAYERED) != 0;
                if (!_veiledWasLayered) SetWindowLongPtr(hwnd, GWL_EXSTYLE, new IntPtr(ex | WS_EX_LAYERED));
                SetLayeredWindowAttributes(hwnd, 0, 0, LWA_ALPHA);
                _veiled = hwnd;
                if (_veilHook != IntPtr.Zero) { UnhookWinEvent(_veilHook); _veilHook = IntPtr.Zero; }
                Log("veiled frame 0x" + hwnd.ToInt64().ToString("X"));
            }
            catch (Exception ex) { Log("veil: " + ex.Message); }
        }

        /// <summary>The frame opaque again (it is over the pane, or the start gave up) and the veil hook gone.</summary>
        void EndVeil()
        {
            try
            {
                if (_veilHook != IntPtr.Zero) { UnhookWinEvent(_veilHook); _veilHook = IntPtr.Zero; }
                _veilTimeout?.Dispose(); _veilTimeout = null;
                IntPtr w = _veiled; _veiled = IntPtr.Zero;
                if (w == IntPtr.Zero || !IsWindow(w)) return;
                SetLayeredWindowAttributes(w, 0, 255, LWA_ALPHA);
                if (!_veiledWasLayered) SetWindowLongPtr(w, GWL_EXSTYLE, new IntPtr(GetWindowLongPtr(w, GWL_EXSTYLE).ToInt64() & ~WS_EX_LAYERED));
            }
            catch (Exception ex) { Log("unveil: " + ex.Message); }
        }

        const uint EVENT_OBJECT_CREATE = 0x8000, LWA_ALPHA = 0x2;
        const long WS_EX_LAYERED = 0x80000;
        [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr hwnd, uint key, byte alpha, uint flags);

        [ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IApplicationActivationManager
        {
            void ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint processId);
        }
        [ComImport, Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C")] class ApplicationActivationManager { }

        void BeginWaiting()
        {
            _window = IntPtr.Zero; _seen = IntPtr.Zero; _steady = 0; _checks = 0;
            _waitUntil = DateTime.Now.AddSeconds(60);
            _tick.Start();
        }

        // ---------------------------------------------------------------- waiting, on Word's thread (a timer: never blocks)

        void OnTick() => Safe("tick", OnTickCore);

        void OnTickCore()
        {
            if (_process == null) { _tick.Stop(); return; }
            var pids = ProcessTree(_process.Id);
            if (_window != IntPtr.Zero)
            {
                // Hosting. A window the program hides for good (a start screen it replaces) counts as gone.
                if (!IsWindow(_window)) { Log("hosted window gone; waiting for the next one"); BeginWaiting(); return; }
                // Hidden: many programs hide their window for a moment while starting, so it is kept. Only another
                // main window that settles meanwhile (a start screen replaced by the real window) takes its place.
                if (IsWindowVisible(_window) || _detached) { _hiddenTicks = 0; _seen = IntPtr.Zero; _steady = 0; return; }
                if (++_hiddenTicks == 5) Log("hosted window hidden; watching for a replacement");
                var other = _storeApp ? StoreWindowOf(pids, out bool otherIsDialog) : MainWindowOf(pids, out otherIsDialog);
                bool otherReady = other != IntPtr.Zero && other != _window && IsWindowEnabled(other) && Responds(other, 100);
                if (otherReady && other == _seen) _steady++; else _steady = 0;
                _seen = other;
                if (_steady >= (otherIsDialog ? 15 : 5)) { Log("replacement window settled"); Embed(other); }
                return;
            }
            // The process of the window just moved in died within 15 s (paint.net crashes when its window gets a parent
            // in another process): started again, shown over the pane instead - and remembered for next time.
            if (!_overlay && !_restarted && _started && _path != null && _takenPid != 0 && (DateTime.Now - _takenAt).TotalSeconds < 15 && !Alive(_takenPid))
            {
                _restarted = true;
                Log("program closed right after its window was moved in - starting it again in overlay mode");
                RememberOverlay();
                foreach (var id in ProcessTree(_process.Id)) try { using (var q = Process.GetProcessById((int)id)) q.Kill(); } catch (Exception) { /* gone */ }
                _process.Dispose(); _process = null; _takenPid = 0; _overlay = true;
                Start(_path);
                return;
            }
            if (pids.Count == 0 && _started && _path != null && !_handedOff && RunningCopy(_path, _process.Id) is Process copy)
            {
                // A single-instance program (Everything): the new copy handed over to the one already running and quit.
                // That one is taken instead - not ours to end: on close it only gets a close request.
                _handedOff = true; _started = false;
                Log("program handed over to its running copy (pid " + copy.Id + ") - taking that one's window");
                _process.Dispose(); _process = copy;
                BeginWaiting();
                return;
            }
            if (pids.Count == 0)                              // it and every process it started are gone
            {
                _tick.Stop(); Log("program exited while starting");
                Failed?.Invoke("The program closed before showing a window.");
                return;
            }
            if (DateTime.Now > _waitUntil)
            {
                _tick.Stop(); Log("no main window within 60 s");
                Failed?.Invoke("No window of the program could be found to host.");
                return;
            }
            // Taken once its startup is over: the same main window for 1 s (a dialog main window: 3 s), taking input
            // (a modal startup dialog disables it) and answering. Moving the window of a program still starting up
            // hangs or hits a window it is about to replace (measured on Responsa).
            var main = _storeApp ? StoreWindowOf(pids, out bool isDialog) : MainWindowOf(pids, out isDialog);
            bool ready = main != IntPtr.Zero && IsWindowEnabled(main) && Responds(main, 100);
            if (ready && main == _seen) _steady++; else _steady = 0;
            _seen = main;
            if (++_checks % 10 == 0) Log("  waiting: main 0x" + main.ToInt64().ToString("X") + " dialog " + isDialog + " ready " + ready + " steady " + _steady + " processes " + pids.Count);
            if (_steady >= (isDialog ? 15 : 5)) Embed(main);
        }

        /// <summary>The process and every process it started, still running (launchers hand over to another exe).</summary>
        static HashSet<uint> ProcessTree(int root)
        {
            var parentOf = new Dictionary<uint, uint>();
            IntPtr snap = CreateToolhelp32Snapshot(0x2, 0);
            try
            {
                var e = new PROCESSENTRY32 { dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32)) };
                for (bool ok = Process32First(snap, ref e); ok; ok = Process32Next(snap, ref e)) parentOf[e.th32ProcessID] = e.th32ParentProcessID;
            }
            finally { CloseHandle(snap); }
            var tree = new HashSet<uint>();
            if (parentOf.ContainsKey((uint)root)) tree.Add((uint)root);
            // The root may have exited after handing over: its children still count (their parent id stays).
            bool grew = true; var roots = new HashSet<uint> { (uint)root };
            while (grew)
            {
                grew = false;
                foreach (var kv in parentOf)
                    if (!roots.Contains(kv.Key) && roots.Contains(kv.Value) && kv.Key != kv.Value) { roots.Add(kv.Key); tree.Add(kv.Key); grew = true; }
            }
            return tree;
        }

        bool _handedOff;
        uint _windowPid;                                        // the process of the hosted window (may not be a child of ours)

        /// <summary>
        /// The move was refused. A program this pane started is started again, fresh, in overlay mode: one that crashes on
        /// the move (paint.net) comes back hung for half a minute, while a fresh start works at once. A program not
        /// started here (attached, a running copy) is shown over the pane as it is.
        /// </summary>
        void RestartInOverlay(IntPtr window)
        {
            if (_process == null) return;                         // closed meanwhile
            if (!_started || _path == null || _restarted) { if (window == _window) OverlayTake(window); return; }
            _restarted = true;
            Log("starting it again, fresh, in overlay mode");
            var tree = ProcessTree(_process.Id);
            if (_windowPid != 0) tree.UnionWith(ProcessTree((int)_windowPid));
            foreach (var id in tree) try { using (var q = Process.GetProcessById((int)id)) q.Kill(); } catch (Exception) { /* gone */ }
            _process.Dispose(); _process = null; _window = IntPtr.Zero; _takenPid = 0; _windowPid = 0;
            Start(_path);                                        // the list now says overlay: no move is tried
        }

        /// <summary>This exe opens in overlay mode from now on (it refused the move, or crashed on it).</summary>
        void RememberOverlay()
        {
            if (_path == null || _storeApp || !_started || OverlayPrograms.Contains(_path)) return;
            OverlayPrograms.Add(_path);
            try { SettingsManager.Save(SettingsSection, "OverlayPrograms", string.Join("|", OverlayPrograms)); } catch (Exception ex) { Log("overlay list not saved: " + ex.Message); }
        }
        IntPtr _origWindow; long _origStyle, _origEx;          // a window not ours (attached, a running copy): given back as it was

        void RememberOriginal(IntPtr window)
        {
            if (_started || _origWindow == window) return;
            _origWindow = window;
            _origStyle = GetWindowLongPtr(window, GWL_STYLE).ToInt64();
            _origEx = GetWindowLongPtr(window, GWL_EXSTYLE).ToInt64();
        }

        /// <summary>Another running process of the same exe (not <paramref name="except"/>).</summary>
        static Process RunningCopy(string path, int except)
        {
            foreach (var p in Process.GetProcessesByName(System.IO.Path.GetFileNameWithoutExtension(path)))
            {
                try { if (p.Id != except && string.Equals(p.MainModule.FileName, path, StringComparison.OrdinalIgnoreCase)) return p; }
                catch (Exception) { /* not readable: not ours to take */ }
                p.Dispose();
            }
            return null;
        }

        static bool Alive(uint pid) { try { using (var p = Process.GetProcessById((int)pid)) return !p.HasExited; } catch (Exception) { return false; } }

        /// <summary>A Store app's window: Windows' frame (ApplicationFrameHost) holding a CoreWindow of the app's process.</summary>
        static IntPtr StoreWindowOf(HashSet<uint> pids, out bool isDialog)
        {
            isDialog = false; IntPtr found = IntPtr.Zero;
            EnumWindows((h, l) =>
            {
                if (!IsWindowVisible(h) || ClassOf(h) != "ApplicationFrameWindow") return true;
                EnumChildWindows(h, (c, l2) =>
                {
                    GetWindowThreadProcessId(c, out uint cp);
                    if (pids.Contains(cp) && ClassOf(c) == "Windows.UI.Core.CoreWindow") { found = h; return false; }
                    return true;
                }, IntPtr.Zero);
                return found == IntPtr.Zero;
            }, IntPtr.Zero);
            return found;
        }

        /// <summary>
        /// The program's main window: its largest visible, unowned, captioned top-level window. A dialog box counts
        /// only when nothing else is up (charmap's whole window is a dialog; Responsa's loading box is not its main).
        /// </summary>
        static IntPtr MainWindowOf(HashSet<uint> pids, out bool isDialog)
        {
            IntPtr best = IntPtr.Zero, dialog = IntPtr.Zero; long bestArea = 0, dialogArea = 0;
            EnumWindows((h, l) =>
            {
                GetWindowThreadProcessId(h, out uint p);
                if (!pids.Contains(p) || !IsWindowVisible(h) || GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
                long style = GetWindowLongPtr(h, GWL_STYLE).ToInt64();
                if ((style & WS_CAPTION) != WS_CAPTION) return true;   // a splash screen, a tooltip
                GetWindowRect(h, out RECT r);
                if (IsIconic(h))
                {
                    // Started minimized (out of sight until it is in the pane): its size is the one it will have.
                    var wp = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)) };
                    if (GetWindowPlacement(h, ref wp)) r = wp.rcNormalPosition;
                }
                long area = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
                if (ClassOf(h) == "#32770") { if (area > dialogArea) { dialog = h; dialogArea = area; } }
                else if (area > bestArea) { best = h; bestArea = area; }
                return true;
            }, IntPtr.Zero);
            isDialog = best == IntPtr.Zero && dialog != IntPtr.Zero;
            return best != IntPtr.Zero ? best : dialog;
        }

        // ---------------------------------------------------------------- hosting

        void Embed(IntPtr window)
        {
            if (_slotThread == null) CreateSlot(window);
            GetWindowThreadProcessId(window, out uint pid);
            if (pid != _hookedPid)
            {
                Unhook();
                // Follow the window: the program may destroy it and show a new one, or change it again (maximize
                // itself, restore its title bar). Out-of-context hooks: delivered here on Word's thread, never blocking.
                _onWindowEvent = OnWindowEvent;
                _hook = SetWinEventHook(EVENT_OBJECT_DESTROY, EVENT_OBJECT_DESTROY, IntPtr.Zero, _onWindowEvent, pid, 0, WINEVENT_OUTOFCONTEXT);
                _hook2 = SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, IntPtr.Zero, _onWindowEvent, pid, 0, WINEVENT_OUTOFCONTEXT);
                _hookedPid = pid;
            }
            _leaveFrame = false; _fixes.Clear(); _hiddenTicks = 0; _taken = false; _detached = false; _silentMs = 0;
            _window = window; _windowPid = pid;
            Log("main window settled: 0x" + window.ToInt64().ToString("X") + " (" + ClassOf(window) + ", pid " + pid + ")" + (_overlay ? " - overlay mode" : ""));
            if (_overlay) { OverlayTake(window); return; }
            Queue(() => TakeNow(window));
            if (_watchdog == null) _watchdog = new System.Threading.Timer(_ => Watch(), null, 500, 500);
        }

        /// <summary>
        /// The window that holds the program's window. Word's task pane sits in Office windows made for mixed DPI
        /// hosting; into that chain Windows accepts the program's window only in a matching setup:
        ///  - an outer panel in Word's mode, created for "mixed" DPI hosting, may hold children of other modes;
        ///  - inside it, the slot, created in the program's own DPI mode.
        /// The slot lives on its own thread with its own message loop (Chromium's pattern for windows of another
        /// process, ui/gl/child_window_win.cc): what the program sends its parent waits on that thread, not on Word's.
        /// </summary>
        void CreateSlot(IntPtr window)
        {
            var before = SetThreadDpiHostingBehavior(DPI_HOSTING_BEHAVIOR_MIXED);
            try { _mixed = new Panel { Dock = DockStyle.Fill }; Controls.Add(_mixed); _mixedHandle = _mixed.Handle; }
            finally { SetThreadDpiHostingBehavior(before); }
            _slotW = _mixed.ClientSize.Width; _slotH = _mixed.ClientSize.Height;
            _slotThread = new SlotThread(_mixed.Handle, GetWindowDpiAwarenessContext(window), _slotW, _slotH);
            _slotHandle = _slotThread.Handle;
            _mixed.Resize += (s, e) =>
            {
                _slotW = _mixed.ClientSize.Width; _slotH = _mixed.ClientSize.Height;
                SetWindowPos(_slotHandle, IntPtr.Zero, 0, 0, _slotW, _slotH, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
                Fit();
            };
        }

        /// <summary>On the worker: the window loses its frame; the slot's thread then moves it in, filling the slot.</summary>
        void TakeNow(IntPtr window)
        {
            if (window != _window) return;
            var t = Stopwatch.StartNew();
            RememberOriginal(window);
            StripFrame(window);
            _slotThread.Post(() =>
            {
                if (window != _window) return;
                SetLastError(0);
                SetParent(window, _slotHandle);
                int err = Marshal.GetLastWin32Error();
                bool inSlot = ParentOf(window) == _slotHandle;
                // Restored only now, inside the pane: started minimized, it never shows anywhere else. (Not maximized
                // either: a maximized window keeps its own idea of size.)
                if (inSlot) ShowWindowAsync(window, SW_SHOWNOACTIVATE);
                Fit();
                Log("take 0x" + window.ToInt64().ToString("X") + ": " + t.ElapsedMilliseconds + " ms" + (inSlot ? "" : ", NOT moved in (error " + err + ")"));
                if (inSlot && window == _window) { _taken = true; _takenAt = DateTime.Now; GetWindowThreadProcessId(window, out _takenPid); }
                if (!inSlot && err == 5 && window == _window && IsHandleCreated)
                {
                    // Access denied: the program runs as administrator. Windows lets no normal program change such a
                    // window - not moved in, not placed over the pane either.
                    Log("program runs as administrator - can't be hosted");
                    try { BeginInvoke((Action)(() => Failed?.Invoke("This program runs as administrator (it may be set to do so itself). Windows does not let Word hold or place the window of such a program."))); } catch (InvalidOperationException) { }
                    return;
                }
                if (!inSlot && window == _window && IsHandleCreated)
                {
                    Log("move refused - overlay mode");
                    _overlay = true;
                    RememberOverlay();
                    try { BeginInvoke((Action)(() => RestartInOverlay(window))); } catch (InvalidOperationException) { /* closing */ }
                }
            });
        }

        /// <summary>
        /// No title bar or border. Not WS_CHILD: Windows never draws a menu bar on a child window (the program's
        /// File/Edit strip would vanish); a captionless non-popup window set into the pane keeps it.
        /// </summary>
        static void StripFrame(IntPtr window)
        {
            long style = GetWindowLongPtr(window, GWL_STYLE).ToInt64();
            style &= ~(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_POPUP | WS_MAXIMIZE | WS_MINIMIZE | WS_CHILD);
            SetWindowLongPtr(window, GWL_STYLE, new IntPtr(style));
            long ex = GetWindowLongPtr(window, GWL_EXSTYLE).ToInt64();
            ex &= ~(WS_EX_DLGMODALFRAME | WS_EX_CLIENTEDGE | WS_EX_WINDOWEDGE | WS_EX_APPWINDOW | WS_EX_STATICEDGE);
            ex |= WS_EX_NOPARENTNOTIFY;                          // no synchronous notices to its new parent
            SetWindowLongPtr(window, GWL_EXSTYLE, new IntPtr(ex));
        }

        void OnWindowEvent(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) =>
            Safe("window event", () => OnWindowEventCore(evt, hwnd, idObject));

        void OnWindowEventCore(uint evt, IntPtr hwnd, int idObject)
        {
            if (idObject != 0 || hwnd != _window || IsDisposed || _detached) return;
            if (evt == EVENT_OBJECT_DESTROY) { Log("hosted window destroyed; waiting for the next one"); BeginWaiting(); return; }
            if (_overlay) { if (_taken && !AtOverlayPlace(hwnd)) Place(false); return; }
            // Reading another process's window state never waits on it; fixing it does - that goes to the worker.
            long style = GetWindowLongPtr(hwnd, GWL_STYLE).ToInt64();
            bool frameBack = !_leaveFrame && (style & (WS_CAPTION | WS_THICKFRAME | WS_MAXIMIZE | WS_POPUP)) != 0;
            bool outside = ParentOf(hwnd) != _slotHandle;
            GetWindowRect(hwnd, out RECT r);
            GetWindowRect(_slotHandle, out RECT sr);
            var inPane = System.Drawing.Rectangle.FromLTRB(sr.Left, sr.Top, sr.Right, sr.Bottom);
            bool moved = r.Left != inPane.Left || r.Top != inPane.Top || r.Right - r.Left != inPane.Width || r.Bottom - r.Top != inPane.Height;
            if (!frameBack && !outside && !moved) return;
            if (frameBack)                                     // only the frame coming back counts as a fight
            {
                var now = DateTime.Now; _fixes.Enqueue(now);
                while (_fixes.Count > 0 && (now - _fixes.Peek()).TotalSeconds > 2) _fixes.Dequeue();
                if (_fixes.Count > 8 && !_leaveFrame) { _leaveFrame = true; frameBack = false; Log("program keeps restoring its frame - leaving it as the program wants"); }
            }
            Queue(() =>
            {
                if (hwnd != _window) return;
                if (frameBack) StripFrame(hwnd);
                if (ParentOf(hwnd) != _slotHandle) _slotThread.Post(() => { if (hwnd == _window && !_detached) SetParent(hwnd, _slotHandle); Fit(); });
                else Fit();
            });
        }

        /// <summary>Fills the slot. Asynchronous: never waits on the program.</summary>
        void Fit()
        {
            if (_overlay) { if (_taken && InvokeRequired == false) Place(false); return; }
            IntPtr w = _window;
            if (w == IntPtr.Zero || _slotHandle == IntPtr.Zero || _detached) return;
            SetWindowPos(w, IntPtr.Zero, 0, 0, _slotW, _slotH, SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
        }

        /// <summary>
        /// Watchdog (thread pool, every 0.5 s). A program that stops answering for 2 s has its window set back on the
        /// desktop: its window sits in Word's window tree, so while it hangs Word's own window would hang with it. When
        /// it answers again for 1 s, the window comes back into the pane.
        /// </summary>
        void Watch() => Safe("watchdog", WatchCore);

        void WatchCore()
        {
            IntPtr w = _window;
            // Only once the window is in the pane: a program still busy starting (paint.net: ~20 s) only delays the move.
            if (w == IntPtr.Zero || !IsWindow(w) || !_taken) { _silentMs = 0; return; }
            bool answers = Responds(w, 300);
            if (!answers) _silentMs += 500; else if (_silentMs > 0 && !_detached) _silentMs = 0;
            if (!_detached && _silentMs >= 2000)
            {
                _detached = true;
                Log("program not answering for 2 s - its window leaves the pane until it answers");
                if (_overlay) SetOwner(w, IntPtr.Zero);              // an owner is tied to it like a parent
                else SetParent(w, IntPtr.Zero);                       // from this thread: Word's thread may be the one stuck
                _silentMs = 0;
            }
            else if (_detached && answers)
            {
                _silentMs -= 500;
                if (_silentMs <= -1000)
                {
                    _silentMs = 0; _detached = false;
                    Log("program answers again - back into the pane");
                    if (_overlay) SetOwner(w, _wordTop);
                    else Queue(() => TakeNow(w));
                }
            }
        }

        // ---------------------------------------------------------------- overlay mode

        /// <summary>The window stays the program's own top-level window; it is made borderless and kept over the pane.</summary>
        void OverlayTake(IntPtr window)
        {
            _wordTop = GetAncestor(Handle, GA_ROOT);
            _inset = 0;
            _region = default; _placeLogs = 0; _sizeRefusals = 0; _keepOwnSize = false;
            if (_storeApp)
            {
                // The app draws a title strip of its own inside its content, as tall as Windows' title bar of its frame.
                // With the frame's caption removed (HideStoreTitleBar) the window sits that much higher and the strip is
                // cut off by a window region. (With the caption still on, Windows ignored the region on screen.)
                EnumChildWindows(window, (c, l) =>
                {
                    if (ClassOf(c) == "ApplicationFrameTitleBarWindow") { GetWindowRect(c, out RECT r); _inset = Math.Max(_inset, r.Bottom - r.Top); }
                    return true;
                }, IntPtr.Zero);
            }
            if (_hookWord == IntPtr.Zero)
            {
                _onWordEvent = OnWordEvent;
                uint wordPid = (uint)Process.GetCurrentProcess().Id;
                _hookWord = SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, IntPtr.Zero, _onWordEvent, wordPid, 0, WINEVENT_OUTOFCONTEXT);
                _hookFg = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, _onWordEvent, 0, 0, WINEVENT_OUTOFCONTEXT);
                _hookMin = SetWinEventHook(EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND, IntPtr.Zero, _onWordEvent, wordPid, 0, WINEVENT_OUTOFCONTEXT);
                // Word's windows shown / hidden: the side pane hidden or closed (our hide button, our X), popped out into
                // its own window or back in - whatever window holds the pane now, the program's window follows it.
                _hookShown = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_HIDE, IntPtr.Zero, _onWordEvent, wordPid, 0, WINEVENT_OUTOFCONTEXT);
            }
            bool store = _storeApp;
            var target = OverlayTarget();
            Queue(() =>
            {
                if (window != _window) return;
                RememberOriginal(window);
                // Restored straight onto the pane, not first at the program's remembered spot (started minimized).
                var place = new WINDOWPLACEMENT { length = Marshal.SizeOf(typeof(WINDOWPLACEMENT)), showCmd = SW_SHOWNOACTIVATE, rcNormalPosition = target };
                SetWindowPlacement(window, ref place);
                SetOwner(window, _wordTop);
                if (store) HideStoreTitleBar(window);
                if (!store)
                {
                    StripFrame(window);
                    // no taskbar button of its own: it belongs to Word's pane now
                    long ex = GetWindowLongPtr(window, GWL_EXSTYLE).ToInt64();
                    SetWindowLongPtr(window, GWL_EXSTYLE, new IntPtr((ex & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW));
                }
                _taken = true; _takenAt = DateTime.Now;
                try { BeginInvoke((Action)(() => { Place(true); EndVeil(); })); } catch (InvalidOperationException) { /* closing */ }   // placed: visible
                Log("overlay 0x" + window.ToInt64().ToString("X") + ": title inset " + _inset);
            });
        }

        /// <summary>
        /// A Store app's title bar: Windows' frame keeps it even without its caption style, drawn by title-bar child
        /// windows of the frame (the minimize / maximize / close buttons). Caption styles off and those parts hidden,
        /// the app's own content reaches the top (measured on Calculator). Applied again on each placement.
        /// </summary>
        static void HideStoreTitleBar(IntPtr frame)
        {
            long style = GetWindowLongPtr(frame, GWL_STYLE).ToInt64();
            long bare = style & ~(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX);
            if (bare != style) SetWindowLongPtr(frame, GWL_STYLE, new IntPtr(bare));
            EnumChildWindows(frame, (c, l) =>
            {
                if (ClassOf(c) == "ApplicationFrameTitleBarWindow" && IsWindowVisible(c)) ShowWindowAsync(c, 0 /*SW_HIDE*/);
                return true;
            }, IntPtr.Zero);
        }

        /// <summary>Word as the window's owner (or none). The watchdog removes it while the program hangs.</summary>
        void SetOwner(IntPtr window, IntPtr owner)
        {
            SetWindowLongPtr(window, GWL_HWNDPARENT, owner);
            bool ok = GetWindow(window, GW_OWNER) == owner;
            if (owner != IntPtr.Zero) _ownerRefused = !ok;
            Log("  owner " + (owner == IntPtr.Zero ? "removed" : "Word") + (ok ? "" : " - REFUSED (z-order kept by hand)"));
        }

        void OnWordEvent(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) =>
            Safe("Word event", () => OnWordEventCore(evt, hwnd, idObject));

        void OnWordEventCore(uint evt, IntPtr hwnd, int idObject)
        {
            if (!_overlay || !_taken || IsDisposed || _mixedHandle == IntPtr.Zero) return;
            // Word came forward: a window Word can't own is put back right above it (an owned one is there already).
            if (evt == EVENT_SYSTEM_FOREGROUND) { if (hwnd == _wordTop && _ownerRefused) Place(false); return; }
            if (evt == EVENT_SYSTEM_MINIMIZESTART || evt == EVENT_SYSTEM_MINIMIZEEND) { if (hwnd == _wordTop) Place(evt == EVENT_SYSTEM_MINIMIZEEND); return; }
            if (evt == EVENT_OBJECT_SHOW || evt == EVENT_OBJECT_HIDE)
            {
                if (idObject == 0 && (hwnd == _wordTop || hwnd == _mixedHandle || IsChild(hwnd, _mixedHandle))) Place(false);
                return;
            }
            // Word or the pane moved or changed size: follow.
            if (idObject == 0 && (hwnd == _wordTop || hwnd == _mixedHandle || IsChild(hwnd, _mixedHandle))) Place(false);
        }

        int _placeLogs, _sizeRefusals;
        volatile bool _ownerRefused;          // Store apps: Windows won't let Word own their frame
        bool _keepOwnSize;
        RECT _region;

        RECT OverlayTarget()
        {
            // The pane panel, not the slot: the slot is resized later, on its own thread - mid-resize it is stale.
            GetWindowRect(_mixedHandle, out RECT sr);
            return new RECT { Left = sr.Left, Top = sr.Top - _inset, Right = sr.Right, Bottom = sr.Bottom };
        }

        bool AtOverlayPlace(IntPtr w)
        {
            GetWindowRect(w, out RECT r); var t = OverlayTarget();
            if (r.Left != t.Left || r.Top != t.Top) return false;
            if (r.Right - r.Left == t.Right - t.Left && r.Bottom - r.Top == t.Bottom - t.Top) { _sizeRefusals = 0; return true; }
            // Size off. A program may refuse to get smaller than its minimum size (Store apps): after several refusals in
            // a row it keeps its size, cut to the pane by its region, instead of being resized again and again.
            if (_keepOwnSize) return true;
            if (++_sizeRefusals > 5) { _keepOwnSize = true; Log("program keeps its own size - cut to the pane"); return true; }
            return false;
        }

        /// <summary>Over the pane, or hidden while the pane can't be seen (Word minimized, pane hidden). Never waits on the program.</summary>
        void Place(bool toFront)
        {
            IntPtr w = _window;
            if (w == IntPtr.Zero || _mixedHandle == IntPtr.Zero) return;
            // The pane may now sit in another top-level window (popped out): that one owns the program's window.
            // Not while the view is out of its pane (being closed: its root is itself, or a parking window).
            IntPtr root = IsHandleCreated ? GetAncestor(Handle, GA_ROOT) : IntPtr.Zero;
            if (root != IntPtr.Zero && root != _wordTop && root != Handle && IsWindowVisible(root))
            {
                _wordTop = root;
                Queue(() => { if (w == _window) SetOwner(w, root); });
            }
            // Hidden while it can't be seen: Word minimized, the side pane hidden, or another view swapped in.
            if (IsIconic(_wordTop) || !IsWindowVisible(_mixedHandle) || !IsHandleCreated || !IsWindowVisible(Handle))
            {
                if (_placeLogs++ < 20) Log("  place: hide (Word minimized " + IsIconic(_wordTop) + ", pane visible " + IsWindowVisible(_mixedHandle) + ")");
                SetWindowPos(w, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_HIDEWINDOW | SWP_ASYNCWINDOWPOS);
                return;
            }
            var t = OverlayTarget();
            int width = t.Right - t.Left, height = t.Bottom - t.Top;
            // Z-order is Windows' job: the window is owned by Word, so it always sits right above Word, minimizes and
            // comes back with it, and has no taskbar button.
            if (_placeLogs++ < 20) Log("  place: " + t.Left + "," + t.Top + " " + width + "x" + height);
            if (_ownerRefused)
            {
                // Not owned: placed right above Word by hand - below whatever is above Word, or on top if nothing is.
                IntPtr above = GetWindow(_wordTop, GW_HWNDPREV);
                while (above == w) above = GetWindow(above, GW_HWNDPREV);
                SetWindowPos(w, above == IntPtr.Zero ? IntPtr.Zero /*HWND_TOP*/ : above, t.Left, t.Top, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
            }
            else SetWindowPos(w, IntPtr.Zero, t.Left, t.Top, width, height, SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
            if (_storeApp) Queue(() => { if (w == _window) HideStoreTitleBar(w); });
            // Cut to the pane: no title bar we couldn't remove, nothing past the pane if it stays larger than asked.
            var region = new RECT { Left = 0, Top = _inset, Right = width, Bottom = height };
            if (!region.Equals(_region))
            {
                _region = region;
                Queue(() => { if (w == _window) SetWindowRgn(w, CreateRectRgn(region.Left, region.Top, region.Right, region.Bottom), true); });   // the system owns the region
            }
        }

        static string ClassOf(IntPtr h) { var sb = new StringBuilder(64); GetClassName(h, sb, 64); return sb.ToString(); }

        /// <summary>The program processes messages (answers an empty message within the time given).</summary>
        static bool Responds(IntPtr window, uint ms) =>
            SendMessageTimeout(window, 0 /*WM_NULL*/, IntPtr.Zero, IntPtr.Zero, 0x2 /*SMTO_ABORTIFHUNG*/, ms, out _) != IntPtr.Zero;

        /// <summary>Runs an entry point called by Windows or a timer: an error is logged (and a start that failed is reported), never thrown into Word.</summary>
        void Safe(string where, Action body)
        {
            try { body(); }
            catch (Exception ex)
            {
                Log(where + " failed: " + ex);
                if (_window == IntPtr.Zero && _tick.Enabled && !IsDisposed)
                {
                    _tick.Stop();
                    try { Failed?.Invoke("The program could not be opened in the pane: " + ex.Message); } catch (Exception ex2) { Log("Failed handler: " + ex2); }
                }
            }
        }

        /// <summary>To the worker thread; nothing once the pane is closing.</summary>
        void Queue(Action a)
        {
            if (_work.IsAddingCompleted) return;
            try { _work.Add(a); } catch (InvalidOperationException) { /* closed meanwhile */ }
        }

        internal static void Log(string s) => Console.WriteLine("[ProgramInPane] " + s);

        void Unhook()
        {
            if (_hookWord != IntPtr.Zero) { UnhookWinEvent(_hookWord); _hookWord = IntPtr.Zero; }
            if (_hookFg != IntPtr.Zero) { UnhookWinEvent(_hookFg); _hookFg = IntPtr.Zero; }
            if (_hookMin != IntPtr.Zero) { UnhookWinEvent(_hookMin); _hookMin = IntPtr.Zero; }
            if (_hookShown != IntPtr.Zero) { UnhookWinEvent(_hookShown); _hookShown = IntPtr.Zero; }
            if (_hook != IntPtr.Zero) { UnhookWinEvent(_hook); _hook = IntPtr.Zero; }
            if (_hook2 != IntPtr.Zero) { UnhookWinEvent(_hook2); _hook2 = IntPtr.Zero; }
            _hookedPid = 0;
        }

        /// <summary>Closes the program: asked politely, ended if still running after 3 s (with every process it started).</summary>
        public void CloseProgram()
        {
            _tick.Stop();
            _watchdog?.Dispose(); _watchdog = null;
            Unhook();
            IntPtr w = _window; _window = IntPtr.Zero;
            if (!_started && _origWindow != IntPtr.Zero && IsWindow(_origWindow))
            {
                // Not started by this pane: given back as a normal window (out of the pane, frame back), not closed.
                IntPtr o = _origWindow; long st = _origStyle, ex = _origEx;
                SetWindowRgn(o, IntPtr.Zero, false);
                SetWindowLongPtr(o, GWL_HWNDPARENT, IntPtr.Zero);
                SetParent(o, IntPtr.Zero);
                SetWindowLongPtr(o, GWL_STYLE, new IntPtr(st)); SetWindowLongPtr(o, GWL_EXSTYLE, new IntPtr(ex));
                SetWindowPos(o, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_ASYNCWINDOWPOS);
                Log("window 0x" + o.ToInt64().ToString("X") + " given back to its program");
                w = IntPtr.Zero;
            }
            if (w != IntPtr.Zero) PostMessage(w, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            var p = _process; bool started = _started; _process = null;
            if (p == null) return;
            var tree = started ? ProcessTree(p.Id) : new HashSet<uint>();
            // The window's own process too: a program that restarted itself (paint.net) is no child of the one started.
            if (started && _windowPid != 0 && !_storeApp) tree.UnionWith(ProcessTree((int)_windowPid));
            int rootId = p.Id;
            if (started && w == IntPtr.Zero)                          // nothing hosted yet: close whatever it has open
                EnumWindows((h, l) => { GetWindowThreadProcessId(h, out uint q); if (tree.Contains(q) && GetWindow(h, GW_OWNER) == IntPtr.Zero && IsWindowVisible(h)) PostMessage(h, WM_CLOSE, IntPtr.Zero, IntPtr.Zero); return true; }, IntPtr.Zero);
            // A program this pane started never outlives it. (One attached from outside only gets the close request.)
            var done = System.Threading.Tasks.Task.Run(() =>
            {
                try
                {
                    if (!started) return;
                    var deadline = DateTime.Now.AddSeconds(3);
                    tree.UnionWith(ProcessTree(rootId));             // again: a launcher may have started more since
                    foreach (var id in tree)
                    {
                        try
                        {
                            using (var q = Process.GetProcessById((int)id))
                            {
                                int left = Math.Max(0, (int)(deadline - DateTime.Now).TotalMilliseconds);
                                if (!q.WaitForExit(left)) { q.Kill(); Log("process " + id + " did not close in 3 s - ended"); }
                            }
                        }
                        catch (Exception) { /* already gone, or exiting */ }
                    }
                    foreach (var id in ProcessTree(rootId))          // anything it started while we waited
                    {
                        try
                        {
                            using (var q = Process.GetProcessById((int)id)) if (!q.HasExited) { q.Kill(); Log("process " + id + " started during close - ended"); }
                        }
                        catch (Exception) { /* already gone, or exiting */ }
                    }
                }
                catch (Exception ex) { Log("ending program failed: " + ex.Message); }
                finally { p.Dispose(); }
            });
            Closing.Add(done);
        }

        const int GWL_HWNDPARENT = -8, GWL_STYLE = -16, GWL_EXSTYLE = -20, SW_SHOW = 5, SW_RESTORE = 9;
        const uint EVENT_OBJECT_SHOW = 0x8002, EVENT_OBJECT_HIDE = 0x8003;
        const uint GA_ROOT = 2, EVENT_SYSTEM_FOREGROUND = 0x3, EVENT_SYSTEM_MINIMIZESTART = 0x16, EVENT_SYSTEM_MINIMIZEEND = 0x17,
            SWP_NOMOVE = 0x2, SWP_NOSIZE = 0x1, SWP_HIDEWINDOW = 0x80;
        const long WS_EX_TOOLWINDOW = 0x80;
        const uint GW_HWNDPREV = 3;
        const uint GW_OWNER = 4, EVENT_OBJECT_DESTROY = 0x8001, EVENT_OBJECT_LOCATIONCHANGE = 0x800B, WINEVENT_OUTOFCONTEXT = 0;
        const long WS_CAPTION = 0x00C00000, WS_THICKFRAME = 0x00040000, WS_SYSMENU = 0x00080000, WS_MINIMIZEBOX = 0x00020000,
            WS_MAXIMIZEBOX = 0x00010000, WS_POPUP = 0x80000000L, WS_CHILD = 0x40000000, WS_MAXIMIZE = 0x01000000, WS_MINIMIZE = 0x20000000;
        const long WS_EX_NOPARENTNOTIFY = 0x4, WS_EX_DLGMODALFRAME = 0x1, WS_EX_CLIENTEDGE = 0x200, WS_EX_WINDOWEDGE = 0x100, WS_EX_APPWINDOW = 0x40000, WS_EX_STATICEDGE = 0x20000;
        const uint SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_FRAMECHANGED = 0x20, SWP_SHOWWINDOW = 0x40, SWP_ASYNCWINDOWPOS = 0x4000, WM_CLOSE = 0x10;
        const uint CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
        const int STARTF_USESHOWWINDOW = 0x1, STARTF_USEPOSITION = 0x4, AO_NOSPLASHSCREEN = 0x4;
        const short SW_SHOWMINNOACTIVE = 7;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct STARTUPINFO { public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
        struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct PROCESSENTRY32 { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CreateProcess(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 e);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 e);

        struct RECT { public int Left, Top, Right, Bottom; }
        delegate bool EnumProc(IntPtr h, IntPtr l);
        delegate void WinEventProc(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
        [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
        [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc p, IntPtr l);
        [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr h);
        struct POINT { public int X, Y; }
        struct WINDOWPLACEMENT { public int length, flags, showCmd; public POINT ptMinPosition, ptMaxPosition; public RECT rcNormalPosition; }
        [DllImport("user32.dll")] static extern bool SetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
        [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
        const int SW_SHOWNOACTIVATE = 4;
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr h, IntPtr region, bool redraw);
        [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int l, int t, int r, int b);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
        /// <summary>The real parent. GetParent gives the owner for a window without WS_CHILD - ours has none.</summary>
        static IntPtr ParentOf(IntPtr h) => GetAncestor(h, 1);
        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
        [DllImport("kernel32.dll")] static extern void SetLastError(uint code);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetParent(IntPtr child, IntPtr parent);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int cmd);
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc proc, uint pid, uint thread, uint flags);
        [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr hook);
        const int DPI_HOSTING_BEHAVIOR_MIXED = 1;
        [DllImport("user32.dll")] static extern int SetThreadDpiHostingBehavior(int value);
        [DllImport("user32.dll")] static extern IntPtr GetWindowDpiAwarenessContext(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint timeoutMs, out IntPtr result);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")] static extern IntPtr GetWindowLongPtr64(IntPtr h, int i);
        [DllImport("user32.dll", EntryPoint = "GetWindowLong")] static extern IntPtr GetWindowLong32(IntPtr h, int i);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr")] static extern IntPtr SetWindowLongPtr64(IntPtr h, int i, IntPtr v);
        [DllImport("user32.dll", EntryPoint = "SetWindowLong")] static extern IntPtr SetWindowLong32(IntPtr h, int i, IntPtr v);
        static IntPtr GetWindowLongPtr(IntPtr h, int i) => IntPtr.Size == 8 ? GetWindowLongPtr64(h, i) : GetWindowLong32(h, i);
        static IntPtr SetWindowLongPtr(IntPtr h, int i, IntPtr v) => IntPtr.Size == 8 ? SetWindowLongPtr64(h, i, v) : SetWindowLong32(h, i, v);
    }
}
