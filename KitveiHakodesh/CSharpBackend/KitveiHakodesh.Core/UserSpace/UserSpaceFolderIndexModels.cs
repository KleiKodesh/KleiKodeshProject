using MessagePack;

namespace KitveiHakodesh.Core.UserSpace;

/// <summary>Where one folder index stands. Wire type (the property names are payload keys).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexState
{
    /// <summary>The indexed folder (real casing).</summary>
    public string Folder { get; set; } = "";
    /// <summary>"opening", "queued", "building" (a pass over the folder runs), "ready" or "failed" (<see cref="Error"/> says why).</summary>
    public string Phase { get; set; } = "opening";
    /// <summary>Files of the running pass checked so far.</summary>
    public int FilesChecked { get; set; }
    /// <summary>Files the running pass checks; -1 while the folder is still being listed.</summary>
    public int FilesToCheck { get; set; } = -1;
    /// <summary>Files the running pass (re)indexed or removed: the ones that were new or changed.</summary>
    public int FilesIndexed { get; set; }
    /// <summary>Files the running pass could not read (each is reported to the page console in full).</summary>
    public int FilesFailed { get; set; }
    /// <summary>Documents in the index (as of the last commit).</summary>
    public int Documents { get; set; }
    /// <summary>PDFs found new or changed whose page texts are not in the index yet (extracted in the background,
    /// <see cref="UserSpaceFolderIndexPdfText"/>).</summary>
    public int PdfsWaitingForText { get; set; }
    /// <summary>PDFs pdf.js could not read since the service started (corrupt, encrypted; each reported to the page console in
    /// full); indexed without text until the file changes.</summary>
    public int PdfsFailed { get; set; }
    /// <summary>The latest of those failures in full (path, then the error), newest first, capped; "" when none.</summary>
    public string PdfFailures { get; set; } = "";
    /// <summary>Unix milliseconds of the last complete pass; 0 = the first build has not finished.</summary>
    public long LastPassUtcMs { get; set; }
    /// <summary>False while the folder's drive (kept by identity) is not connected: its files are hidden, not deleted.</summary>
    public bool Connected { get; set; } = true;
    /// <summary>The HebrewBooks folder's own index (<see cref="UserSpaceFolderIndexLocations.HebrewBooks"/>): the user space leaves it out.</summary>
    public bool IsHebrewBooks { get; set; }
    /// <summary>The user paused this index (see <see cref="UserSpaceFolderIndexMeta.Paused"/>).</summary>
    public bool Paused { get; set; }
    /// <summary>The drive's label, for a folder kept by drive identity ("" otherwise).</summary>
    public string VolumeLabel { get; set; } = "";
    /// <summary>Full error text of the last failure (open, pass); "" when none.</summary>
    public string Error { get; set; } = "";
    /// <summary>Why leading-* / fuzzy words walk the dictionary instead of the FM sidecar (slower, same hits); "" when it is fine.</summary>
    public string FmSidecarProblem { get; set; } = "";
}

/// <summary>Every folder index, one snapshot (the status stream sends one per change).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexStatus
{
    public List<UserSpaceFolderIndexState> Indexes { get; set; } = new();
}

/// <summary>The files of an indexed folder a search does not find (Windows form paths): the page marks them.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexUnsearchableFiles
{
    /// <summary>Indexed with no text: a scan with no text layer, or a PDF pdf.js could not read.</summary>
    public List<string> NoText { get; set; } = new();
    /// <summary>PDFs whose text is not read yet (found when it is).</summary>
    public List<string> TextPending { get; set; } = new();
}

/// <summary>What adding a folder did.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexAddResult
{
    /// <summary>The folder as the indexes spell it (real casing).</summary>
    public string Folder { get; set; } = "";
    /// <summary>The indexed folder whose index holds it: the folder itself, or the indexed folder it is inside (no second index).</summary>
    public string IndexFolder { get; set; } = "";
    /// <summary>True when a new index was created (its build is queued).</summary>
    public bool Created { get; set; }
}

