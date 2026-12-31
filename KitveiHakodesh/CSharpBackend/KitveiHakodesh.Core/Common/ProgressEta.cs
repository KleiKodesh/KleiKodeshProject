using System;
using System.Collections.Generic;

namespace KitveiHakodesh.Core.Common
{
    /// <summary>
    /// Time left of a counted piece of work, from its speed over the last minute: every report moves it, and a stall
    /// makes it grow. Null until there is enough to measure. Thread-safe.
    /// </summary>
    public sealed class ProgressEta
    {
        private const long WindowMs = 60_000, SampleEveryMs = 1_000, MeasureAtLeastMs = 5_000;

        private readonly object _lock = new object();
        private readonly Queue<(long At, long Done)> _samples = new Queue<(long At, long Done)>();
        private long _lastAt, _done, _total;

        public void Report(long done, long total)
        {
            long now = Environment.TickCount64;
            lock (_lock)
            {
                // started over, or another piece of work: the old speed says nothing about it
                if (done < _done || total != _total) _samples.Clear();
                _done = done;
                _total = total;
                DropOld(now);
                if (_samples.Count > 0 && now - _lastAt < SampleEveryMs) return;
                _samples.Enqueue((now, done));
                _lastAt = now;
            }
        }

        public int? SecondsLeft
        {
            get
            {
                long now = Environment.TickCount64;
                lock (_lock)
                {
                    DropOld(now);
                    if (_samples.Count == 0 || _total <= 0) return null;
                    var first = _samples.Peek();
                    long tookMs = now - first.At, did = _done - first.Done;
                    if (tookMs < MeasureAtLeastMs || did <= 0) return null;
                    double seconds = Math.Max(0, _total - _done) * (tookMs / 1000.0) / did;
                    return seconds < int.MaxValue ? (int)Math.Ceiling(seconds) : (int?)null;
                }
            }
        }

        private void DropOld(long now)
        {
            while (_samples.Count > 0 && now - _samples.Peek().At > WindowMs) _samples.Dequeue();
        }
    }
}
