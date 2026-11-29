using KitveiHakodesh.Core.LocalFiles;

namespace KitveiHakodeshService.Tests;

/// <summary>
/// The in-place PDF save journal (PdfSaveJournal): the decision on a file found with a journal, and the
/// real recovery on small scratch files (never the app folder: the journal files live in a scratch folder).
/// Cases: no journal, complete, never started, half-written (new section shorter and longer than the
/// old), shorter than the section's place, anchor mismatch, something appended by another tool.
/// Run: --pdfjournal-selftest
/// </summary>
internal static class PdfSaveJournalCheck
{
    private static int _failures;

    private static void Check(bool ok, string what)
    {
        Console.WriteLine((ok ? "  ok   " : "  FAIL ") + what);
        if (!ok) _failures++;
    }

    private static byte[] Bytes(int length, byte seed)
    {
        var b = new byte[length];
        for (int i = 0; i < length; i++) b[i] = (byte)(seed + i * 7);
        return b;
    }

    private static byte[] Join(params byte[][] parts) => parts.SelectMany(p => p).ToArray();

    public static int Run()
    {
        _failures = 0;
        string dir = Path.Combine(AppContext.BaseDirectory, "pdfjournal-selftest-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            Scenarios(dir);
            Parsing();
        }
        finally
        {
            try { Directory.Delete(dir, true); } catch { /* scratch */ }
        }
        Console.WriteLine(_failures == 0 ? "pdf save journal selftest: PASS" : $"pdf save journal selftest: {_failures} FAILURES");
        return _failures;
    }

    private sealed class Case
    {
        public string Pdf = "";
        public string Journal = "";
        public byte[] Original = new byte[0];
        public PdfSaveJournalEntry Entry = new();
        public byte[] NewTail = new byte[0];
    }

    /// <summary>A file of `head` bytes + an old section, its journal for a save that replaces the old section by `newTail`.</summary>
    private static Case Make(string dir, string name, int newTailLength)
    {
        var c = new Case { Pdf = Path.Combine(dir, name + ".pdf"), Journal = Path.Combine(dir, name + ".journal") };
        byte[] head = Bytes(4000, 1);
        byte[] oldTail = Bytes(300, 50);
        c.Original = Join(head, oldTail);
        c.NewTail = Bytes(newTailLength, 99);
        File.WriteAllBytes(c.Pdf, c.Original);
        c.Entry = new PdfSaveJournalEntry
        {
            Path = c.Pdf,
            Offset = head.Length,
            OriginalLength = c.Original.Length,
            ExpectedNewLength = head.Length + c.NewTail.Length,
            Anchor = head.Skip(head.Length - 1000).ToArray(),
            OldTail = oldTail,
            NewTailSha = System.Security.Cryptography.SHA256.HashData(c.NewTail),
        };
        File.WriteAllText(c.Journal, PdfSaveJournal.Serialize(c.Entry));
        return c;
    }