/// <summary>Where one place's folder indexes are kept (<see cref="UserSpaceFolderIndexLocations"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexLocationResult
{
    public string Location { get; set; } = "";
    /// <summary>The folder the user chose; "" = beside the app.</summary>
    public string Folder { get; set; } = "";
    /// <summary>The directory the indexes are in now.</summary>
    public string Directory { get; set; } = "";
    /// <summary>Beside the app.</summary>
    public string DefaultDirectory { get; set; } = "";
    /// <summary>After a move: the indexes that could not be moved (they stay where they were), one per line; "" = all moved.</summary>
    public string MoveError { get; set; } = "";
}

/// <summary>An index of another installation or computer that can be copied here (<see cref="UserSpaceFolderIndexImport.Find"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexFound
{
    /// <summary>The index's own directory: what an import is told.</summary>
    public string Directory { get; set; } = "";
    /// <summary>The folder it indexes, as it was called there.</summary>
    public string Folder { get; set; } = "";
    public bool IsHebrewBooks { get; set; }
    public long SizeBytes { get; set; }
    /// <summary>That folder on this computer; "" when there is none by that path (the user says where it is).</summary>
    public string TargetFolder { get; set; } = "";
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexFoundList
{
    public List<UserSpaceFolderIndexFound> Indexes { get; set; } = new();
}

/// <summary>What importing an index did.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexImportResult
{
    public const string Imported = "imported", Exists = "exists", Inside = "inside", OlderLayout = "olderLayout";
    /// <summary><see cref="Imported"/>; <see cref="Exists"/>: the folder has an index and replacing it was not asked for;
    /// <see cref="Inside"/>: <see cref="Folder"/>, around it, is indexed; <see cref="OlderLayout"/>: written by a version this one cannot read.</summary>
    public string Outcome { get; set; } = "";
    public string Folder { get; set; } = "";
}

/// <summary>What removing a folder's index did.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexRemoveResult
{
    /// <summary>False when the folder had no index of its own.</summary>
    public bool Removed { get; set; }
    /// <summary>Full error text when the index directory could not be deleted completely (files left behind); "" when it was.</summary>
    public string DeleteError { get; set; } = "";
    /// <summary>The index directory (to name it when <see cref="DeleteError"/> is set).</summary>
    public string Directory { get; set; } = "";
}

/// <summary>The search options of the indexed folder search: the library full-text search's own (query language included).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexSearchOptions
{
    /// <summary>FtsLib's query language (words AND-ed, a | b, wildcards, word~N fuzzy, %word grammar...).</summary>
    public string Query { get; set; } = "";
    public int? MaxWordDistance { get; set; }
    public bool RequireOrdered { get; set; }
    /// <summary>Words of context per side in a snippet (null = 8).</summary>
    public int? ContextWords { get; set; }
    /// <summary>Also match common Hebrew OCR misreadings of each word (look-alike letters swapped): for scanned PDFs.</summary>
    public bool OcrVariants { get; set; }
}

/// <summary>One frame of the indexed folder search stream: the hits located since the last frame, packed as the no-index folder
/// search packs them (<see cref="UserSpaceFolderTextSearchChunk"/>, with its index columns filled), in arrival order.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexSearchFrame
{
    public List<UserSpaceFolderTextSearchChunk> Chunks { get; set; } = new();
    /// <summary>Hits delivered so far, this frame's included.</summary>
    public long HitsDelivered { get; set; }
    /// <summary>Hits the engine has decided so far (final once <see cref="Done"/>).</summary>
    public long HitCount { get; set; }
    public bool Done { get; set; }
    /// <summary>Requested folders that no index covers (first frame only): add them to index them.</summary>
    public List<string> NotIndexedFolders { get; set; } = new();
    /// <summary>The engine's notices about the search (first frame only), e.g. a capped expansion.</summary>
    public List<string> Notices { get; set; } = new();
    /// <summary>Hits dropped because their file could not be read for the snippet (each reported to the console in full).</summary>
    public int UnreadableHits { get; set; }
    /// <summary>The search's id (first frame): the snippets of its other hits are asked for with it (<see cref="UserSpaceFolderIndexSnippetsRequest"/>).</summary>
    public long SearchId { get; set; }
    /// <summary>First frame: what the searched folders' indexes held (<see cref="UserSpaceFolderIndexes.StampAsync"/> gives the same text
    /// while nothing in them changed): kept with the results, so they are searched again only once it differs.</summary>
    public string IndexStamp { get; set; } = "";
}

/// <summary>What the indexes hold under a search's folders (<see cref="UserSpaceFolderIndexes.StampAsync"/>).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexStampResult
{
    public string Stamp { get; set; } = "";
}

/// <summary>The places of an indexed search's PDF hits the page shows as page strips: page and matched word positions (no text read:
/// the strip needs only these).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexHitPlacesRequest
{
    /// <summary>The live search the hits are from (its matched words give the positions); 0 or gone = pages only.</summary>
    public long SearchId { get; set; }
    /// <summary>Per hit: its engine line id, as the chunk's two halves (<see cref="UserSpaceFolderTextSearchChunk.LineIdHighs"/>).</summary>
    public int[] LineIdHighs { get; set; } = [];
    public int[] LineIdLows { get; set; } = [];
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexHitPlacesResult
{
    /// <summary>Per hit, in order: its PDF page (1-based); -1 for a hit that is not a PDF page, whose line is gone or whose file changed
    /// since it was indexed (its snippet then says so).</summary>
    public int[] Pages { get; set; } = [];
    /// <summary>Per hit, in order: where its word positions end in <see cref="Positions"/>.</summary>
    public int[] PositionEnds { get; set; } = [];
    /// <summary>The hits' matched word positions (0-based, the index's word numbering of the page's text), one run per hit; a hit
    /// without any (search gone, a match across pages) has an empty run and its strip finds the query's words instead.</summary>
    public int[] Positions { get; set; } = [];
}

/// <summary>The TOC paths of indexed files' hits (FastDocView formats) the page shows: per hit its file and block.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexTocPathsRequest
{
    public string[] Paths { get; set; } = [];
    public int[] Blocks { get; set; } = [];
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexTocPathsResult
{
    /// <summary>Per hit, in order: the headings over its block, top level first; empty = none; null = the file cannot be read now
    /// (the page asks again later).</summary>
    public string[]?[] Paths { get; set; } = [];
}

/// <summary>A range of a result file's blocks (a result row's preview).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexBlocksRequest
{
    public string Path { get; set; } = "";
    public int From { get; set; }
    public int Count { get; set; }
    /// <summary>False: a hit of the search without an index; its file is opened directly, not through a folder index.</summary>
    public bool Indexed { get; set; } = true;
}

[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexBlocksResult
{
    /// <summary>The blocks' texts from <see cref="UserSpaceFolderIndexBlocksRequest.From"/>, as indexed ("" = a block without text).</summary>
    public string[] Texts { get; set; } = [];
    /// <summary>The file's block count; -1 when it cannot be read now.</summary>
    public int BlockCount { get; set; }
}

/// <summary>Snippets for hits of an indexed folder search the page shows (its rows on screen): by the search's id while it is the
/// live one, else (a restored tab) the same options and folders searched again for the snippets only.</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexSnippetsRequest
{
    public long SearchId { get; set; }
    public UserSpaceFolderIndexSearchOptions Options { get; set; } = new();
    public List<string> Folders { get; set; } = new();
    /// <summary>Per hit: its place in the search's hit order (the frames' order).</summary>
    public long[] HitIndexes { get; set; } = [];
    /// <summary>Per hit: its engine line id, as the chunk's two halves (<see cref="UserSpaceFolderTextSearchChunk.LineIdHighs"/>).</summary>
    public int[] LineIdHighs { get; set; } = [];
    public int[] LineIdLows { get; set; } = [];
    public long LineId(int i) => ((long)LineIdHighs[i] << 32) | (uint)LineIdLows[i];
}

/// <summary>The snippets asked for, packed as a search frame packs its hits (same order as asked; a hit whose text cannot be read now
/// keeps <see cref="UserSpaceFolderTextSearchChunk.FlagPending"/> off and an empty text, with
/// <see cref="UserSpaceFolderTextSearchChunk.FlagFileChanged"/> when its file changed since the search).</summary>
[MessagePackObject(keyAsPropertyName: true)]
public sealed class UserSpaceFolderIndexSnippetsResult
{
    /// <summary>The live search the snippets came from (a new one when the asked id was gone): ask with it next time.</summary>
    public long SearchId { get; set; }
    public UserSpaceFolderTextSearchChunk Chunk { get; set; } = new();
}
