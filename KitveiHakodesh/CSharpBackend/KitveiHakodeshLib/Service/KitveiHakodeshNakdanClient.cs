using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace KitveiHakodeshLib.Service
{
    /// <summary>
    /// Offline nikud for the Word add-in's Nakdan pane, done by the service (ops nakdanVowelize /
    /// nakdanWordOptions, Core Nakdan\NakdimonNakdan). The model runs there, not in Word: Office
    /// loads its own onnxruntime.dll into Word, and the ONNX wrapper binds to that copy by name.
    ///
    /// The pane owns the service during a call and for 3 minutes after it (a lease), so the next
    /// click finds the model loaded but an idle Nakdan pane never keeps the service alive. Messages are written and read by hand (this library carries no
    /// MessagePack package), in the shapes of the service's RpcRequest / RpcEnvelope.
    /// </summary>
    public static class KitveiHakodeshNakdanClient
    {
        private static readonly KitveiHakodeshServiceLauncher Launcher = new KitveiHakodeshServiceLauncher();
        private static readonly IKitveiHakodeshServiceChannel Plain = new KitveiHakodeshServicePipeChannel();
        private static readonly IKitveiHakodeshServiceChannel SelfStarting = new KitveiHakodeshServiceSelfStartingChannel(Plain, Launcher);

        /// <summary>After the last Nakdan call the pane keeps owning the service this long, so the next
        /// click finds it running with the model loaded; then it lets go and the service may stop.</summary>
        private static readonly TimeSpan Lease = TimeSpan.FromMinutes(3);
        private static readonly object LeaseLock = new object();
        private static Timer _leaseTimer;
        private static bool _leased;
        private static DateTime _lastUseUtc;

        /// <summary>The service exe is installed beside the add-in (Kitvei Hakodesh was installed).</summary>
        public static bool IsAvailable => KitveiHakodeshServiceLauncher.FindExecutable() != null;

        /// <summary>
        /// Starts the service and loads the model in the background (the pane calls it when offline
        /// nikud is chosen), so the first real request does not wait for either. Never throws.
        /// </summary>
        public static async Task WarmUpAsync(CancellationToken cancellationToken)
        {
            try
            {
                await VowelizeAsync("א", cancellationToken).ConfigureAwait(false);   // one letter: loads the model
            }
            catch (Exception ex)
            {
                System.Diagnostics.Trace.WriteLine("Nakdan warm-up failed: " + ex);
            }
        }

        /// <summary>The text (undotted) with the model's nikud after each Hebrew letter.</summary>
        public static async Task<string> VowelizeAsync(string text, CancellationToken cancellationToken)
        {
            var args = new MsgPackWriter();
            args.MapHeader(1); args.Str("Text"); args.Str(text ?? string.Empty);
            MsgPackReader result = await CallAsync("nakdanVowelize", args.ToArray(), cancellationToken).ConfigureAwait(false);
            return result.ReadStr() ?? string.Empty;
        }

        /// <summary>Vowelings of the word of <paramref name="length"/> characters at <paramref name="offset"/> in <paramref name="context"/>, most likely first.</summary>
        public static async Task<List<string>> WordOptionsAsync(string context, int offset, int length, CancellationToken cancellationToken)
        {
            var args = new MsgPackWriter();
            args.MapHeader(3); args.Str("Context"); args.Str(context ?? string.Empty); args.Str("Offset"); args.Int(offset); args.Str("Length"); args.Int(length);
            MsgPackReader result = await CallAsync("nakdanWordOptions", args.ToArray(), cancellationToken).ConfigureAwait(false);
            int count = result.ReadArrayHeader();
            var options = new List<string>(Math.Max(count, 0));
            for (int i = 0; i < count; i++)
                options.Add(result.ReadStr() ?? string.Empty);
            return options;
        }

        /// <summary>
        /// Starts the service if needed, owns it for this call, returns the reply's Result. All of it on
        /// a pool thread: the launcher's checks (pipe listing, service manager) and the pipe connect are
        /// partly synchronous, and the caller is Word's UI thread - run there, they froze Word.
        /// </summary>
        private static Task<MsgPackReader> CallAsync(string op, byte[] args, CancellationToken cancellationToken) =>
            Task.Run(() => CallOnPoolAsync(op, args, cancellationToken), cancellationToken);

        private static async Task<MsgPackReader> CallOnPoolAsync(string op, byte[] args, CancellationToken cancellationToken)
        {
            var request = new MsgPackWriter();
            request.MapHeader(2);
            request.Str("Op"); request.Str(op);
            request.Str("Args"); request.Bin(args);

            await Launcher.EnsureRunningAsync(cancellationToken).ConfigureAwait(false);
            RenewLease();
            byte[] reply = await SelfStarting.CallAsync(request.ToArray(), cancellationToken).ConfigureAwait(false);
            RenewLease();
            return ReadEnvelope(op, reply);
        }

        /// <summary>Owns the service now and for <see cref="Lease"/> after this call.</summary>
        private static void RenewLease()
        {
            lock (LeaseLock)
            {
                _lastUseUtc = DateTime.UtcNow;
                if (!_leased)
                {
                    _leased = true;
                    KitveiHakodeshServiceOwnership.WindowOpened(Plain);
                }
                if (_leaseTimer == null)
                    _leaseTimer = new Timer(_ => EndLease(), null, Lease, Timeout.InfiniteTimeSpan);
                else
                    _leaseTimer.Change(Lease, Timeout.InfiniteTimeSpan);
            }
        }

        private static void EndLease()
        {
            lock (LeaseLock)
            {
                if (!_leased) return;
                // A call renewed the lease after this callback was already queued: wait out the rest.
                TimeSpan left = _lastUseUtc + Lease - DateTime.UtcNow;
                if (left > TimeSpan.Zero)
                {
                    _leaseTimer.Change(left, Timeout.InfiniteTimeSpan);
                    return;
                }
                _leased = false;
            }
            KitveiHakodeshServiceOwnership.WindowClosed();   // on the timer's pool thread; waits up to 2 s
        }

        /// <summary>RpcEnvelope { Ok, Result (bin), Error, Detail, HandledErrors }: the Result, or an exception.</summary>
        private static MsgPackReader ReadEnvelope(string op, byte[] reply)
        {
            var r = new MsgPackReader(reply);
            bool ok = false;
            byte[] result = null;
            string error = null, detail = null;
            int fields = r.ReadMapHeader();
            for (int i = 0; i < fields; i++)
            {
                switch (r.ReadStr())
                {
                    case "Ok": ok = r.ReadBool(); break;
                    case "Result": result = r.ReadBin(); break;
                    case "Error": error = r.ReadStr(); break;
                    case "Detail": detail = r.ReadStr(); break;
                    default: r.Skip(); break;
                }
            }
            if (!ok || result == null)
                throw new InvalidOperationException("Kitvei Hakodesh service, " + op + ": " + (error ?? "no result") +
                                                    (detail != null ? Environment.NewLine + detail : string.Empty));
            return new MsgPackReader(result);
        }

        /// <summary>The few MessagePack writes these requests need.</summary>
        private sealed class MsgPackWriter
        {
            private readonly MemoryStream _s = new MemoryStream();

            public byte[] ToArray() => _s.ToArray();

            public void MapHeader(int n) => _s.WriteByte((byte)(0x80 | n));   // fixmap (n < 16)

            public void Int(int v)
            {
                _s.WriteByte(0xD2);
                Big((uint)v, 4);
            }

            public void Str(string v)
            {
                byte[] b = Encoding.UTF8.GetBytes(v);
                if (b.Length < 32) _s.WriteByte((byte)(0xA0 | b.Length));
                else if (b.Length <= 0xFF) { _s.WriteByte(0xD9); _s.WriteByte((byte)b.Length); }
                else if (b.Length <= 0xFFFF) { _s.WriteByte(0xDA); Big((uint)b.Length, 2); }
                else { _s.WriteByte(0xDB); Big((uint)b.Length, 4); }
                _s.Write(b, 0, b.Length);
            }

            public void Bin(byte[] b)
            {
                if (b.Length <= 0xFF) { _s.WriteByte(0xC4); _s.WriteByte((byte)b.Length); }
                else if (b.Length <= 0xFFFF) { _s.WriteByte(0xC5); Big((uint)b.Length, 2); }
                else { _s.WriteByte(0xC6); Big((uint)b.Length, 4); }
                _s.Write(b, 0, b.Length);
            }

            private void Big(uint v, int bytes)
            {
                for (int i = bytes - 1; i >= 0; i--)
                    _s.WriteByte((byte)(v >> (8 * i)));
            }
        }

        /// <summary>The few MessagePack reads these replies need; anything else is skipped.</summary>
        private sealed class MsgPackReader
        {
            private readonly byte[] _b;
            private int _p;

            public MsgPackReader(byte[] bytes) { _b = bytes; }

            private byte Next() => _b[_p++];

            private long Big(int bytes)
            {
                long v = 0;
                for (int i = 0; i < bytes; i++) v = (v << 8) | Next();
                return v;
            }

            public int ReadMapHeader()
            {
                byte t = Next();
                if ((t & 0xF0) == 0x80) return t & 0x0F;
                if (t == 0xDE) return (int)Big(2);
                if (t == 0xDF) return (int)Big(4);
                throw new InvalidDataException("MessagePack: map expected, got 0x" + t.ToString("X2"));
            }

            public int ReadArrayHeader()
            {
                byte t = Next();
                if ((t & 0xF0) == 0x90) return t & 0x0F;
                if (t == 0xDC) return (int)Big(2);
                if (t == 0xDD) return (int)Big(4);
                if (t == 0xC0) return 0;
                throw new InvalidDataException("MessagePack: array expected, got 0x" + t.ToString("X2"));
            }

            public bool ReadBool()
            {
                byte t = Next();
                if (t == 0xC3) return true;
                if (t == 0xC2) return false;
                throw new InvalidDataException("MessagePack: bool expected, got 0x" + t.ToString("X2"));
            }

            public string ReadStr()
            {
                byte t = Next();
                int len;
                if ((t & 0xE0) == 0xA0) len = t & 0x1F;
                else if (t == 0xD9) len = (int)Big(1);
                else if (t == 0xDA) len = (int)Big(2);
                else if (t == 0xDB) len = (int)Big(4);
                else if (t == 0xC0) return null;
                else throw new InvalidDataException("MessagePack: string expected, got 0x" + t.ToString("X2"));
                string s = Encoding.UTF8.GetString(_b, _p, len);
                _p += len;
                return s;
            }

            public byte[] ReadBin()
            {
                byte t = Next();
                int len;
                if (t == 0xC4) len = (int)Big(1);
                else if (t == 0xC5) len = (int)Big(2);
                else if (t == 0xC6) len = (int)Big(4);
                else if (t == 0xC0) return null;
                else throw new InvalidDataException("MessagePack: bin expected, got 0x" + t.ToString("X2"));
                var v = new byte[len];
                Buffer.BlockCopy(_b, _p, v, 0, len);
                _p += len;
                return v;
            }

            /// <summary>Skips one value of any type.</summary>
            public void Skip()
            {
                byte t = Next();
                if (t <= 0x7F || t >= 0xE0 || t == 0xC0 || t == 0xC2 || t == 0xC3) return;       // fixint, nil, bool
                if ((t & 0xE0) == 0xA0) { _p += t & 0x1F; return; }                              // fixstr
                if ((t & 0xF0) == 0x80) { int n = t & 0x0F; for (int i = 0; i < 2 * n; i++) Skip(); return; }
                if ((t & 0xF0) == 0x90) { int n = t & 0x0F; for (int i = 0; i < n; i++) Skip(); return; }
                switch (t)
                {
                    case 0xCC: case 0xD0: _p += 1; return;
                    case 0xCD: case 0xD1: _p += 2; return;
                    case 0xCE: case 0xD2: case 0xCA: _p += 4; return;
                    case 0xCF: case 0xD3: case 0xCB: _p += 8; return;
                    case 0xD9: case 0xC4: _p += (int)Big(1); return;
                    case 0xDA: case 0xC5: _p += (int)Big(2); return;
                    case 0xDB: case 0xC6: _p += (int)Big(4); return;
                    case 0xDC: { int n = (int)Big(2); for (int i = 0; i < n; i++) Skip(); return; }
                    case 0xDD: { int n = (int)Big(4); for (int i = 0; i < n; i++) Skip(); return; }
                    case 0xDE: { int n = (int)Big(2); for (int i = 0; i < 2 * n; i++) Skip(); return; }
                    case 0xDF: { int n = (int)Big(4); for (int i = 0; i < 2 * n; i++) Skip(); return; }
                    case 0xD4: _p += 2; return; case 0xD5: _p += 3; return; case 0xD6: _p += 5; return;
                    case 0xD7: _p += 9; return; case 0xD8: _p += 17; return;
                    case 0xC7: { int n = (int)Big(1); _p += 1 + n; return; }
                    case 0xC8: { int n = (int)Big(2); _p += 1 + n; return; }
                    case 0xC9: { int n = (int)Big(4); _p += 1 + n; return; }
                }
                throw new InvalidDataException("MessagePack: unknown type 0x" + t.ToString("X2"));
            }
        }
    }
}
