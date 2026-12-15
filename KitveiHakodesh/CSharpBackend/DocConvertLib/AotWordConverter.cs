#if NET10_0_OR_GREATER
using System.Runtime.InteropServices;

namespace DocConvertLib;

/// <summary>
/// Converts a document to PDF by driving Microsoft Word over COM — WITHOUT the Office PIA and
/// WITHOUT <c>dynamic</c>, both of which native AOT disables (built-in COM interop + DLR codegen
/// are off in the published service). Instead it activates Word via <c>CoCreateInstance</c> and
/// calls <c>IDispatch::GetIDsOfNames</c>/<c>Invoke</c> through raw vtable function pointers.
/// Function pointers + <c>LibraryImport</c> P/Invoke are fully AOT-safe (no reflection, no runtime
/// codegen), so this links and runs under NativeAOT — verified end-to-end (RTF → valid PDF).
///
/// It is the AOT-viable equivalent of KitveiHakodeshLib WordToPdfConverter's core:
///   Word.Application (Visible=false, DisplayAlerts=0) → Documents.Open(path, ReadOnly) →
///   Document.SaveAs2(out, wdFormatPDF=17) → Close → Quit.
///
/// TWO x64 landmines (both learned the hard way): VARIANT is 24 bytes on x64 (its union's largest
/// member is BRECORD = two pointers), not 16 — a wrong size misaligns multi-arg rgvarg arrays;
/// and Document.Close is NOT Release — the interface pointer must be released too or WINWORD never
/// exits. Requires Word installed. ~3.5-4s per conversion (Word cold start).
/// </summary>
public static unsafe partial class AotWordConverter
{
    [LibraryImport("ole32.dll")]
    private static partial int CoInitializeEx(nint pvReserved, uint dwCoInit);
    [LibraryImport("ole32.dll")]
    private static partial void CoUninitialize();
    [LibraryImport("ole32.dll", StringMarshalling = StringMarshalling.Utf16)]
    private static partial int CLSIDFromProgID(string lpszProgID, out Guid lpclsid);
    [LibraryImport("ole32.dll")]
    private static partial int CoCreateInstance(in Guid rclsid, nint pUnkOuter, uint dwClsContext, in Guid riid, out nint ppv);
    // Bind to an ALREADY-RUNNING Word from the ROT. Marshal.GetActiveObject is not available
    // under AOT (it lives in the removed built-in COM interop), so call the OLE APIs directly.
    [LibraryImport("oleaut32.dll")]
    private static partial int GetActiveObject(in Guid rclsid, nint pvReserved, out nint ppunk);

