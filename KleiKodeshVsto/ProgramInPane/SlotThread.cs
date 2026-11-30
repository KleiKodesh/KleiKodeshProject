using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace KleiKodesh.ProgramInPane
{
    /// <summary>
    /// A thread of its own with a message loop, owning one window: the slot that a program's window is moved into.
    /// Disposing it destroys the slot and ends the thread.
    /// </summary>
    internal sealed class SlotThread : IDisposable
    {
        readonly Control _poster;
        public readonly IntPtr Handle;

        public SlotThread(IntPtr parent, IntPtr dpiContext, int width, int height)
        {
            Control poster = null; IntPtr handle = IntPtr.Zero; Exception failure = null;
            using (var ready = new ManualResetEventSlim())
            {
                var thread = new Thread(() =>
                {
                    try
                    {
                        SetThreadDpiAwarenessContext(dpiContext);       // the slot matches the program's DPI mode
                        poster = new Control(); _ = poster.Handle;
                        var slot = new NativeWindow();
                        slot.CreateHandle(new CreateParams
                        {
                            Parent = parent, Width = width, Height = height,
                            Style = WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                            ExStyle = WS_EX_NOPARENTNOTIFY,            // no synchronous notices to Word's panel
                        });
                        handle = slot.Handle;
                    }
                    catch (Exception ex) { failure = ex; }
                    finally { ready.Set(); }
                    if (failure == null) Application.Run();
                }) { IsBackground = true, Name = "ExeInPane slot" };
                thread.SetApartmentState(ApartmentState.STA);
                thread.Start();
                ready.Wait();
            }
            if (failure != null) throw new InvalidOperationException("slot thread failed: " + failure.Message, failure);
            _poster = poster; Handle = handle;
        }

        /// <summary>Runs on the slot's thread, later; never waits for it.</summary>
        public void Post(Action action)
        {
            try { _poster.BeginInvoke(action); }
            catch (Exception ex) when (ex is InvalidOperationException || ex is ObjectDisposedException) { /* closing */ }
        }

        public void Dispose() => Post(() => { DestroyWindow(Handle); _poster.Dispose(); Application.ExitThread(); });

        const int WS_CHILD = 0x40000000, WS_VISIBLE = 0x10000000, WS_CLIPCHILDREN = 0x02000000, WS_CLIPSIBLINGS = 0x04000000, WS_EX_NOPARENTNOTIFY = 0x4;
        [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    }
}