    private static void Scenarios(string dir)
    {
        // No journal: nothing to do (Recover on a path with no journal file).
        Check(PdfSaveJournal.Recover(Path.Combine(dir, "never-saved.pdf")) == PdfSaveRecoveryOutcome.None, "no journal -> None");

        // Complete: the new section is fully on disk.
        var done = Make(dir, "done", 200);
        File.WriteAllBytes(done.Pdf, Join(done.Original.Take(4000).ToArray(), done.NewTail));
        Check(PdfSaveJournal.Resolve(done.Entry, done.Journal) == PdfSaveRecoveryOutcome.Completed, "complete -> Completed");
        Check(!File.Exists(done.Journal), "complete -> journal deleted");
        Check(File.ReadAllBytes(done.Pdf).Length == 4200, "complete -> file untouched");

        // Never started: the file is exactly the original.
        var fresh = Make(dir, "fresh", 200);
        Check(PdfSaveJournal.Resolve(fresh.Entry, fresh.Journal) == PdfSaveRecoveryOutcome.Untouched, "never started -> Untouched");
        Check(!File.Exists(fresh.Journal), "never started -> journal deleted");

        // Half-written, new section LONGER than the old one: part of it is on disk.
        var longer = Make(dir, "longer", 800);
        File.WriteAllBytes(longer.Pdf, Join(longer.Original.Take(4000).ToArray(), longer.NewTail.Take(350).ToArray()));
        Check(PdfSaveJournal.Resolve(longer.Entry, longer.Journal) == PdfSaveRecoveryOutcome.RolledBack, "half-written (longer) -> RolledBack");
        Check(File.ReadAllBytes(longer.Pdf).SequenceEqual(longer.Original), "half-written (longer) -> the exact original is back");
        Check(!File.Exists(longer.Journal), "half-written (longer) -> journal deleted");

        // Half-written, new section SHORTER: it overwrote the front of the old section, the cut never came.
        var shorter = Make(dir, "shorter", 100);
        File.WriteAllBytes(shorter.Pdf, Join(shorter.Original.Take(4000).ToArray(), shorter.NewTail, shorter.Original.Skip(4100).ToArray()));
        Check(PdfSaveJournal.Resolve(shorter.Entry, shorter.Journal) == PdfSaveRecoveryOutcome.RolledBack, "half-written (shorter) -> RolledBack");
        Check(File.ReadAllBytes(shorter.Pdf).SequenceEqual(shorter.Original), "half-written (shorter) -> the exact original is back");

        // Shorter than the section's place: not this file as it was - never touched, journal kept.
        var cut = Make(dir, "cut", 200);
        File.WriteAllBytes(cut.Pdf, cut.Original.Take(3000).ToArray());
        Check(PdfSaveJournal.Resolve(cut.Entry, cut.Journal) == PdfSaveRecoveryOutcome.Doubt, "shorter than the section's place -> Doubt");
        Check(File.Exists(cut.Journal) && File.ReadAllBytes(cut.Pdf).Length == 3000, "shorter -> journal kept, file untouched");

        // Anchor mismatch: the bytes before the section differ (another file under the same name).
        var other = Make(dir, "other", 200);
        byte[] changed = (byte[])other.Original.Clone();
        changed[3500] ^= 0xFF;
        File.WriteAllBytes(other.Pdf, changed);
        Check(PdfSaveJournal.Resolve(other.Entry, other.Journal) == PdfSaveRecoveryOutcome.Doubt, "anchor mismatch -> Doubt");
        Check(File.Exists(other.Journal) && File.ReadAllBytes(other.Pdf).SequenceEqual(changed), "anchor mismatch -> journal kept, file untouched");

        // Another tool appended after the save began: never cut that off.
        var grown = Make(dir, "grown", 200);
        File.WriteAllBytes(grown.Pdf, Join(grown.Original, Bytes(5000, 3)));
        Check(PdfSaveJournal.Resolve(grown.Entry, grown.Journal) == PdfSaveRecoveryOutcome.Doubt, "longer than old and new -> Doubt");
        Check(File.ReadAllBytes(grown.Pdf).Length == 4300 + 5000, "longer -> file untouched");

        // The file is gone: nothing to protect, journal removed.
        var gone = Make(dir, "gone", 200);
        File.Delete(gone.Pdf);
        Check(PdfSaveJournal.Resolve(gone.Entry, gone.Journal) == PdfSaveRecoveryOutcome.None && !File.Exists(gone.Journal), "file gone -> None, journal removed");

        // A save that is still writing holds its journal: a recovery (another tab opening the file) leaves it alone.
        var live = Make(dir, "live", 200);
        File.Delete(live.Journal);
        byte[] liveTail = live.Original.Skip(4000).ToArray();
        Check(PdfSaveJournal.Begin(live.Pdf, 4000, live.Original.Length, live.Entry.Anchor, liveTail, live.NewTail), "Begin writes the journal and takes the lock");
        string liveJournal = PdfSaveJournal.JournalFile(live.Pdf);
        Check(PdfSaveJournal.Recover(live.Pdf) == PdfSaveRecoveryOutcome.None && File.Exists(liveJournal), "recovery while a save holds the lock -> left alone");
        PdfSaveJournal.Complete(live.Pdf);
        Check(!File.Exists(liveJournal), "Complete -> journal deleted");
        Check(PdfSaveJournal.Begin(live.Pdf, 4000, live.Original.Length, live.Entry.Anchor, liveTail, live.NewTail), "the lock is free again after Complete");
        Check(PdfSaveJournal.RecoverOwn(live.Pdf) == PdfSaveRecoveryOutcome.Untouched && !File.Exists(liveJournal), "the saver's own failure recovery settles and releases its journal");

        // A journal no state of the file explains (the file was changed by another tool) does not block saving for good.
        var stale = Make(dir, "stale", 200);
        File.Delete(stale.Journal);
        stale.Entry.Anchor = Bytes(1000, 77); // not the bytes before the section
        string staleJournal = PdfSaveJournal.JournalFile(stale.Pdf);
        Directory.CreateDirectory(Path.GetDirectoryName(staleJournal)!);
        File.WriteAllText(staleJournal, PdfSaveJournal.Serialize(stale.Entry));
        byte[] realAnchor = stale.Original.Skip(3000).Take(1000).ToArray();
        string? staleResult = PdfIncrementalSaveWriter.WriteTail(stale.Pdf, 4000, stale.NewTail, realAnchor, stale.Original.Length);
        Check(staleResult == null, "a journal in doubt does not refuse the save (" + staleResult + ")");
        Check(File.ReadAllBytes(stale.Pdf).SequenceEqual(Join(stale.Original.Take(4000).ToArray(), stale.NewTail)), "the save wrote the new section");
        Check(!File.Exists(staleJournal), "no journal is left behind after that save");

        // The pure decision on its own.
        var e = Make(dir, "pure", 200).Entry;
        byte[] sha = System.Security.Cryptography.SHA256.HashData(Bytes(200, 99));
        Check(PdfSaveJournal.Decide(e, e.ExpectedNewLength, e.Anchor, sha) == PdfSaveJournalVerdict.Completed, "Decide: complete");
        Check(PdfSaveJournal.Decide(e, e.Offset - 1, e.Anchor, sha) == PdfSaveJournalVerdict.Doubt, "Decide: shorter than the place");
        Check(PdfSaveJournal.Decide(e, e.OriginalLength, null, sha) == PdfSaveJournalVerdict.Doubt, "Decide: anchor unreadable");
    }

    private static void Parsing()
    {
        var e = new PdfSaveJournalEntry
        {
            Path = @"C:\books\a b.pdf", Offset = 2000, OriginalLength = 2100, ExpectedNewLength = 2200,
            Anchor = Bytes(100, 1), OldTail = Bytes(100, 2), NewTailSha = Bytes(32, 3),
        };
        string text = PdfSaveJournal.Serialize(e);
        var back = PdfSaveJournal.Parse(text);
        Check(back != null && back.Path == e.Path && back.Offset == 2000 && back.OldTail.SequenceEqual(e.OldTail), "journal text round-trips");
        Check(PdfSaveJournal.Parse(text.Substring(0, text.Length - 8)) == null, "a journal cut short is not read (no 'end')");
        Check(PdfSaveJournal.Parse("garbage") == null, "garbage is not a journal");
    }
}