    [LibraryImport("user32.dll", StringMarshalling = StringMarshalling.Utf16)]
    private static partial nint FindWindowW(string? lpClassName, string? lpWindowName);
    [LibraryImport("user32.dll")]
    private static partial uint GetWindowThreadProcessId(nint hWnd, out uint lpdwProcessId);
    [LibraryImport("kernel32.dll")]
    private static partial nint OpenProcess(uint dwDesiredAccess, [MarshalAs(UnmanagedType.Bool)] bool bInheritHandle, uint dwProcessId);
    [LibraryImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool TerminateProcess(nint hProcess, uint uExitCode);
    [LibraryImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool CloseHandle(nint hObject);
    private const uint PROCESS_TERMINATE = 0x0001;

    private const uint COINIT_APARTMENTTHREADED = 0x2;
    private const uint CLSCTX_LOCAL_SERVER = 0x4;
    private static Guid IID_IDispatch = new("00020400-0000-0000-C000-000000000046");

    private const ushort DISPATCH_METHOD = 1, DISPATCH_PROPERTYGET = 2, DISPATCH_PROPERTYPUT = 4;
    private const int DISPID_PROPERTYPUT = -3;

    private const ushort VT_I4 = 3, VT_BSTR = 8, VT_DISPATCH = 9, VT_ERROR = 10, VT_BOOL = 11,
                         VT_UNKNOWN = 13;
    private const int DISP_E_PARAMNOTFOUND = unchecked((int)0x80020004);
    private const int DISP_E_EXCEPTION = unchecked((int)0x80020009);

    // 24 bytes on x64: vt(2) + 6 reserved, then an 8-byte-aligned union whose largest member
    // (BRECORD = two pointers) is 16 bytes. A wrong size misaligns multi-arg rgvarg arrays.
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct VARIANT
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public nint ptr;   // BSTR / IDispatch*
        [FieldOffset(8)] public int i4;      // I4 / BOOL / SCODE
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DISPPARAMS
    {
        public nint rgvarg;            // VARIANT*
        public nint rgdispidNamedArgs; // int*
        public uint cArgs;
        public uint cNamedArgs;
    }

    private static nint Vtbl(nint obj, int slot) => (*(nint**)obj)[slot];

    private static void Release(nint obj)
    {
        if (obj == 0) return;
        ((delegate* unmanaged[Stdcall]<nint, uint>)Vtbl(obj, 2))(obj);
    }

    /// <summary>IUnknown::QueryInterface (vtable slot 0) — GetActiveObject hands back an IUnknown,
    /// but every Invoke helper here needs an IDispatch.</summary>
    private static nint QueryInterface(nint obj, in Guid iid)
    {
        var fn = (delegate* unmanaged[Stdcall]<nint, Guid*, nint*, int>)Vtbl(obj, 0);
        nint result;
        fixed (Guid* pIid = &iid)
        {
            if (fn(obj, pIid, &result) < 0) return 0;
        }
        return result;
    }

    private static int GetDispId(nint disp, string name)
    {
        var fn = (delegate* unmanaged[Stdcall]<nint, Guid*, ushort**, uint, uint, int*, int>)Vtbl(disp, 5);
        nint namePtr = Marshal.StringToHGlobalUni(name);
        try
        {
            ushort* p = (ushort*)namePtr;
            Guid iid = Guid.Empty;
            int dispid;
            int hr = fn(disp, &iid, &p, 1, 0, &dispid);
            if (hr < 0) throw new COMException($"GetIDsOfNames('{name}') failed", hr);
            return dispid;
        }
        finally { Marshal.FreeHGlobal(namePtr); }
    }

    /// <summary>Raw IDispatch::Invoke. <paramref name="argsReversed"/> must already be in COM order
    /// (LAST positional arg first). Returns the result VARIANT (caller owns it).</summary>
    private static VARIANT Invoke(nint disp, int dispid, ushort flags, VARIANT[] argsReversed)
    {
        var fn = (delegate* unmanaged[Stdcall]<nint, int, Guid*, uint, ushort, DISPPARAMS*, VARIANT*, nint, nint, int>)Vtbl(disp, 6);

        int n = argsReversed.Length;
        nint argMem = n > 0 ? Marshal.AllocHGlobal(sizeof(VARIANT) * n) : 0;
        nint namedMem = 0;
        try
        {
            for (int i = 0; i < n; i++) ((VARIANT*)argMem)[i] = argsReversed[i];

            var dp = new DISPPARAMS { rgvarg = argMem, cArgs = (uint)n };
            if (flags == DISPATCH_PROPERTYPUT)
            {
                namedMem = Marshal.AllocHGlobal(sizeof(int));
                *(int*)namedMem = DISPID_PROPERTYPUT;
                dp.rgdispidNamedArgs = namedMem;
                dp.cNamedArgs = 1;
            }

            Guid iid = Guid.Empty;
            VARIANT result = default;
            byte* exBuf = stackalloc byte[64]; // EXCEPINFO (x64): bstrDescription @16, scode @56
            // REQUIRED, not defensive init: the error path frees the three BSTR slots, so a
            // slot the callee did not fill has to read as NULL rather than as stack garbage.
            for (int i = 0; i < 64; i++) exBuf[i] = 0;
            int hr = fn(disp, dispid, &iid, 0, flags, &dp, &result, (nint)exBuf, 0);
            if (hr < 0)
            {
                string extra = "";
                if (hr == DISP_E_EXCEPTION)
                {
                    // EXCEPINFO (x64): bstrSource @8, bstrDescription @16, bstrHelpFile @24.
                    // Whichever of the three the callee filled in are ours to free — we only
                    // read the description, but leaving the other two allocated leaks them on
                    // every Word error. (In the pfnDeferredFillIn form all three come back
                    // NULL and the loop below no-ops; we never invoke that callback.) This
                    // relies on exBuf being zeroed above — without it these offsets would be
                    // arbitrary stack qwords handed to SysFreeString.
                    nint descBstr = *(nint*)(exBuf + 16);
                    int scode = *(int*)(exBuf + 56);
                    string? desc = descBstr != 0 ? Marshal.PtrToStringBSTR(descBstr) : "";
                    foreach (int off in stackalloc int[] { 8, 16, 24 })
                    {
                        nint b = *(nint*)(exBuf + off);
                        if (b != 0) Marshal.FreeBSTR(b);
                    }
                    extra = $" [scode=0x{scode:X8} desc='{desc}']";
                }
                throw new COMException($"Word Invoke(dispid={dispid}) hr=0x{hr:X8}{extra}", hr);
            }
            return result;
        }
        finally
        {
            // Free the CONTENTS of the argument VARIANTs, not just the array holding them.
            // Bstr() allocates on the COM heap and the callee does not take ownership of
            // caller-supplied args, so without this every Bstr(path) argument leaks.
            for (int i = 0; i < n; i++) ClearVariant(ref argsReversed[i]);
            if (argMem != 0) Marshal.FreeHGlobal(argMem);
            if (namedMem != 0) Marshal.FreeHGlobal(namedMem);
        }
    }

    /// <summary>Release whatever a VARIANT owns and blank it. Safe to call twice: it clears
    /// <c>vt</c>, so a second call is a no-op. Only BSTR and IDispatch carry an allocation —
    /// I4/BOOL/ERROR are inline values with nothing to free.</summary>
    private static void ClearVariant(ref VARIANT v)
    {
        if (v.vt == VT_BSTR && v.ptr != 0) Marshal.FreeBSTR(v.ptr);
        // VT_UNKNOWN is refcounted the same way as VT_DISPATCH — Release lives at vtable
        // slot 2 on IUnknown, which IDispatch derives from, so one path covers both.
        else if ((v.vt == VT_DISPATCH || v.vt == VT_UNKNOWN) && v.ptr != 0) Release(v.ptr);
        v.vt = 0; // VT_EMPTY
        v.ptr = 0;
    }

    private static VARIANT Bstr(string s) => new() { vt = VT_BSTR, ptr = Marshal.StringToBSTR(s) };
    private static VARIANT I4(int v) => new() { vt = VT_I4, i4 = v };
    private static VARIANT Bool(bool b) => new() { vt = VT_BOOL, i4 = b ? -1 : 0 };
    private static VARIANT Missing() => new() { vt = VT_ERROR, i4 = DISP_E_PARAMNOTFOUND };

    // Invoke returns a VARIANT the caller owns. Every wrapper below must therefore either
    // hand that ownership on (PropGetDispatch / InvokeMethodDispatch return the raw pointer
    // and the caller Releases it) or clear it. A discarded result that happened to be an
    // IDispatch is exactly what leaves a WINWORD process running after we Quit.

    /// <summary>Resolve <paramref name="name"/> and Invoke it. Arguments are evaluated by the
    /// CALLER before this runs, so a GetDispId failure would otherwise strand every BSTR in
    /// <paramref name="argsReversed"/> — Invoke's finally is what frees them, and it never
    /// runs if we never get there. Own the args from here on.</summary>
    private static VARIANT InvokeNamed(nint disp, string name, ushort flags, VARIANT[] argsReversed)
    {
        int dispid;
        try
        {
            dispid = GetDispId(disp, name);
        }
        catch
        {
            for (int i = 0; i < argsReversed.Length; i++) ClearVariant(ref argsReversed[i]);
            throw;
        }
        return Invoke(disp, dispid, flags, argsReversed); // clears the args in its own finally
    }

    private static void PropPut(nint disp, string name, VARIANT val)
    {
        var r = InvokeNamed(disp, name, DISPATCH_PROPERTYPUT, [val]);
        ClearVariant(ref r);
    }

    private static nint PropGetDispatch(nint disp, string name)
    {
        var r = InvokeNamed(disp, name, DISPATCH_PROPERTYGET, []);
        if (r.vt != VT_DISPATCH)
        {
            ClearVariant(ref r); // wrong type, but it may still own a BSTR
            throw new COMException($"'{name}' did not return an IDispatch (vt={r.vt})");
        }
        return r.ptr; // ownership transfers to the caller
    }

    private static nint InvokeMethodDispatch(nint disp, string name, VARIANT[] argsReversed)
    {
        var r = InvokeNamed(disp, name, DISPATCH_METHOD, argsReversed);
        if (r.vt == VT_DISPATCH) return r.ptr; // ownership transfers to the caller
        ClearVariant(ref r);
        return 0;
    }

    private static void InvokeMethodVoid(nint disp, string name, VARIANT[] argsReversed)
    {
        // "Void" describes how we use it, not what Word returns — e.g. Documents.Open-shaped
        // calls hand back an IDispatch even when we ignore it. Clear it or it leaks.
        var r = InvokeNamed(disp, name, DISPATCH_METHOD, argsReversed);
        ClearVariant(ref r);
    }

    /// <summary>Convert <paramref name="sourcePath"/> to a PDF at <paramref name="outputPath"/> via
    /// Word. Throws COMException on failure (e.g. Word not installed). Releases every interface and
    /// Quits Word, so no WINWORD process is orphaned.
    /// <para><paramref name="cancellation"/>: Documents.Open / SaveAs2 of a big file block for minutes
    /// and cannot be interrupted over COM, so a cancel ends the WINWORD process THIS call started -
    /// found by a unique caption on its own main window, held by a process handle taken right after
    /// it started, so no other Word (the user's) is ever touched. The blocked call then fails and
    /// this throws <see cref="OperationCanceledException"/>.</para>
    /// <para><paramref name="onStage"/>: told each step as it begins: 1 starting Word, 2 opening the
    /// document, 4 writing the PDF (3, preparing, exists only in KitveiHakodeshLib's converter).</para>
    /// <para><paramref name="saveFormat"/>: Word's WdSaveFormat: 17 PDF, 12 .docx.</para></summary>
    public static void Convert(string sourcePath, string outputPath, CancellationToken cancellation = default, Action<int>? onStage = null, int saveFormat = 17)
    {
        cancellation.ThrowIfCancellationRequested();
        int hr = CoInitializeEx(0, COINIT_APARTMENTTHREADED);
        bool coInit = hr >= 0; // RPC_E_CHANGED_MODE (already MTA by the runtime) is fine — Word works via proxy
        nint app = 0, docs = 0, doc = 0, ownProcess = 0;
        CancellationTokenRegistration cancelRegistration = default;
        try
        {
            onStage?.Invoke(1);
            if (CLSIDFromProgID("Word.Application", out Guid clsid) < 0)
                throw new COMException("Word is not installed (Word.Application ProgID not found).");
            HashSet<int>? wordsBefore = cancellation.CanBeCanceled ? WordProcessIds() : null;
            if (CoCreateInstance(in clsid, 0, CLSCTX_LOCAL_SERVER, in IID_IDispatch, out app) < 0 || app == 0)
                throw new COMException("Failed to start Word (CoCreateInstance).");

            PropPut(app, "Visible", Bool(false));
            PropPut(app, "DisplayAlerts", I4(0)); // wdAlertsNone

            if (wordsBefore is not null)
            {
                ownProcess = OpenOwnWordProcess(app, wordsBefore);
                if (ownProcess != 0)
                {
                    nint processToEnd = ownProcess;
                    cancelRegistration = cancellation.Register(() => TerminateProcess(processToEnd, 1));
                }
            }
            cancellation.ThrowIfCancellationRequested();

            onStage?.Invoke(2);
            docs = PropGetDispatch(app, "Documents");
            // Open(FileName, ConfirmConversions, ReadOnly, AddToRecentFiles) — reversed for rgvarg.
            doc = InvokeMethodDispatch(docs, "Open", [Bool(false), Bool(true), Missing(), Bstr(sourcePath)]);
            if (doc == 0) throw new COMException("Documents.Open returned no document.");

            onStage?.Invoke(4);
            InvokeMethodVoid(doc, "SaveAs2", [I4(saveFormat), Bstr(outputPath)]);
            InvokeMethodVoid(doc, "Close", [I4(0)]);                       // wdDoNotSaveChanges
            Release(doc); doc = 0; // Close is NOT Release — drop the ref or Word never exits
        }
        catch (Exception ex) when (ex is not OperationCanceledException && cancellation.IsCancellationRequested)
        {
            // The blocked COM call failed because the cancel ended our Word.
            throw new OperationCanceledException("Word conversion cancelled", ex, cancellation);
        }
        finally
        {
            cancelRegistration.Dispose();   // waits for a running terminate; none fires after this
            bool ended = cancellation.IsCancellationRequested && ownProcess != 0;
            // A terminated Word cannot answer: skip Close / Quit (each would only wait for the RPC to fail).
            if (doc != 0) { if (!ended) { try { InvokeMethodVoid(doc, "Close", [I4(0)]); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.Convert", swallowed); } } Release(doc); }
            if (docs != 0) Release(docs);
            if (app != 0) { if (!ended) { try { InvokeMethodVoid(app, "Quit", []); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.Convert", swallowed); } } Release(app); }
            if (ownProcess != 0) CloseHandle(ownProcess);
            if (coInit) CoUninitialize();
        }
    }

    /// <summary>Word's window caption before we tag it (null when it cannot be read: then it is not put back).</summary>
    private static string? CaptionOf(nint app)
    {
        try
        {
            var v = InvokeNamed(app, "Caption", DISPATCH_PROPERTYGET, []);
            string? caption = v.vt == VT_BSTR && v.ptr != 0 ? Marshal.PtrToStringBSTR(v.ptr) : null;
            ClearVariant(ref v);
            return caption;
        }
        catch { return null; }
    }

    private static HashSet<int> WordProcessIds()
    {
        var ids = new HashSet<int>();
        foreach (var process in System.Diagnostics.Process.GetProcessesByName("WINWORD"))
            using (process) ids.Add(process.Id);
        return ids;
    }

    /// <summary>A terminate handle on the WINWORD process behind <paramref name="app"/> (0 when it
    /// cannot be found). Word has no process-id property: give the instance a unique caption and
    /// find its hidden main window ("OpusApp") by that caption. Only a process that did not exist
    /// before our CoCreateInstance qualifies; when none started (COM handed back a Word that was
    /// already running - the user's), nothing is touched, not even its caption.</summary>
    private static nint OpenOwnWordProcess(nint app, HashSet<int> wordsBefore)
    {
        var started = WordProcessIds();
        started.ExceptWith(wordsBefore);
        if (started.Count == 0) return 0;
        string caption = "KitveiHakodesh conversion " + Guid.NewGuid().ToString("N");
        try { PropPut(app, "Caption", Bstr(caption)); } catch { return 0; }
        for (int attempt = 0; attempt < 200; attempt++)   // up to 5 s: a loaded machine can be slow to create the window
        {
            nint window = FindWindowW("OpusApp", caption);
            if (window != 0)
            {
                GetWindowThreadProcessId(window, out uint processId);
                return processId != 0 && started.Contains((int)processId) ? OpenProcess(PROCESS_TERMINATE, false, processId) : 0;
            }
            Thread.Sleep(25);
        }
        return 0;
    }

    /// <summary>
    /// Open an HTML string as a new document in Word. The AOT-viable equivalent of
    /// KitveiHakodeshLib WordExporter.ExportCore, so dev's "ייצא ל-Word" behaves like the
    /// published app (where the same button goes through the WebView2 bridge instead).
    ///
    /// Word imports HTML by OPENING it as a file — there is no "insert this string" API — so the
    /// html is written to a temp .html named after the book title, exactly as hosted does. The
    /// file is deliberately NOT deleted on success: Word has it open, and deleting it out from
    /// under the user breaks Save. Reuses a running Word when there is one, and never Quits —
    /// the document is left open and visible. Must run on an STA thread (see ExportAsync).
    /// <para><paramref name="cancellation"/>: Documents.Open of a big export blocks and cannot be
    /// interrupted over COM. When this call STARTED Word (none was running), a cancel ends that
    /// WINWORD process - found exactly as <see cref="Convert"/> finds its own (new process since the
    /// start + unique caption on its main window + a terminate handle) - and this throws
    /// <see cref="OperationCanceledException"/>. When Word was already running (the user's), it is
    /// never ended: the open runs to completion, then the exported document alone is closed
    /// unsaved, so the user's Word and documents are left exactly as they were.</para>
    /// </summary>
    public static void ExportHtml(string html, string title, CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        int hr = CoInitializeEx(0, COINIT_APARTMENTTHREADED);
        bool coInit = hr >= 0;
        nint app = 0, docs = 0, doc = 0, ownProcess = 0;
        CancellationTokenRegistration cancelRegistration = default;

        // A FRESH directory per export, so the file name can stay the book's title while the path
        // is still unique. BuildSafeFileName is deterministic — and its no-title fallback is a
        // CONSTANT — so exporting twice used to resolve to the same path, and the second
        // WriteAllText threw a sharing violation because Word still had the first one open. A
        // successful export must never be what blocks the next one.
        string exportDir = System.IO.Path.Combine(ExportsRoot, Guid.NewGuid().ToString("N"));
        System.IO.Directory.CreateDirectory(exportDir);

        string tempFile = System.IO.Path.Combine(exportDir, BuildSafeFileName(title) + ".html");
        System.IO.File.WriteAllText(tempFile, html, new System.Text.UTF8Encoding(true));

        // Collect previous runs' leftovers; a successful export deliberately leaves its file for
        // Word. Best-effort, never allowed to fail the export.
        PurgeOldExports(exportDir);

        bool opened = false, startedWord = false, terminated = false;
        try
        {
            if (CLSIDFromProgID("Word.Application", out Guid clsid) < 0)
                throw new COMException("Word is not installed (Word.Application ProgID not found).");

            HashSet<int> wordsBefore = WordProcessIds();
            app = AcquireRunningOrNew(in clsid, out startedWord);
            if (startedWord)
            {
                // Still hidden: the unique caption is set, its window found, and the caption put back
                // ("" restores Word's own) before the user sees the window.
                string? caption = CaptionOf(app);
                ownProcess = OpenOwnWordProcess(app, wordsBefore);
                if (caption is not null) { try { PropPut(app, "Caption", Bstr(caption)); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.ExportHtml", swallowed); } }
                if (ownProcess != 0)
                {
                    nint processToEnd = ownProcess;
                    cancelRegistration = cancellation.Register(() => { terminated = true; TerminateProcess(processToEnd, 1); });
                }
            }
            cancellation.ThrowIfCancellationRequested();

            PropPut(app, "Visible", Bool(true));

            docs = PropGetDispatch(app, "Documents");
            // Open(FileName, ConfirmConversions, ReadOnly, AddToRecentFiles) — reversed for rgvarg.
            // ReadOnly false and AddToRecentFiles false, matching the hosted call.
            doc = InvokeMethodDispatch(docs, "Open", [Bool(false), Bool(false), Bool(false), Bstr(tempFile)]);
            if (doc == 0) throw new COMException("Documents.Open returned no document.");
            if (cancellation.IsCancellationRequested)
            {
                // Cancelled while Word was opening it (a Word that was not ours to end): take back
                // only what this export added - its own document, unsaved.
                try { InvokeMethodVoid(doc, "Close", [I4(0)]); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.ExportHtml", swallowed); }   // wdDoNotSaveChanges
                throw new OperationCanceledException("Word export cancelled", cancellation);
            }
            opened = true;
            cancelRegistration.Dispose();   // done: a late cancel must not end the Word now showing the export

            try { InvokeMethodVoid(app, "Activate", []); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.ExportHtml", swallowed); }
        }
        catch (Exception ex) when (ex is not OperationCanceledException && cancellation.IsCancellationRequested)
        {
            // The blocked Open failed because the cancel ended our own Word.
            throw new OperationCanceledException("Word export cancelled", ex, cancellation);
        }
        finally
        {
            cancelRegistration.Dispose();   // waits for a running terminate; none fires after this
            if (ownProcess != 0) CloseHandle(ownProcess);
            // A Word this call STARTED that never got to show the user anything (cancelled before
            // it could be tagged and ended, or failed) is Quit: Word does not exit when its last
            // automation reference is released, so it would linger as a hidden
            // "WINWORD /Automation -Embedding". app came from our own CoCreateInstance, which
            // always starts a new Word, so this is never the user's. One the cancel ended cannot answer.
            if (startedWord && !opened && !terminated && app != 0) { try { InvokeMethodVoid(app, "Quit", [I4(0)]); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.ExportHtml", swallowed); } }   // wdDoNotSaveChanges
            // Only clean up if Word never got it open (after the Quit, so Word no longer holds it);
            // otherwise leave it for the next run's PurgeOldExports — deleting it would break the user's Save.
            if (!opened) { try { System.IO.Directory.Delete(exportDir, true); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.ExportHtml", swallowed); } }
            if (doc != 0) Release(doc);
            if (docs != 0) Release(docs);
            // Quit (above) only before the export is open — after that the user is looking at it.
            if (app != 0) Release(app);
            if (coInit) CoUninitialize();
        }
    }

    // Inside the app's own folder (the app never writes outside it).
    private static string ExportsRoot => System.IO.Path.Combine(
        KitveiHakodesh.Core.Common.AppRootFolder.Path, KitveiHakodesh.Core.Common.AppRootFolder.WordExports);

    /// <summary>
    /// Deletes export directories from previous runs, skipping <paramref name="keep"/> and
    /// anything recent enough that Word may still hold it. Mirrors KitveiHakodeshLib
    /// WordExporter.PurgeOldExports — a successful export leaves its file behind on purpose, so
    /// the next export is what collects the last one. Entirely best-effort.
    /// </summary>
    private static void PurgeOldExports(string keep)
    {
        try
        {
            string root = ExportsRoot;
            if (!System.IO.Directory.Exists(root)) return;

            DateTime cutoff = DateTime.UtcNow.AddDays(-1);
            foreach (string dir in System.IO.Directory.GetDirectories(root))
            {
                if (string.Equals(dir, keep, StringComparison.OrdinalIgnoreCase)) continue;
                try
                {
                    if (System.IO.Directory.GetCreationTimeUtc(dir) > cutoff) continue;
                    System.IO.Directory.Delete(dir, true);
                }
                catch { /* still open in Word, or not ours to delete */ }
            }
        }
        catch { /* the sweep is never worth failing an export over */ }
    }

    /// <summary>Strips characters that are invalid in a file name, so a book title can be used as
    /// one. Mirrors KitveiHakodeshLib WordExporter.BuildSafeFileName.</summary>
    private static string BuildSafeFileName(string title)
    {
        string name = string.IsNullOrWhiteSpace(title) ? "KitveiHakodesh" : title.Trim();
        foreach (char c in System.IO.Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
        // Keep well clear of MAX_PATH once the temp dir and extension are added. 80 matches
        // KitveiHakodeshLib WordExporter.BuildSafeFileName, so the two legs name files alike.
        return name.Length > 80 ? name.Substring(0, 80) : name;
    }

    /// <summary>
    /// Paste whatever is on the Windows clipboard into Word at the cursor. The AOT-viable
    /// equivalent of KitveiHakodeshLib WordExporter.PasteAtCursorCore, so dev behaves like the
    /// published app (where the same menu item goes through the WebView2 bridge instead).
    ///
    /// Unlike <see cref="Convert"/> this REUSES a running Word when there is one — pasting into a
    /// hidden throwaway instance would be useless, the user wants it in the document they are
    /// looking at. Only spawns Word when none is running, and never Quits: the window is left
    /// open and activated for the user. Must run on an STA thread (see PasteAsync).
    /// </summary>
    /// <para><paramref name="cancellation"/>: a Word this paste STARTED (none was running) is ended
    /// on cancel, found as <see cref="Convert"/> finds its own. The user's running Word is never
    /// ended: a cancel before the paste skips it; a paste Word has begun cannot be interrupted over
    /// COM and is left as Word made it - their document is never undone or closed.</para>
    public static void PasteAtCursor(CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        int hr = CoInitializeEx(0, COINIT_APARTMENTTHREADED);
        bool coInit = hr >= 0;
        nint app = 0, docs = 0, doc = 0, window = 0, selection = 0, ownProcess = 0;
        CancellationTokenRegistration cancelRegistration = default;
        bool pasted = false, startedWord = false, terminated = false;
        try
        {
            if (CLSIDFromProgID("Word.Application", out Guid clsid) < 0)
                throw new COMException("Word is not installed (Word.Application ProgID not found).");

            // Prefer the instance the user already has open.
            HashSet<int> wordsBefore = WordProcessIds();
            app = AcquireRunningOrNew(in clsid, out startedWord);
            if (startedWord)
            {
                string? caption = CaptionOf(app);
                ownProcess = OpenOwnWordProcess(app, wordsBefore);
                if (caption is not null) { try { PropPut(app, "Caption", Bstr(caption)); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.PasteAtCursor", swallowed); } }
                if (ownProcess != 0)
                {
                    nint processToEnd = ownProcess;
                    cancelRegistration = cancellation.Register(() => { terminated = true; TerminateProcess(processToEnd, 1); });
                }
            }
            cancellation.ThrowIfCancellationRequested();

            // Visible always — the point is for the user to see the pasted text. A reused
            // instance is already visible; a spawned one would otherwise stay hidden.
            PropPut(app, "Visible", Bool(true));

            docs = PropGetDispatch(app, "Documents");
            if (GetInt(docs, "Count") == 0)
                doc = InvokeMethodDispatch(docs, "Add", []);

            // Selection hangs off the active window, matching the hosted path
            // (app.ActiveDocument.ActiveWindow.Selection).
            window = PropGetDispatch(app, "ActiveWindow");
            selection = PropGetDispatch(window, "Selection");

            // wdFormatSurroundingFormattingWithEmphasis (20) is Word's "Merge Formatting": the
            // text takes the destination's font instead of the web default Word would otherwise
            // import as direct character formatting. Falls back to a plain Paste, exactly like
            // the hosted path — PasteAndFormat is format-sensitive and can reject a payload
            // plain Paste accepts, and dropping the user's paste entirely is worse.
            cancellation.ThrowIfCancellationRequested();   // the last point a paste into the user's Word can be skipped
            try { InvokeMethodVoid(selection, "PasteAndFormat", [I4(20)]); }
            catch { InvokeMethodVoid(selection, "Paste", []); }
            pasted = true;
            cancelRegistration.Dispose();   // done: a late cancel must not end the Word now showing the paste

            try { InvokeMethodVoid(app, "Activate", []); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.PasteAtCursor", swallowed); }
        }
        catch (Exception ex) when (ex is not OperationCanceledException && cancellation.IsCancellationRequested)
        {
            // A blocked call failed because the cancel ended our own Word.
            throw new OperationCanceledException("Word paste cancelled", ex, cancellation);
        }
        finally
        {
            cancelRegistration.Dispose();
            if (ownProcess != 0) CloseHandle(ownProcess);
            // A Word this paste STARTED that never received the paste is Quit (see ExportHtml): it
            // would otherwise linger hidden. Never the user's - app came from our own CoCreateInstance.
            if (startedWord && !pasted && !terminated && app != 0) { try { InvokeMethodVoid(app, "Quit", [I4(0)]); } catch (Exception swallowed) { HandledErrors.Report("AotWordConverter.PasteAtCursor", swallowed); } }   // wdDoNotSaveChanges
            if (selection != 0) Release(selection);
            if (window != 0) Release(window);
            if (doc != 0) Release(doc);
            if (docs != 0) Release(docs);
            // NEVER Quit here — the user is left looking at the document. Releasing our ref is
            // enough; Word stays up because it has its own UI reference.
            if (app != 0) Release(app);
            if (coInit) CoUninitialize();
        }
    }

    /// <summary>
    /// An IDispatch for Word: the instance already running when there is one, otherwise a new one.
    /// Never returns 0 — it throws instead.
    ///
    /// The running-object table can hand back an instance that is ALREADY TEARING DOWN (Word
    /// mid-exit, or a crash-recovery cycle). Reusing that one means every later call fails with
    /// RPC_E_DISCONNECTED while a perfectly good Word sits on screen — a paste that stays broken
    /// until the user restarts Word. So the ROT instance is probed before it is trusted, and a
    /// dead one is dropped in favour of starting a fresh instance.
    ///
    /// Releases everything it takes on any failure path: a QueryInterface that fails must not
    /// leak the IUnknown GetActiveObject handed over.
    /// </summary>
    private static nint AcquireRunningOrNew(in Guid clsid, out bool startedWord)
    {
        nint app = 0;
        startedWord = false;

        if (GetActiveObject(in clsid, 0, out nint unk) >= 0 && unk != 0)
        {
            app = QueryInterface(unk, in IID_IDispatch);
            Release(unk);

            if (app != 0 && !IsAlive(app))
            {
                Release(app);
                app = 0;
            }
        }

        // None running (or the running one is dead): CoCreateInstance starts one. Whether a NEW
        // process really started is checked again by OpenOwnWordProcess before anything is ended.
        startedWord = app == 0;
        if (app == 0 && (CoCreateInstance(in clsid, 0, CLSCTX_LOCAL_SERVER, in IID_IDispatch, out app) < 0 || app == 0))
            throw new COMException("Failed to start Word (CoCreateInstance).");

        return app;
    }

    /// <summary>
    /// True when the instance still answers automation. Reads one trivial property — what matters
    /// is whether the call completes, not what it returns.
    ///
    /// A BUSY Word counts as alive: RPC_E_CALL_REJECTED means it is sitting on a dialog and will
    /// answer shortly, so dropping the reference (and starting a SECOND visible Word next to the
    /// user's own) would be exactly the wrong response. Only a severed channel is dead.
    /// </summary>
    private static bool IsAlive(nint app)
    {
        try
        {
            var r = InvokeNamed(app, "Build", DISPATCH_PROPERTYGET, []);
            ClearVariant(ref r);
            return true;
        }
        catch (COMException ex)
        {
            // ALIVE UNLESS PROVEN DEAD — the test is deliberately inverted.
            //
            // Only a severed channel means the instance is gone. Everything else (a busy Word, a
            // dispid we could not resolve, a scode wrapped in DISP_E_EXCEPTION by Invoke above)
            // is a Word that is still there and will answer shortly. Getting this backwards is
            // expensive in a way the managed leg is not: a false "dead" here makes
            // AcquireRunningOrNew start a SECOND VISIBLE Word beside the user's own, which is
            // worse than the failure it was trying to avoid. A false "alive" merely surfaces the
            // real error to the user, who can retry.
            return !IsDisconnected(ex.HResult);
        }
        catch
        {
            return false;
        }
    }

    /// <summary>True for the HRESULTs that mean the instance itself is gone, rather than busy.
    ///
    /// Only the exception's own HRESULT is examined, and that is sufficient: Invoke and GetDispId
    /// preserve the raw transport HRESULT, so a genuine disconnect arrives here intact. An error
    /// wrapped as DISP_E_EXCEPTION came from Word's APPLICATION layer — which means Word answered,
    /// so reading it as alive is correct.</summary>
    // NOTE: KitveiHakodesh.Core.Common.RunningWordFinder has the same list, and that is NOT a
    // duplicate to collapse. Core's Word files use the Office PIA and are <Compile Remove>d from
    // its net10 leg, because ILC cannot load PIA interop metadata — so this project's modern leg
    // cannot reach them even though it references Core. Keep the two in step by hand if a new
    // severed-channel HRESULT ever has to be added; 0x80010005 is a BUSY, ALIVE Word and must
    // never appear in either.

    private static bool IsDisconnected(int hr)
        // Verified against the Windows SDK winerror.h. A busy code listed here would be a false
        // "dead", which releases the user's own Word and starts a SECOND visible one beside it.
        // 0x80010005 is RPC_E_CANTCALLOUT_INEXTERNALCALL ("inside a message filter") — a BUSY,
        // alive Word — and must never appear below.
        => hr == unchecked((int)0x80010108)    // RPC_E_DISCONNECTED
        || hr == unchecked((int)0x800706BA)    // RPC_S_SERVER_UNAVAILABLE
        || hr == unchecked((int)0x800706BE)    // RPC_S_CALL_FAILED
        || hr == unchecked((int)0x80010007)    // RPC_E_SERVER_DIED
        || hr == unchecked((int)0x80010012)    // RPC_E_SERVER_DIED_DNE
        || hr == unchecked((int)0x800401FD);   // CO_E_OBJNOTCONNECTED

    /// <summary>Read an integer property (e.g. Documents.Count).</summary>
    private static int GetInt(nint disp, string name)
    {
        var r = InvokeNamed(disp, name, DISPATCH_PROPERTYGET, []);
        int value = r.vt == VT_I4 ? r.i4 : 0;
        ClearVariant(ref r); // a non-I4 answer may still own a BSTR or interface pointer
        return value;
    }

}

/// <summary>
/// Async/STA wrapper for <see cref="AotWordConverter.PasteAtCursor"/>. Separate class because
/// <c>AotWordConverter</c> is <c>unsafe</c> and C# forbids <c>await</c> in an unsafe context.
/// </summary>
public static class AotWordPaste
{
    // One paste at a time — automating Word re-entrantly is fragile.
    private static readonly SemaphoreSlim Gate = new(1, 1);

    /// <summary>Run the paste on a dedicated STA thread and return null on success, or an error
    /// message. COM automation of Word from a thread-pool (MTA) thread only works through a
    /// marshaling proxy and is flaky for UI operations, so give it a real STA thread — the same
    /// reason NativeFolderPicker does this for shell dialogs. Never throws.</summary>
    [System.Runtime.Versioning.SupportedOSPlatform("windows")]
    public static Task<string?> PasteAsync(CancellationToken cancellation = default)
        => RunOnStaAsync("khs-word-paste", () => AotWordConverter.PasteAtCursor(cancellation), cancellation,
            "פעולת הדבקה אחרת מתבצעת כעת.");

    /// <summary>Open an HTML export in Word on a dedicated STA thread. Returns null on success or
    /// an error message; never throws. See PasteAsync for why STA.</summary>
    [System.Runtime.Versioning.SupportedOSPlatform("windows")]
    public static Task<string?> ExportAsync(string html, string title, CancellationToken cancellation = default)
        => RunOnStaAsync("khs-word-export", () => AotWordConverter.ExportHtml(html, title, cancellation), cancellation,
            "פעולת ייצוא אחרת מתבצעת כעת.");

    /// <summary>What a cancelled call returns instead of an error message.</summary>
    public const string CancelledResult = "cancelled";

    /// <summary>Serializes Word automation onto one STA thread at a time. Rejects rather than
    /// queues when busy — driving Word re-entrantly is fragile, and the caller is a UI action.
    /// A cancel answers <see cref="CancelledResult"/> AT ONCE, even while the STA thread is still
    /// blocked inside Word (a Word that is not ours to end finishes its open first, then the work
    /// takes its document back); the gate stays held until that thread is really done, so the
    /// next export never drives Word re-entrantly.</summary>
    private static async Task<string?> RunOnStaAsync(string threadName, Action work, CancellationToken cancellation, string busyMessage)
    {
        if (!await Gate.WaitAsync(0)) return busyMessage;
        var completion = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var thread = new Thread(() =>
        {
            string? result = null;
            try { work(); }
            catch (OperationCanceledException) { result = CancelledResult; }
            catch (Exception ex) { result = ex.Message; }
            Gate.Release();                      // before answering: the caller's next call must find the gate free
            completion.TrySetResult(result);
        })
        { IsBackground = true, Name = threadName };
        // Start inside the try: a thread that never runs can never complete the TCS or release
        // the gate, so a throw from SetApartmentState or Start would hang the await FOREVER and
        // block every later call. Completing (and releasing) here guarantees the await returns.
        try
        {
            // Word COM is Windows-only; this library never runs anywhere else.
#pragma warning disable CA1416
            thread.SetApartmentState(ApartmentState.STA);
#pragma warning restore CA1416
            thread.Start();
        }
        catch (Exception ex)
        {
            Gate.Release();
            return ex.Message;
        }
        using (cancellation.Register(() => completion.TrySetResult(CancelledResult)))
            return await completion.Task;
    }
}
#endif
