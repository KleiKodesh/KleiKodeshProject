using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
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
        static readonly object Sync = new object();               // Hosts and ClosingTasks: touched from Word's thread and the unload thread
        static readonly List<ProgramHost> Hosts = new List<ProgramHost>();
        static readonly List<Task> ClosingTasks = new List<Task>();

        /// <summary>Raised on Word's thread when no window could be hosted; the text says why.</summary>
        public event Action<string> Failed;
        /// <summary>Raised on Word's thread when the program's window is already in another pane (a single-instance program): that pane.</summary>
        public event Action<ProgramHost> AlreadyOpen;

        Process _process;
        bool _started;
        string _path;                            // the exe started (for a restart in overlay mode)
        IntPtr _job;                             // our own job holding the program started here (zero: none could be made)
        long _rootCreated;                       // the started process's creation time: parent ids are reused

        // Overlay mode: the program's window stays a normal window of its own, borderless, kept exactly over the pane
        // (no parent in Word: nothing of it can hang Word). For windows Windows won't move into another process's
        // window (Store apps), programs that crash when moved (paint.net), and moves that are refused.
        volatile bool _overlay;
        bool _storeApp;
        int _inset;                              // a title bar we can't remove (Store apps): kept above the pane, cut off
        IntPtr _wordTop, _hookWord, _hookFg, _hookMin, _hookShown;
        WinEventProc _onWordEvent;
        DateTime _takenAt; bool _restarted;
        IntPtr _takenHandle;                     // the taken window's process, held open: its exit code tells a crash from a quit
        volatile bool _everTaken;                // a window was in the pane once: an empty process tree now means the program quit
        volatile bool _hiddenByUs;               // overlay window hidden by Place (pane out of sight) - not the program hiding it
        int _closeStarted;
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
                    catch (Exception ex) { Log("overlay list unreadable: " + ex); }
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

        // waiting for a main window (200 ms); once hosted only a slow check for a hidden window's replacement (1 s)
        readonly System.Windows.Forms.Timer _tick = new System.Windows.Forms.Timer { Interval = 200 };
        DateTime _waitUntil;
        IntPtr _seen; int _steady, _checks, _hiddenTicks;
        volatile IntPtr _answered; int _probing;  // the last window that answered the worker's probe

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
            lock (Sync) Hosts.Add(this);
            _tick.Tick += (s, e) => OnTick();
            _worker = new Thread(() => { foreach (var a in _work.GetConsumingEnumerable()) { try { a(); } catch (Exception ex) { Log("worker: " + ex); } } })
                { IsBackground = true, Name = "ExeInPane worker" };
            _worker.Start();
            // A view of the side pane: swapped out (hidden), popped out (another top-level window) - the window follows.
            VisibleChanged += (s, e) => { if (_overlay && _taken) Safe("shown/hidden", () => Place(false)); };
            ParentChanged += (s, e) => { if (_overlay && _taken) Safe("moved", () => Place(false)); };
            Disposed += (s, e) => { lock (Sync) Hosts.Remove(this); _tick.Dispose(); _work.CompleteAdding(); _slotThread?.Dispose(); };
        }

        /// <summary>
        /// Before the handles go: the program's window is a grandchild of this control - destroyed with it, unsaved
        /// work and all. Normally closed already by the side pane (<see cref="CloseAsync"/>); this is the fallback.
        /// </summary>
        protected override void Dispose(bool disposing)
        {
            if (disposing)
                try { CloseAsync().Wait(1500); } catch (Exception ex) { Log("close on dispose: " + ex); }
            base.Dispose(disposing);
        }

        /// <summary>Word is closing: close every hosted program and wait for them (else Word's exit cuts the wait short). Never throws.</summary>
        public static void CloseAll()
        {
            try
            {
                ProgramHost[] hosts; lock (Sync) hosts = Hosts.ToArray();
                foreach (var h in hosts) { try { h.CloseAsync(); } catch (Exception ex) { Log("close all: " + ex); } }
                Task[] waiting; lock (Sync) waiting = ClosingTasks.ToArray();
                Task.WaitAll(waiting, 4000);
            }
            catch (Exception ex) { Log("close all failed: " + ex); }
        }

        /// <summary>Takes the main window of a program already running.</summary>
        public void Attach(Process process) { _process = process; _rootCreated = CreatedAt((uint)process.Id); BeginWaiting(); }

        /// <summary>Starts the program; its main window is taken once its startup is over.</summary>
        public void Start(string path)
        {
            _path = path;
            if (OverlayPrograms.Contains(path)) { _overlay = true; Log("known to crash when moved in: overlay mode"); }
            // Outside Word's process group (job): a program inside it can't have its window changed by Word (measured:
            // the title-bar removal never returns). Started in its own folder, as a double-click would (Responsa needs it).
            // Out of sight until it is in the pane: started minimized without taking focus from Word, off screen (as a
            // shortcut set to "Run: Minimized" - the start instruction Windows hands the program's first window).
            // Suspended: put in our own job before it can start anything, so every process it starts is in it too.
            var si = new STARTUPINFO
            {
                cb = Marshal.SizeOf(typeof(STARTUPINFO)),
                dwFlags = STARTF_USESHOWWINDOW | STARTF_USEPOSITION,
                wShowWindow = SW_SHOWMINNOACTIVE,
                dwX = -32000, dwY = -32000,
            };
            string dir = System.IO.Path.GetDirectoryName(path);
            bool ok = CreateProcess(null, "\"" + path + "\"", IntPtr.Zero, IntPtr.Zero, false,
                CREATE_BREAKAWAY_FROM_JOB | CREATE_SUSPENDED, IntPtr.Zero, dir, ref si, out PROCESS_INFORMATION pi);
            int err = ok ? 0 : Marshal.GetLastWin32Error();
            if (!ok && err == 5)
            {
                // Word's job does not allow leaving it: started inside it, then - its window can't be moved in from
                // there, so it goes over the pane instead.
                Log("leaving Word's job refused - started inside it, overlay mode");
                ok = CreateProcess(null, "\"" + path + "\"", IntPtr.Zero, IntPtr.Zero, false,
                    CREATE_SUSPENDED, IntPtr.Zero, dir, ref si, out pi);
                err = ok ? 0 : Marshal.GetLastWin32Error();
                if (ok) _overlay = true;
            }
            Log(ok ? "started: pid " + pi.dwProcessId : "start refused, error " + err);
            if (!ok)
            {
                BeginInvoke((Action)(() => Failed?.Invoke(err == 740
                    ? "This program needs administrator rights. Windows does not let Word hold the window of such a program."
                    : "The program could not be started (error " + err + ").")));
                return;
            }
            try
            {
                _job = OwnJob(pi.hProcess);
                _rootCreated = CreatedAt(pi.hProcess);
                _process = Process.GetProcessById(pi.dwProcessId); _started = true;
            }
            finally
            {
                if (ResumeThread(pi.hThread) == uint.MaxValue) Log("resume failed, error " + Marshal.GetLastWin32Error());
                CloseHandle(pi.hThread); CloseHandle(pi.hProcess);
            }
            BeginWaiting();
        }

        /// <summary>
        /// A job of our own holding the process: everything it starts joins it (the process tree without parent ids,
        /// which Windows reuses), and when Word ends - even by a crash - the job's last handle closes and ends them.
        /// Zero when Windows refuses (then the tree is followed by parent ids and start times).
        /// </summary>
        static IntPtr OwnJob(IntPtr process)
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) { Log("job not created, error " + Marshal.GetLastWin32Error() + " - process tree by parent ids"); return IntPtr.Zero; }
            if (!SetJobKill(job, true) || !AssignProcessToJobObject(job, process))
            {
                Log("own job refused, error " + Marshal.GetLastWin32Error() + " - process tree by parent ids");
                CloseHandle(job);
                return IntPtr.Zero;
            }
            Log("program in its own job");
            return job;
        }

        /// <summary>Whether closing the job's last handle (Word ending) ends the program. Off once the user has a prompt of it to answer.</summary>
        static bool SetJobKill(IntPtr job, bool kill)
        {
            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            // Breakaway allowed: a launcher that asks to leave the job keeps working (its child is then followed by parent id).
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK | (kill ? JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE : 0);
            return SetInformationJobObject(job, 9 /*JobObjectExtendedLimitInformation*/, ref info, (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)));
        }

        /// <summary>The processes in the job now, or null if the list can't be read.</summary>
        static HashSet<uint> JobPids(IntPtr job)
        {
            const int max = 1024;
            int size = 8 + IntPtr.Size * max;
            IntPtr buf = Marshal.AllocHGlobal(size);
            try
            {
                if (!QueryInformationJobObject(job, 3 /*JobObjectBasicProcessIdList*/, buf, (uint)size, IntPtr.Zero))
                {
                    Log("job process list unreadable, error " + Marshal.GetLastWin32Error());
                    return null;
                }
                int n = Math.Min(max, Marshal.ReadInt32(buf, 4));
                var set = new HashSet<uint>();
                for (int i = 0; i < n; i++) set.Add((uint)Marshal.ReadIntPtr(buf, 8 + i * IntPtr.Size).ToInt64());
                return set;
            }
            finally { Marshal.FreeHGlobal(buf); }
        }

        /// <summary>Starts a Store app by its app id; shown over the pane (overlay mode).</summary>
        public void StartApp(string appId)
        {
            try
            {
                var manager = (IApplicationActivationManager)new ApplicationActivationManager();
                BeginVeil();                                                // its frame stays invisible until it is over the pane
                long asked = NowFileTime();
                manager.ActivateApplication(appId, null, AO_NOSPLASHSCREEN, out uint pid);   // no splash: it goes straight over the pane
                long created = CreatedAt(pid);
                // Already running before we asked: Windows hands back that process - the user's, not ours to end.
                bool wasRunning = created != 0 && created < asked;
                Log("store app " + appId + (wasRunning ? " already running" : " started") + ": pid " + pid);
                _process = Process.GetProcessById((int)pid); _rootCreated = created; _storeApp = true; _overlay = true;
                if (wasRunning) { _started = false; EndVeil(); }
                else { _started = true; _veilPid = pid; }
                BeginWaiting();
            }
            catch (Exception ex)
            {
                EndVeil();
                Log("store app start failed: " + ex);
                BeginInvoke((Action)(() => Failed?.Invoke("The app could not be started: " + ex.Message)));
            }
        }

        // ---- veil: a Store app can't be started hidden (no STARTUPINFO), so the frame Windows creates for it is made
        // fully transparent the moment it shows the app's own window, and opaque again once it sits over the pane.
        // Only a frame holding the started app's window: any other app's new frame is left alone.
        IntPtr _veilHook, _veiled;
        WinEventProc _onVeil;
        HashSet<IntPtr> _framesBefore;
        readonly HashSet<IntPtr> _veilCandidates = new HashSet<IntPtr>();
        volatile uint _veilPid;
        bool _veiledWasLayered;
        System.Windows.Forms.Timer _veilTimeout, _veilPoll;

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
            // A new frame gets the app's window a moment after it appears (and the app's pid is known only after the
            // start call returns): new frames are checked again shortly until one holds it.
            _veilPoll = new System.Windows.Forms.Timer { Interval = 30 };
            _veilPoll.Tick += (s, e) => Safe("veil poll", CheckVeilCandidates);
        }

        void OnVeilEvent(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint thread, uint time)
        {
            try
            {
                if (idObject != 0 || idChild != 0 || _veiled != IntPtr.Zero || hwnd == IntPtr.Zero) return;
                if (GetAncestor(hwnd, GA_ROOT) != hwnd || _framesBefore == null || _framesBefore.Contains(hwnd) || ClassOf(hwnd) != "ApplicationFrameWindow") return;
                _veilCandidates.Add(hwnd);
                CheckVeilCandidates();
                if (_veiled == IntPtr.Zero && _veilPoll != null && !_veilPoll.Enabled) _veilPoll.Start();
            }
            catch (Exception ex) { Log("veil: " + ex); }
        }

        void CheckVeilCandidates()
        {
            uint pid = _veilPid;
            _veilCandidates.RemoveWhere(h => !IsWindow(h));
            if (pid == 0 || _veiled != IntPtr.Zero) return;
            foreach (var frame in _veilCandidates)
            {
                if (!FrameHolds(frame, pid)) continue;
                long ex = GetWindowLongPtr(frame, GWL_EXSTYLE).ToInt64();
                _veiledWasLayered = (ex & WS_EX_LAYERED) != 0;
                if (!_veiledWasLayered) SetWindowLongPtr(frame, GWL_EXSTYLE, new IntPtr(ex | WS_EX_LAYERED));
                SetLayeredWindowAttributes(frame, 0, 0, LWA_ALPHA);
                _veiled = frame;
                if (_veilHook != IntPtr.Zero) { UnhookWinEvent(_veilHook); _veilHook = IntPtr.Zero; }
                _veilPoll?.Stop();
                _veilCandidates.Clear();
                Log("veiled frame 0x" + frame.ToInt64().ToString("X"));
                return;
            }
        }

        /// <summary>The frame holds a CoreWindow of the process given.</summary>
        static bool FrameHolds(IntPtr frame, uint pid)
        {
            bool found = false;
            EnumChildWindows(frame, (c, l) =>
            {
                GetWindowThreadProcessId(c, out uint cp);
                if (cp == pid && ClassOf(c) == "Windows.UI.Core.CoreWindow") { found = true; return false; }
                return true;
            }, IntPtr.Zero);
            return found;
        }

        /// <summary>The frame opaque again (it is over the pane, or the start gave up) and the veil hook gone.</summary>
        void EndVeil()
        {
            try
            {
                if (_veilHook != IntPtr.Zero) { UnhookWinEvent(_veilHook); _veilHook = IntPtr.Zero; }
                _veilTimeout?.Dispose(); _veilTimeout = null;
                _veilPoll?.Dispose(); _veilPoll = null;
                _veilCandidates.Clear(); _veilPid = 0;
                IntPtr w = _veiled; _veiled = IntPtr.Zero;
                if (w == IntPtr.Zero || !IsWindow(w)) return;
                SetLayeredWindowAttributes(w, 0, 255, LWA_ALPHA);
                if (!_veiledWasLayered) SetWindowLongPtr(w, GWL_EXSTYLE, new IntPtr(GetWindowLongPtr(w, GWL_EXSTYLE).ToInt64() & ~WS_EX_LAYERED));
            }
            catch (Exception ex) { Log("unveil: " + ex); }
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
            _tick.Interval = 200;
            _tick.Start();
        }

        // ---------------------------------------------------------------- waiting, on Word's thread (a timer: never blocks)

        void OnTick() => Safe("tick", OnTickCore);

        void OnTickCore()
        {
            if (_process == null || _closeStarted != 0) { _tick.Stop(); return; }
            if (_window != IntPtr.Zero)
            {
                // Hosting. A window the program hides for good (a start screen it replaces) counts as gone.
                if (!IsWindow(_window)) { Log("hosted window gone; waiting for the next one"); BeginWaiting(); return; }
                // Hidden: many programs hide their window for a moment while starting, so it is kept. Only another
                // main window that settles meanwhile (a start screen replaced by the real window) takes its place.
                // Hidden by us (the pane out of sight) is no hiding by the program.
                if (IsWindowVisible(_window) || _detached || _hiddenByUs) { _hiddenTicks = 0; _seen = IntPtr.Zero; _steady = 0; return; }
                if (++_hiddenTicks == 3) Log("hosted window hidden; watching for a replacement");
                var hostedPids = Pids();
                var other = _storeApp ? StoreWindowOf(hostedPids, out bool otherIsDialog) : MainWindowOf(hostedPids, out otherIsDialog);
                bool otherReady = other != IntPtr.Zero && other != _window && IsWindowEnabled(other) && Answers(other);
                if (otherReady && other == _seen) _steady++; else _steady = 0;
                _seen = other;
                if (_steady >= (otherIsDialog ? 3 : 2)) { Log("replacement window settled"); Embed(other); }   // 1 s ticks here
                return;
            }
            // The process of the window just moved in crashed within 15 s (paint.net crashes when its window gets a
            // parent in another process): started again, shown over the pane instead - and remembered for next time.
            if (CrashedRightAfterTake())
            {
                _restarted = true; _everTaken = false;
                Log("program crashed right after its window was moved in - starting it again in overlay mode");
                RememberOverlay();
                EndAllNow();
                _overlay = true;
                Start(_path);
                return;
            }
            var pids = Pids();
            if (pids.Count == 0 && _everTaken)
            {
                // The program quit by itself (File > Exit): its view goes too, without a word.
                _tick.Stop(); Log("program closed by itself - its view closes");
                try { BeginInvoke((Action)(() => global::OfficePaneChrome.SidePanes.RemoveView(this))); }
                catch (InvalidOperationException ex) { Log("view not closed: " + ex); }
                return;
            }
            if (pids.Count == 0 && _started && _path != null && !_handedOff && RunningCopy(_path, _process.Id) is Process copy)
            {
                // A single-instance program (Everything): the new copy handed over to the one already running and quit.
                // That one is taken instead - not ours to end: on close it only gets a close request.
                _handedOff = true; _started = false;
                Log("program handed over to its running copy (pid " + copy.Id + ") - taking that one's window");
                if (_job != IntPtr.Zero) { CloseHandle(_job); _job = IntPtr.Zero; }   // empty now: the running copy is not in it
                _process.Dispose(); _process = copy; _rootCreated = CreatedAt((uint)copy.Id);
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
            bool ready = main != IntPtr.Zero && IsWindowEnabled(main) && Answers(main);
            if (ready && main == _seen) _steady++; else _steady = 0;
            _seen = main;
            if (++_checks % 10 == 0) Log("  waiting: main 0x" + main.ToInt64().ToString("X") + " dialog " + isDialog + " ready " + ready + " steady " + _steady + " processes " + pids.Count);
            if (_steady >= (isDialog ? 15 : 5)) Embed(main);
        }

        /// <summary>
        /// Whether the window answered the worker's last probe; a new probe is sent (the answer may take 100 ms - never
        /// waited for on Word's thread, read on the next tick).
        /// </summary>
        bool Answers(IntPtr window)
        {
            if (Interlocked.CompareExchange(ref _probing, 1, 0) == 0)
                Queue(() => { try { _answered = Responds(window, 100) ? window : IntPtr.Zero; } finally { Interlocked.Exchange(ref _probing, 0); } });
            return _answered == window;
        }

        /// <summary>
        /// The taken window's process ended within 15 s with a crash code (0xC0000005 and the like). A normal exit
        /// (File > Exit right after opening) is no crash: no restart, nothing remembered.
        /// </summary>
        bool CrashedRightAfterTake()
        {
            IntPtr h = _takenHandle;
            if (h == IntPtr.Zero || _overlay || _restarted || !_started || _path == null || (DateTime.Now - _takenAt).TotalSeconds >= 15) return false;
            if (!GetExitCodeProcess(h, out uint code)) { Log("exit code unreadable, error " + Marshal.GetLastWin32Error()); return false; }
            if (code == STILL_ACTIVE) return false;
            bool crash = code >= 0xC0000000;                     // NTSTATUS error codes: access violation, stack overflow, ...
            Log("taken process ended, exit code 0x" + code.ToString("X") + (crash ? " - a crash" : " - a normal exit"));
            if (!crash) ReleaseTakenHandle();
            return crash;
        }

        void ReleaseTakenHandle()
        {
            IntPtr h = Interlocked.Exchange(ref _takenHandle, IntPtr.Zero);
            if (h != IntPtr.Zero) CloseHandle(h);
        }

        /// <summary>The started process and every process it started, still running: from our job, else by parent ids.</summary>
        HashSet<uint> Pids()
        {
            if (_process == null) return new HashSet<uint>();
            HashSet<uint> pids = _job != IntPtr.Zero ? JobPids(_job) : null;
            return pids ?? ProcessTree(_process.Id, _rootCreated);
        }

        /// <summary>
        /// The process and every process it started, still running (launchers hand over to another exe), by parent
        /// ids. Windows reuses process ids: a process counts as a child only if it started after its parent.
        /// </summary>
        static HashSet<uint> ProcessTree(int root, long rootCreated)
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
            if (parentOf.ContainsKey((uint)root))
            {
                long now = CreatedAt((uint)root);
                if (rootCreated == 0 || now == 0 || now == rootCreated) tree.Add((uint)root);   // else its id went to another process
            }
            // The root may have exited after handing over: its children still count (their parent id stays).
            var created = new Dictionary<uint, long> { [(uint)root] = rootCreated };
            bool grew = true;
            while (grew)
            {
                grew = false;
                foreach (var kv in parentOf)
                {
                    if (created.ContainsKey(kv.Key) || !created.ContainsKey(kv.Value) || kv.Key == kv.Value) continue;
                    long child = CreatedAt(kv.Key), parent = created[kv.Value];
                    if (child == 0 || (parent != 0 && child < parent)) continue;
                    created[kv.Key] = child; tree.Add(kv.Key); grew = true;
                }
            }
            return tree;
        }

        bool _handedOff;
        uint _windowPid;                                        // the process of the hosted window (may not be a child of ours)
        long _windowCreated;

        /// <summary>
        /// The move was refused. A program this pane started is started again, fresh, in overlay mode: one that crashes on
        /// the move (paint.net) comes back hung for half a minute, while a fresh start works at once. A program not
        /// started here (attached, a running copy) is shown over the pane as it is.
        /// </summary>
        void RestartInOverlay(IntPtr window)
        {
            if (_process == null || _closeStarted != 0) return;   // closed meanwhile
            if (!_started || _path == null || _restarted) { if (window == _window) OverlayTake(window); return; }
            _restarted = true; _everTaken = false;
            Log("starting it again, fresh, in overlay mode");
            EndAllNow();
            Start(_path);                                        // the list now says overlay: no move is tried
        }

        /// <summary>Ends the program started here at once (for a fresh start), with every process it started.</summary>
        void EndAllNow()
        {
            var tree = Pids();
            if (_windowPid != 0) tree.UnionWith(ProcessTree((int)_windowPid, _windowCreated));
            if (_job != IntPtr.Zero)
            {
                if (!TerminateJobObject(_job, 1)) Log("job not ended, error " + Marshal.GetLastWin32Error());
                CloseHandle(_job); _job = IntPtr.Zero;
            }
            KillAll(tree);
            ReleaseTakenHandle();
            _process?.Dispose(); _process = null; _window = IntPtr.Zero; _windowPid = 0; _windowCreated = 0;
        }

        static void KillAll(IEnumerable<uint> pids)
        {
            foreach (var id in pids)
            {
                try { using (var q = Process.GetProcessById((int)id)) if (!q.HasExited) { q.Kill(); Log("process " + id + " ended"); } }
                catch (ArgumentException) { /* gone already: GetProcessById throws for an id no longer running */ }
                catch (Exception ex) { Log("process " + id + " not ended: " + ex); }
            }
        }

        /// <summary>This exe opens in overlay mode from now on (it refused the move, or crashed on it).</summary>
        void RememberOverlay()
        {
            if (_path == null || _storeApp || !_started || OverlayPrograms.Contains(_path)) return;
            OverlayPrograms.Add(_path);
            try { SettingsManager.Save(SettingsSection, "OverlayPrograms", string.Join("|", OverlayPrograms)); } catch (Exception ex) { Log("overlay list not saved: " + ex); }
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
            Process found = null;
            foreach (var p in Process.GetProcessesByName(System.IO.Path.GetFileNameWithoutExtension(path)))
            {
                if (found == null && p.Id != except)
                {
                    try { if (string.Equals(p.MainModule.FileName, path, StringComparison.OrdinalIgnoreCase)) { found = p; continue; } }
                    catch (Exception ex) { Log("process " + p.Id + " not readable (not ours to take): " + ex); }
                }
                p.Dispose();                                     // every one not returned
            }
            return found;
        }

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

        /// <summary>A visible top-level window of these processes (a save prompt, the window given back), or zero.</summary>
        static IntPtr VisibleWindowOf(HashSet<uint> pids)
        {
            IntPtr found = IntPtr.Zero;
            EnumWindows((h, l) =>
            {
                GetWindowThreadProcessId(h, out uint p);
                if (!pids.Contains(p) || !IsWindowVisible(h)) return true;
                GetWindowRect(h, out RECT r);
                if (r.Right - r.Left <= 0 || r.Bottom - r.Top <= 0) return true;
                found = h; return false;
            }, IntPtr.Zero);
            return found;
        }

        // ---------------------------------------------------------------- hosting

        void Embed(IntPtr window)
        {
            // A single-instance program opened twice: its one window is in the other pane already - never in two.
            ProgramHost holder;
            lock (Sync) holder = Hosts.Find(h => h != this && h._window == window && h._closeStarted == 0);
            if (holder != null)
            {
                _tick.Stop();
                Log("window 0x" + window.ToInt64().ToString("X") + " is already in another pane");
                // Nothing here is ours to close: what this pane started handed over and quit.
                _started = false; _process?.Dispose(); _process = null;
                if (_job != IntPtr.Zero) { CloseHandle(_job); _job = IntPtr.Zero; }
                AlreadyOpen?.Invoke(holder);
                return;
            }
            if (_slotThread == null) CreateSlot(window);
            GetWindowThreadProcessId(window, out uint pid);
            if (pid != _hookedPid)
            {
                if (_hook != IntPtr.Zero) { UnhookWinEvent(_hook); _hook = IntPtr.Zero; }
                if (_hook2 != IntPtr.Zero) { UnhookWinEvent(_hook2); _hook2 = IntPtr.Zero; }
                // Follow the window: the program may destroy it and show a new one, or change it again (maximize
                // itself, restore its title bar). Out-of-context hooks: delivered here on Word's thread, never blocking.
                _onWindowEvent = OnWindowEvent;
                _hook = SetWinEventHook(EVENT_OBJECT_DESTROY, EVENT_OBJECT_DESTROY, IntPtr.Zero, _onWindowEvent, pid, 0, WINEVENT_OUTOFCONTEXT);
                _hook2 = SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, IntPtr.Zero, _onWindowEvent, pid, 0, WINEVENT_OUTOFCONTEXT);
                _hookedPid = pid;
            }
            _leaveFrame = false; _fixes.Clear(); _hiddenTicks = 0; _taken = false; _detached = false; _silentMs = 0; _hiddenByUs = false;
            _window = window; _windowPid = pid; _windowCreated = CreatedAt(pid);
            _tick.Interval = 1000;                               // hosted: only the slow check for a hidden window's replacement
            Log("main window settled: 0x" + window.ToInt64().ToString("X") + " (" + ClassOf(window) + ", pid " + pid + ")" + (_overlay ? " - overlay mode" : ""));
            if (_overlay) { OverlayTake(window); return; }
            Queue(() => TakeNow(window));
            if (_watchdog == null) _watchdog = new System.Threading.Timer(_ => Watch(), null, 500, Timeout.Infinite);
        }

        /// <summary>
        /// The window that holds the program's window. Word's task pane sits in Office windows made for mixed DPI
        /// hosting; into that chain Windows accepts the program's window only in a matching setup:
        ///  - an outer panel in Word's mode, created for "mixed" DPI hosting, may hold children of other modes;
        ///  - inside it, the slot, created in the program's own DPI mode.
        /// The slot lives on its own thread with its own message loop (Chromium's pattern for windows of another
        /// process, ui/gl/child_window_win.cc): what the program sends its parent waits on that thread, not on Word's.
        /// Sizes are pixels of Word's DPI mode: set only from Word's thread or the worker (put in the panel's mode),
        /// never from the slot's thread - in the program's mode Windows would scale them.
        /// </summary>
        void CreateSlot(IntPtr window)
        {
            var before = SetThreadDpiHostingBehavior(DPI_HOSTING_BEHAVIOR_MIXED);
            try { _mixed = new Panel { Dock = DockStyle.Fill }; Controls.Add(_mixed); _mixedHandle = _mixed.Handle; }
            finally { SetThreadDpiHostingBehavior(before); }
            _slotW = _mixed.ClientSize.Width; _slotH = _mixed.ClientSize.Height;
            IntPtr paneContext = GetWindowDpiAwarenessContext(_mixedHandle);
            Queue(() => SetThreadDpiAwarenessContext(paneContext));
            _slotThread = new SlotThread(_mixed.Handle, GetWindowDpiAwarenessContext(window), _slotW, _slotH);
            _slotHandle = _slotThread.Handle;
            SetWindowPos(_slotHandle, IntPtr.Zero, 0, 0, _slotW, _slotH, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);   // in Word's pixels
            _mixed.Resize += (s, e) =>
            {
                _slotW = _mixed.ClientSize.Width; _slotH = _mixed.ClientSize.Height;
                SetWindowPos(_slotHandle, IntPtr.Zero, 0, 0, _slotW, _slotH, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
                if (_overlay) { if (_taken) Place(false); }
                else Queue(Fit);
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
                Queue(Fit);
                Log("take 0x" + window.ToInt64().ToString("X") + ": " + t.ElapsedMilliseconds + " ms" + (inSlot ? "" : ", NOT moved in (error " + err + ")"));
                if (inSlot && window == _window) { _taken = true; _everTaken = true; _takenAt = DateTime.Now; HoldTakenProcess(window); }
                if (!inSlot && err == 5 && window == _window && IsHandleCreated)
                {
                    // Access denied: the program runs as administrator. Windows lets no normal program change such a
                    // window - not moved in, not placed over the pane either.
                    Log("program runs as administrator - can't be hosted");
                    try { BeginInvoke((Action)(() => Failed?.Invoke("This program runs as administrator (it may be set to do so itself). Windows does not let Word hold or place the window of such a program."))); }
                    catch (InvalidOperationException ex) { Log("closing meanwhile: " + ex); }
                    return;
                }
                if (!inSlot && window == _window && IsHandleCreated)
                {
                    Log("move refused - overlay mode");
                    _overlay = true;
                    RememberOverlay();
                    try { BeginInvoke((Action)(() => RestartInOverlay(window))); } catch (InvalidOperationException ex) { Log("closing meanwhile: " + ex); }
                }
            });
        }

        /// <summary>The taken window's process held open: its exit code tells a crash from a quit, and its id can't be reused meanwhile.</summary>
        void HoldTakenProcess(IntPtr window)
        {
            GetWindowThreadProcessId(window, out uint pid);
            IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, false, pid);
            if (h == IntPtr.Zero) Log("taken process not opened, error " + Marshal.GetLastWin32Error());
            IntPtr old = Interlocked.Exchange(ref _takenHandle, h);
            if (old != IntPtr.Zero) CloseHandle(old);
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
            if (idObject != 0 || hwnd != _window || IsDisposed || _detached || _closeStarted != 0) return;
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
                if (ParentOf(hwnd) != _slotHandle) _slotThread.Post(() => { if (hwnd == _window && !_detached) SetParent(hwnd, _slotHandle); Queue(Fit); });
                else Fit();
            });
        }

        /// <summary>On the worker (in Word's DPI mode): fills the slot. Asynchronous: never waits on the program.</summary>
        void Fit()
        {
            IntPtr w = _window;
            if (_overlay || w == IntPtr.Zero || _slotHandle == IntPtr.Zero || _detached) return;
            SetWindowPos(w, IntPtr.Zero, 0, 0, _slotW, _slotH, SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
        }

        /// <summary>
        /// Watchdog (thread pool, every 0.5 s; one run at a time - re-armed when done). A program that stops answering
        /// for 2 s has its window set back on the desktop: its window sits in Word's window tree, so while it hangs
        /// Word's own window would hang with it. When it answers again for 1 s, the window comes back into the pane.
        /// </summary>
        void Watch()
        {
            Safe("watchdog", WatchCore);
            try { _watchdog?.Change(500, Timeout.Infinite); }
            catch (ObjectDisposedException ex) { Log("watchdog stopped meanwhile: " + ex); }
        }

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
                _taken = true; _everTaken = true; _takenAt = DateTime.Now;
                try { BeginInvoke((Action)(() => { Place(true); EndVeil(); })); } catch (InvalidOperationException ex) { Log("closing meanwhile: " + ex); }   // placed: visible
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
            ShowStoreTitleBarParts(frame, false);
        }

        static void ShowStoreTitleBarParts(IntPtr frame, bool show)
        {
            EnumChildWindows(frame, (c, l) =>
            {
                if (ClassOf(c) == "ApplicationFrameTitleBarWindow" && IsWindowVisible(c) != show) ShowWindowAsync(c, show ? 8 /*SW_SHOWNA*/ : 0 /*SW_HIDE*/);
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
            if (!_overlay || !_taken || IsDisposed || _mixedHandle == IntPtr.Zero || _closeStarted != 0) return;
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
            if (w == IntPtr.Zero || _mixedHandle == IntPtr.Zero || _closeStarted != 0) return;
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
                _hiddenByUs = true;                              // not the program hiding its window (no replacement hunt)
                SetWindowPos(w, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_HIDEWINDOW | SWP_ASYNCWINDOWPOS);
                return;
            }
            _hiddenByUs = false;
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
                Queue(() =>
                {
                    if (w != _window) return;
                    IntPtr rgn = CreateRectRgn(region.Left, region.Top, region.Right, region.Bottom);
                    // Taken: the system owns the region from now on. Refused: it is still ours to delete.
                    if (SetWindowRgn(w, rgn, true) == 0) { DeleteObject(rgn); Log("window region refused"); }
                });
            }
        }

        static string ClassOf(IntPtr h) { var sb = new StringBuilder(64); GetClassName(h, sb, 64); return sb.ToString(); }

        /// <summary>The program processes messages (answers an empty message within the time given). Blocks: never on Word's thread.</summary>
        static bool Responds(IntPtr window, uint ms) =>
            SendMessageTimeout(window, 0 /*WM_NULL*/, IntPtr.Zero, IntPtr.Zero, 0x2 /*SMTO_ABORTIFHUNG*/, ms, out _) != IntPtr.Zero;

        /// <summary>Runs an entry point called by Windows or a timer: an error is logged (and a start that failed is reported), never thrown into Word.</summary>
        void Safe(string where, Action body)
        {
            try { body(); }
            catch (Exception ex)
            {
                Log(where + " failed: " + ex);
                if (_window == IntPtr.Zero && !InvokeRequired && _tick.Enabled && !IsDisposed)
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
            try { _work.Add(a); } catch (InvalidOperationException ex) { Log("worker closed meanwhile: " + ex); }
        }

        // ---------------------------------------------------------------- log: a file beside the add-in (Word has no console)

        static readonly object LogLock = new object();
        const long LogMax = 1024 * 1024;

        internal static void Log(string s)
        {
            string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + " [" + Thread.CurrentThread.ManagedThreadId + "] " + s;
            Debug.WriteLine("[ProgramInPane] " + line);
            try
            {
                lock (LogLock)
                {
                    string dir = System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "logs");
                    System.IO.Directory.CreateDirectory(dir);
                    string file = System.IO.Path.Combine(dir, "program-in-pane.log");
                    var info = new System.IO.FileInfo(file);
                    if (info.Exists && info.Length > LogMax)
                    {
                        // Capped: the older half-megabytes go to one previous file.
                        string old = System.IO.Path.Combine(dir, "program-in-pane.old.log");
                        if (System.IO.File.Exists(old)) System.IO.File.Delete(old);
                        System.IO.File.Move(file, old);
                    }
                    System.IO.File.AppendAllText(file, line + Environment.NewLine);
                }
            }
            catch (Exception ex) { Debug.WriteLine("[ProgramInPane] log file not written: " + ex); }
        }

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

        // ---------------------------------------------------------------- closing

        /// <summary>What a closing pane hands to the thread pool: the program to close, the pane's own fields cleared.</summary>
        sealed class Leaving
        {
            public IntPtr Window, Job, Orig;
            public Process Process;
            public bool Started, Overlay, Store;
            public uint WindowPid;
            public long RootCreated, WindowCreated, OrigStyle, OrigEx;
        }

        /// <summary>
        /// Closes the program - called by the side pane before the view is disposed (its window is a grandchild of
        /// this control: disposing first would destroy it, unsaved work and all). The window leaves the pane and gets
        /// a close request; the task ends once it is out (at most 2 s). Then, on its own: a program that shows a window
        /// (a save prompt) is handed to the user and waited for - never ended; one with no window left is ended after
        /// 3 s, with every process it started. A program not started here is given back as it was, never closed.
        /// </summary>
        public Task CloseAsync()
        {
            if (Interlocked.Exchange(ref _closeStarted, 1) != 0) return Task.CompletedTask;
            if (!InvokeRequired)
            {
                _tick.Stop(); Unhook(); EndVeil();
            }
            else Log("closing off Word's thread: hooks and timers stay until the add-in unloads");
            var wd = _watchdog; _watchdog = null; wd?.Dispose();
            var l = new Leaving
            {
                Window = _window, Job = _job, Process = _process, Started = _started, Overlay = _overlay, Store = _storeApp,
                WindowPid = _windowPid, RootCreated = _rootCreated, WindowCreated = _windowCreated,
                Orig = _origWindow, OrigStyle = _origStyle, OrigEx = _origEx,
            };
            _window = IntPtr.Zero; _job = IntPtr.Zero; _process = null;
            ReleaseTakenHandle();
            var released = Task.Run(() => { try { Release(l); } catch (Exception ex) { Log("release failed: " + ex); } });
            var ended = released.ContinueWith(_ => EndProgram(l), TaskScheduler.Default);
            lock (Sync) { ClosingTasks.RemoveAll(t => t.IsCompleted); ClosingTasks.Add(ended); }
            return Task.WhenAny(released, Task.Delay(2000));
        }

        /// <summary>Thread pool: the window out of the pane (hidden), then asked to close. Never on Word's thread: a busy program blocks these calls.</summary>
        static void Release(Leaving l)
        {
            IntPtr w = l.Window;
            if (!l.Started)
            {
                if (l.Orig != IntPtr.Zero && IsWindow(l.Orig)) GiveBack(l);
                return;
            }
            if (w == IntPtr.Zero || !IsWindow(w))
            {
                // Nothing hosted yet: close whatever it has open.
                if (l.Process == null) return;
                var pids = LeavingPids(l);
                EnumWindows((h, x) => { GetWindowThreadProcessId(h, out uint q); if (pids.Contains(q) && GetWindow(h, GW_OWNER) == IntPtr.Zero && IsWindowVisible(h)) PostMessage(h, WM_CLOSE, IntPtr.Zero, IntPtr.Zero); return true; }, IntPtr.Zero);
                return;
            }
            // A Store app's frame stays where it is (its save prompt is drawn inside it); a desktop window is hidden
            // first - a prompt it shows is a window of its own, handed to the user below.
            if (!l.Store) SetWindowPos(w, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_HIDEWINDOW);
            if (l.Overlay) SetWindowLongPtr(w, GWL_HWNDPARENT, IntPtr.Zero);
            else SetParent(w, IntPtr.Zero);
            PostMessage(w, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            Log("window 0x" + w.ToInt64().ToString("X") + " out of the pane, asked to close");
        }

        /// <summary>Not started by this pane: given back as a normal window (out of the pane, frame back), not closed.</summary>
        static void GiveBack(Leaving l)
        {
            IntPtr o = l.Orig;
            SetWindowRgn(o, IntPtr.Zero, false);
            SetWindowLongPtr(o, GWL_HWNDPARENT, IntPtr.Zero);
            SetParent(o, IntPtr.Zero);
            SetWindowLongPtr(o, GWL_STYLE, new IntPtr(l.OrigStyle)); SetWindowLongPtr(o, GWL_EXSTYLE, new IntPtr(l.OrigEx));
            if (l.Store) ShowStoreTitleBarParts(o, true);
            SetWindowPos(o, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
            Log("window 0x" + o.ToInt64().ToString("X") + " given back to its program");
        }

        static HashSet<uint> LeavingPids(Leaving l)
        {
            var pids = (l.Job != IntPtr.Zero ? JobPids(l.Job) : null) ?? (l.Process != null ? ProcessTree(l.Process.Id, l.RootCreated) : new HashSet<uint>());
            // The window's own process too: a program that restarted itself (paint.net) may be no child of the one started.
            if (l.WindowPid != 0 && !l.Store) pids.UnionWith(ProcessTree((int)l.WindowPid, l.WindowCreated));
            return pids;
        }

        /// <summary>
        /// Thread pool, after the close request. Waits while the program shows a window (the user is answering a save
        /// prompt: the window is handed to the user, and Word ending no longer ends it); ends it once it has shown no
        /// window for 3 s. A program not started here is never ended.
        /// </summary>
        static void EndProgram(Leaving l)
        {
            try
            {
                if (!l.Started || l.Process == null) return;
                bool handed = false;
                var quietSince = DateTime.Now;
                while (true)
                {
                    var pids = LeavingPids(l);
                    if (pids.Count == 0) { Log("program closed"); return; }
                    IntPtr shown = l.Store ? (IsWindow(l.Window) && IsWindowVisible(l.Window) ? l.Window : IntPtr.Zero) : VisibleWindowOf(pids);
                    if (shown != IntPtr.Zero)
                    {
                        // Store app: its frame still up 1.5 s after the request - something to answer inside it.
                        if (!handed && (!l.Store || (DateTime.Now - quietSince).TotalSeconds > 1.5)) { handed = true; HandToUser(l, shown); }
                        if (handed || !l.Store) quietSince = DateTime.Now;
                    }
                    else if ((DateTime.Now - quietSince).TotalSeconds > 3)
                    {
                        if (l.Job != IntPtr.Zero && !TerminateJobObject(l.Job, 1)) Log("job not ended, error " + Marshal.GetLastWin32Error());
                        KillAll(LeavingPids(l));
                        Log("program showed no window for 3 s after the close request - ended");
                        return;
                    }
                    Thread.Sleep(handed ? 1000 : 200);
                }
            }
            catch (Exception ex) { Log("ending program failed: " + ex); }
            finally
            {
                if (l.Job != IntPtr.Zero) CloseHandle(l.Job);
                l.Process?.Dispose();
            }
        }

        /// <summary>The program asks something before closing (save changes?): its window back on the desktop, framed, in front.</summary>
        static void HandToUser(Leaving l, IntPtr shown)
        {
            Log("program shows a window after the close request (a save prompt?) - handed to the user, not ended");
            if (l.Job != IntPtr.Zero && !SetJobKill(l.Job, false)) Log("job kept its end-with-Word limit, error " + Marshal.GetLastWin32Error());
            IntPtr w = l.Window;
            if (w != IntPtr.Zero && IsWindow(w))
            {
                SetWindowRgn(w, IntPtr.Zero, false);
                if (l.Store) { SetWindowLongPtr(w, GWL_STYLE, new IntPtr(GetWindowLongPtr(w, GWL_STYLE).ToInt64() | WS_OVERLAPPEDWINDOW)); ShowStoreTitleBarParts(w, true); }
                else
                {
                    SetWindowLongPtr(w, GWL_STYLE, new IntPtr((GetWindowLongPtr(w, GWL_STYLE).ToInt64() | WS_OVERLAPPEDWINDOW) & ~WS_CHILD));
                    SetWindowLongPtr(w, GWL_EXSTYLE, new IntPtr((GetWindowLongPtr(w, GWL_EXSTYLE).ToInt64() & ~WS_EX_TOOLWINDOW) | WS_EX_APPWINDOW));
                }
                var area = Screen.FromHandle(w).WorkingArea;
                int width = Math.Min(1000, area.Width * 3 / 4), height = Math.Min(750, area.Height * 3 / 4);
                SetWindowPos(w, IntPtr.Zero, area.Left + (area.Width - width) / 2, area.Top + (area.Height - height) / 2, width, height,
                    SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_ASYNCWINDOWPOS);
            }
            if (!SetForegroundWindow(shown)) Log("prompt not brought forward");
        }

        const int GWL_HWNDPARENT = -8, GWL_STYLE = -16, GWL_EXSTYLE = -20;
        const uint EVENT_OBJECT_SHOW = 0x8002, EVENT_OBJECT_HIDE = 0x8003;
        const uint GA_ROOT = 2, EVENT_SYSTEM_FOREGROUND = 0x3, EVENT_SYSTEM_MINIMIZESTART = 0x16, EVENT_SYSTEM_MINIMIZEEND = 0x17,
            SWP_NOMOVE = 0x2, SWP_NOSIZE = 0x1, SWP_HIDEWINDOW = 0x80;
        const long WS_EX_TOOLWINDOW = 0x80, WS_OVERLAPPEDWINDOW = 0x00CF0000;
        const uint GW_HWNDPREV = 3;
        const uint GW_OWNER = 4, EVENT_OBJECT_DESTROY = 0x8001, EVENT_OBJECT_LOCATIONCHANGE = 0x800B, WINEVENT_OUTOFCONTEXT = 0;
        const long WS_CAPTION = 0x00C00000, WS_THICKFRAME = 0x00040000, WS_SYSMENU = 0x00080000, WS_MINIMIZEBOX = 0x00020000,
            WS_MAXIMIZEBOX = 0x00010000, WS_POPUP = 0x80000000L, WS_CHILD = 0x40000000, WS_MAXIMIZE = 0x01000000, WS_MINIMIZE = 0x20000000;
        const long WS_EX_NOPARENTNOTIFY = 0x4, WS_EX_DLGMODALFRAME = 0x1, WS_EX_CLIENTEDGE = 0x200, WS_EX_WINDOWEDGE = 0x100, WS_EX_APPWINDOW = 0x40000, WS_EX_STATICEDGE = 0x20000;
        const uint SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_FRAMECHANGED = 0x20, SWP_SHOWWINDOW = 0x40, SWP_ASYNCWINDOWPOS = 0x4000, WM_CLOSE = 0x10;
        const uint CREATE_BREAKAWAY_FROM_JOB = 0x01000000, CREATE_SUSPENDED = 0x4;
        const uint JOB_OBJECT_LIMIT_BREAKAWAY_OK = 0x800, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
        const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, SYNCHRONIZE = 0x100000, STILL_ACTIVE = 259;
        const int STARTF_USESHOWWINDOW = 0x1, STARTF_USEPOSITION = 0x4, AO_NOSPLASHSCREEN = 0x4;
        const short SW_SHOWMINNOACTIVE = 7;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct STARTUPINFO { public int cb; public string lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
        struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct PROCESSENTRY32 { public uint dwSize, cntUsage, th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID, cntThreads, th32ParentProcessID; public int pcPriClassBase; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile; }
        [StructLayout(LayoutKind.Sequential)]
        struct JOBOBJECT_BASIC_LIMIT_INFORMATION { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
        [StructLayout(LayoutKind.Sequential)]
        struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
        [StructLayout(LayoutKind.Sequential)]
        struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION { public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CreateProcess(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
        [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint length);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length, IntPtr returned);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
        [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
        [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
        [DllImport("kernel32.dll")] static extern void GetSystemTimeAsFileTime(out long time);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")] static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 e);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")] static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 e);

        static long NowFileTime() { GetSystemTimeAsFileTime(out long t); return t; }
        static long CreatedAt(IntPtr process) => GetProcessTimes(process, out long c, out _, out _, out _) ? c : 0;
        /// <summary>A process's creation time (FILETIME), or 0 when it is gone or can't be read.</summary>
        static long CreatedAt(uint pid)
        {
            IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (h == IntPtr.Zero) return 0;
            try { return CreatedAt(h); }
            finally { CloseHandle(h); }
        }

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
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr h, IntPtr region, bool redraw);
        [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int l, int t, int r, int b);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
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
