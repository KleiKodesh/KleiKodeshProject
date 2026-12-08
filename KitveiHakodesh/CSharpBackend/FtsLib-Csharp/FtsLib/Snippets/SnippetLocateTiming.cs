using System.Diagnostics;
using System.Threading;

namespace FtsLib.Snippets
{
    /// <summary>
    /// Speed audit (issue #403), temporary: CPU time of the snippet locate's parts, summed over
    /// all threads. <see cref="Take"/> returns them and starts again from zero.
    /// </summary>
    public static class SnippetLocateTiming
    {
        internal static long TokenizeTicks, WindowTicks, MarksTicks, Chars, Tokens, Lines;

        internal static void Add(ref long counter, long value) => Interlocked.Add(ref counter, value);

        static long Ms(ref long ticks) => Interlocked.Exchange(ref ticks, 0) * 1000 / Stopwatch.Frequency;

        public static string Take()
        {
            long tokenize = Ms(ref TokenizeTicks), window = Ms(ref WindowTicks), marks = Ms(ref MarksTicks);
            long chars = Interlocked.Exchange(ref Chars, 0), tokens = Interlocked.Exchange(ref Tokens, 0), lines = Interlocked.Exchange(ref Lines, 0);
            return "locate CPU ms (all threads): tokenize " + tokenize + ", window " + window + ", marks " + marks
                + "; " + lines + " lines, " + chars + " chars, " + tokens + " words; cores " + System.Environment.ProcessorCount;
        }
    }
}
