using Microsoft.Web.WebView2.Core;
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace KitveiHakodeshLib.Bridge
{
    /// <summary>
    /// One reply of the service, in memory the page reads as well: the way of an answer that a click waits for.
    ///
    /// After a click Chromium holds every task of the page back until the frame the click asked for is drawn
    /// (main_thread_scheduler_impl.cc MainThreadSchedulerImpl::Policy::IsQueueEnabled, kDeferRendererTasksAfterInput), so the ordinary answer, a task, comes one frame late.
    /// The page reads this memory inside that very frame instead (serviceReplyBuffer.ts). The ordinary answer is always sent as well,
    /// and is the only one when the reply does not fit, is an error, or comes after the frame.
    ///
    /// Layout, little-endian: [i32 number of the request][i32 length][bytes]. The number is taken away first and written last, so a page that
    /// sees its request's has all of it; the page has one such request out at a time (sent again when the service died: the same number).
    ///
    /// One a page: made when the page asks for it, freed when the page goes. A request keeps the one it came with, so an
    /// answer to a page that is gone is never written into the next page's.
    /// </summary>
    internal sealed class ServiceReplyBuffer : IDisposable
    {
        public const string PageEvent = "serviceReplyBuffer";
        private const int HeaderBytes = 8;
        private const int Bytes = 256 * 1024;

        private readonly object _gate = new object();
        private readonly CoreWebView2SharedBuffer _shared;
        private readonly IntPtr _memory;
        private bool _isFreed;

        /// <summary>UI thread only, as every WebView2 call; <see cref="Write"/> only touches the memory.</summary>
        public ServiceReplyBuffer(CoreWebView2 core)
        {
            _shared = core.Environment.CreateSharedBuffer(Bytes);
            _memory = _shared.Buffer;
            core.PostSharedBufferToScript(_shared, CoreWebView2SharedBufferAccess.ReadOnly, "{\"event\":\"" + PageEvent + "\"}");
        }

        /// <summary>Any thread.</summary>
        public void Write(int request, byte[] reply)
        {
            if (reply.Length > Bytes - HeaderBytes) return;
            lock (_gate)
            {
                if (_isFreed) return;
                Marshal.WriteInt32(_memory, 0);
                Thread.MemoryBarrier();
                Marshal.WriteInt32(_memory, 4, reply.Length);
                Marshal.Copy(reply, 0, IntPtr.Add(_memory, HeaderBytes), reply.Length);
                Thread.MemoryBarrier();
                Marshal.WriteInt32(_memory, request);
            }
        }

        /// <summary>UI thread only.</summary>
        public void Dispose()
        {
            lock (_gate)
            {
                if (_isFreed) return;
                _isFreed = true;
            }
            _shared.Dispose();
        }
    }
}
