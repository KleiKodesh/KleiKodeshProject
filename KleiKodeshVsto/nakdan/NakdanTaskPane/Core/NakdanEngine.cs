using NakdanTaskPane.WdStyles;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Xml.Linq;

namespace NakdanTaskPane.Core
{
    public class NakdanEngine
    {
        /// <summary>True when the last run asked for online nikud but had to finish offline.</summary>
        public bool UsedOfflineFallback { get; private set; }

        /// <summary>
        /// Callback for progress updates during vowelization.
        /// Called with stage name and optional details.
        /// </summary>
        public Action<string> OnProgress { get; set; }

        public async Task<string> VowelizeOoxmlAsync(
            string ooxml,
            NakdanOptions opts,
            CancellationToken cancellationToken = default)
        {
            if (opts == null)
                opts = new NakdanOptions();

            OnProgress?.Invoke("📄 " + NakdanTaskPane.Properties.Strings.Prog_Analyze);
            XDocument doc = XDocument.Parse(ooxml);

            OnProgress?.Invoke("🏷️ " + NakdanTaskPane.Properties.Strings.Prog_Styles);
            var styleIdToName = StyleExtractor.ExtractStylesFromOoxml(doc);

            var ignored = new HashSet<string>(
                (opts.IgnoredStyles ?? Enumerable.Empty<string>())
                .Select(s => s.ToLowerInvariant()));

            OnProgress?.Invoke("📝 " + NakdanTaskPane.Properties.Strings.Prog_Runs);
            List<RunInfo> runs =
                CollectRuns(doc, ignored, styleIdToName);

            if (runs.Count == 0)
                return ooxml;

            OnProgress?.Invoke("🔤 " + string.Format(NakdanTaskPane.Properties.Strings.Prog_Tokens, runs.Count));
            List<Token> tokens =
                BuildTokenStream(runs);

            OnProgress?.Invoke("✂️ " + string.Format(NakdanTaskPane.Properties.Strings.Prog_Chunks, tokens.Count));
            List<List<Token>> chunks =
                TokenChunker.Chunk(
                    tokens,
                    DictaProClient.MaxChars);

            var vowelizedChunks = new string[chunks.Count];
            bool online = opts.Mode == NakdanMode.Online && DictaProClient.IsAvailable;
            UsedOfflineFallback = false;
            for (int i = 0; i < chunks.Count; i++)
            {
                string plain = TokenTextConverter.ToPlainText(chunks[i]);
                if (online)
                {
                    try
                    {
                        // One request at a time, spaced as Dicta asks (DictaProClient waits as needed).
                        OnProgress?.Invoke("🌐 " + string.Format(NakdanTaskPane.Properties.Strings.Prog_Send, i + 1, chunks.Count));
                        vowelizedChunks[i] = await DictaProClient.VowelizeAsync(plain, opts.Genre, cancellationToken);
                        continue;
                    }
                    catch (OnlineUnreachableException) when (Offline.NakdimonModel.IsInstalled)
                    {
                        // No internet or Dicta is down: the rest is done offline, and the pane says so.
                        online = false;
                        UsedOfflineFallback = true;
                    }
                }
                if (!Offline.NakdimonModel.IsInstalled)
                    throw new InvalidOperationException(NakdanTaskPane.Properties.Strings.Err_OfflineUnavailable);
                OnProgress?.Invoke("💻 " + string.Format(NakdanTaskPane.Properties.Strings.Prog_Offline, i + 1, chunks.Count));
                vowelizedChunks[i] = await Task.Run(() => Offline.NakdimonNakdan.Vowelize(plain, cancellationToken), cancellationToken);
            }

            OnProgress?.Invoke("🎯 " + NakdanTaskPane.Properties.Strings.Prog_Apply);
            for (int i = 0; i < chunks.Count; i++)
            {
                TokenTextConverter.FillVowels(
                    chunks[i],
                    vowelizedChunks[i]);
            }

            OnProgress?.Invoke("💾 " + NakdanTaskPane.Properties.Strings.Prog_Write);
            RunWriter.WriteTokensToRuns(tokens, runs);

            OnProgress?.Invoke("✅ " + NakdanTaskPane.Properties.Strings.Prog_Done);
            return doc.ToString(
                SaveOptions.DisableFormatting);
        }

        private List<RunInfo> CollectRuns(
            XDocument doc,
            HashSet<string> ignored,
            Dictionary<string, string> styleIdToName)
        {
            var runs = new List<RunInfo>();

            int idx = 0;

            foreach (XElement para in OoxmlHelper.GetParagraphs(doc))
            {
                string styleId = OoxmlHelper.GetParagraphStyleId(para);

                // If no explicit style, use the default style "a"
                if (string.IsNullOrWhiteSpace(styleId))
                    styleId = "a";

                // Check if this style ID should be ignored
                if (ignored.Contains(styleId))
                    continue;

                foreach (XElement run in OoxmlHelper.GetRuns(para))
                {
                    XElement textEl = OoxmlHelper.GetTextElement(run);

                    if (textEl == null)
                        continue;

                    // Get display name for the run info
                    string styleName = styleId;
                    if (styleIdToName.TryGetValue(styleId, out var name))
                        styleName = name;

                    runs.Add(new RunInfo
                    {
                        Index = idx++,
                        Element = run,
                        TextEl = textEl,
                        OrigText = textEl.Value,
                        StyleName = styleName
                    });
                }
            }

            return runs;
        }

        private List<Token> BuildTokenStream(
            List<RunInfo> runs)
        {
            var tokens = new List<Token>();

            foreach (RunInfo run in runs)
            {
                string stripped = run.OrigText.StripNikkud();

                int pos = 0;

                foreach (char c in stripped)
                {
                    tokens.Add(new Token
                    {
                        Base = c,
                        VowelsAfter = string.Empty,
                        RunIndex = run.Index,
                        PosInRun = pos++
                    });
                }
            }

            return tokens;
        }
    }
}
