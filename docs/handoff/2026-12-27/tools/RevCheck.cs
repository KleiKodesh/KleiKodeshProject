using System.Text; using System.Text.RegularExpressions; using System.Xml.Linq; using FastDocView; using FastDocView.Docx;
using DocumentFormat.OpenXml; using DocumentFormat.OpenXml.Packaging; using DocumentFormat.OpenXml.Validation;
namespace FastDocView.Tests;
internal static class RevCheck {
  const string NS="http://schemas.openxmlformats.org/wordprocessingml/2006/main", N14="http://schemas.microsoft.com/office/word/2010/wordml";
  const string Head="xmlns:w=\""+NS+"\" xmlns:w14=\""+N14+"\" xmlns:mc=\"http://schemas.openxmlformats.org/markup-compatibility/2006\" mc:Ignorable=\"w14\"";
  static readonly XNamespace w=NS, w14=N14;
  static Random r=new(1); static int id; static bool feat;
  static string A=" w:author=\"x\" w:date=\"2026-01-01T00:00:00Z\"";
  static readonly string[] Words=["ab","a","b","cd e","\u05D0\u05D1","\u05D2 \u05D3"," ","a b","x1",""];
  static List<int> notes=[], comments=[];
  static string Run_(string t,string p="",string tag="t")=>$"<w:r>{(p==""?"":$"<w:rPr>{p}</w:rPr>")}<w:{tag} xml:space=\"preserve\">{t}</w:{tag}></w:r>";
  static string Word()=>Words[r.Next(Words.Length)];
  static string Fmt(string t)=> t.Length>0&&t[0]>='\u05D0' ? "<w:rtl/>" : r.Next(4)==0?"<w:b/>":r.Next(6)==0?"<w:i/>":"";
  static string Para(bool sect=false,bool inCell=false){
    var b=new StringBuilder($"<w:p w14:paraId=\"{0x10000000+ ++id:X8}\" w14:textId=\"77777777\">");
    var p=new StringBuilder();
    int k=r.Next(6);
    if(k==0)p.Append("<w:pStyle w:val=\"H\"/>");
    if(k==1||r.Next(8)==0)p.Append("<w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr>");
    if(k==2)p.Append("<w:bidi/>");
    if(k==3)p.Append($"<w:ind w:left=\"{r.Next(9)*100}\"/>");
    if(feat&&r.Next(8)==0)p.Append($"<w:rPr><w:{(r.Next(2)==0?"ins":"del")} w:id=\"{++id}\"{A}/></w:rPr>");
    if(sect)p.Append("<w:sectPr><w:pgSz w:w=\"8000\" w:h=\"12000\"/></w:sectPr>");
    if(feat&&r.Next(12)==0)p.Append($"<w:pPrChange w:id=\"{++id}\"{A}><w:pPr/></w:pPrChange>");
    if(p.Length>0)b.Append($"<w:pPr>{p}</w:pPr>");
    int n=r.Next(3)==0?0:1+r.Next(4);
    for(int i=0;i<n;i++){ string t=Word(); int f=feat?r.Next(14):99;
      switch(f){
        case 0: case 1: OpenB(b); b.Append(Run_(t,Fmt(t))); break;
        case 2: b.Append(Run_(t,Fmt(t))); CloseB(b); break;
        case 3: b.Append($"<w:ins w:id=\"{++id}\"{A}>{Run_(t,Fmt(t))}</w:ins>"); break;
        case 4: b.Append($"<w:del w:id=\"{++id}\"{A}>{Run_(t,Fmt(t),"delText")}</w:del>"); break;
        case 5: if(inCell&&false)break; int fn=1+notes.Count; notes.Add(fn); b.Append(Run_(t)+$"<w:r><w:footnoteReference w:id=\"{fn}\"/></w:r>"); break;
        case 6: int c=comments.Count; comments.Add(c); b.Append($"<w:commentRangeStart w:id=\"{c}\"/>"+Run_(t)); open.Add(c); break;
        case 7: CloseC(b); b.Append(Run_(t)); break;
        case 8: b.Append($"<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>{Run_("7")}<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>"); break;
        case 9: b.Append(Run_(t)+"<w:r><w:br/></w:r>"); break;
        case 10: b.Append($"<w:hyperlink w:anchor=\"q\">{Run_(t==""?"k":t)}</w:hyperlink>"); break;
        case 11: b.Append(Run_(t)+"<w:proofErr w:type=\"spellStart\"/>"); break;
        default: b.Append(Run_(t,Fmt(t))); break; } }
    if(feat&&r.Next(3)==0) CloseB(b); if(feat&&r.Next(3)==0) CloseC(b);
    return b.Append("</w:p>").ToString(); }
  static List<int> open=[], bms=[];
  static void OpenB(StringBuilder b){ int i=++id; bms.Add(i); b.Append($"<w:bookmarkStart w:id=\"{i}\" w:name=\"m{i}\"/>"); }
  static void CloseB(StringBuilder b){ foreach(int i in bms) b.Append($"<w:bookmarkEnd w:id=\"{i}\"/>"); bms.Clear(); }
  static void CloseC(StringBuilder b){ foreach(int i in open) b.Append($"<w:commentRangeEnd w:id=\"{i}\"/><w:r><w:commentReference w:id=\"{i}\"/></w:r>"); open.Clear(); }
  static string Table(int depth){ var b=new StringBuilder("<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/></w:tblPr><w:tblGrid><w:gridCol w:w=\"2000\"/><w:gridCol w:w=\"2000\"/></w:tblGrid>");
    int rows=1+r.Next(3); for(int y=0;y<rows;y++){ b.Append("<w:tr>"); bool span=r.Next(4)==0; for(int x=0;x<(span?1:2);x++){ b.Append("<w:tc><w:tcPr><w:tcW w:w=\"2000\" w:type=\"dxa\"/>"+(span?"<w:gridSpan w:val=\"2\"/>":y>0&&r.Next(4)==0?"<w:vMerge/>":"")+"</w:tcPr>"); int n=1+r.Next(3); for(int i=0;i<n;i++){ if(depth<2&&r.Next(8)==0) b.Append(Table(depth+1)); b.Append(Para(inCell:true)); } b.Append("</w:tc>"); } b.Append("</w:tr>"); }
    return b.Append("</w:tbl>").ToString(); }
  static string Entry(string path,string name){ using var z=System.IO.Compression.ZipFile.OpenRead(path); using var s=new StreamReader(z.GetEntry(name)!.Open()); return s.ReadToEnd(); }
  static void Write(string path,string body){ File.Delete(path); using var z=System.IO.Compression.ZipFile.Open(path,System.IO.Compression.ZipArchiveMode.Create);
    void E(string n,string t){ using var s=new StreamWriter(z.CreateEntry(n).Open(),new UTF8Encoding(false)); s.Write("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"+t);}
    string ct="application/vnd.openxmlformats-officedocument.wordprocessingml.", rt="http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
    string[] parts=["document","styles","numbering","footnotes","comments"];
    E("[Content_Types].xml","<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>"+string.Concat(parts.Select(p=>$"<Override PartName=\"/word/{p}.xml\" ContentType=\"{ct}{(p=="document"?"document.main":p)}+xml\"/>"))+"</Types>");
    E("_rels/.rels",$"<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"{rt}officeDocument\" Target=\"word/document.xml\"/></Relationships>");
    E("word/_rels/document.xml.rels","<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"+string.Concat(parts.Skip(1).Select((p,i)=>$"<Relationship Id=\"rId{i+1}\" Type=\"{rt}{p}\" Target=\"{p}.xml\"/>"))+"</Relationships>");
    E("word/document.xml",$"<w:document {Head}><w:body>{body}<w:sectPr/></w:body></w:document>");
    E("word/styles.xml",$"<w:styles {Head}><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"N\"><w:name w:val=\"Normal\"/></w:style><w:style w:type=\"paragraph\" w:styleId=\"H\"><w:name w:val=\"heading 1\"/><w:pPr><w:outlineLvl w:val=\"0\"/></w:pPr></w:style></w:styles>");
    E("word/numbering.xml",$"<w:numbering {Head}><w:abstractNum w:abstractNumId=\"0\"><w:lvl w:ilvl=\"0\"><w:start w:val=\"1\"/><w:numFmt w:val=\"decimal\"/><w:lvlText w:val=\"%1.\"/></w:lvl></w:abstractNum><w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num></w:numbering>");
    E("word/footnotes.xml",$"<w:footnotes {Head}>"+"<w:footnote w:type=\"separator\" w:id=\"-1\"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>"+string.Concat(notes.Select(n=>$"<w:footnote w:id=\"{n}\"><w:p><w:r><w:t>n</w:t></w:r></w:p></w:footnote>"))+"</w:footnotes>");
    E("word/comments.xml",$"<w:comments {Head}>"+string.Concat(comments.Select(n=>$"<w:comment w:id=\"{n}\"{A}><w:p><w:r><w:t>n</w:t></w:r></w:p></w:comment>"))+"</w:comments>"); }
  static HashSet<string> Valid(string path){ using var d=WordprocessingDocument.Open(path,false); return new OpenXmlValidator(FileFormatVersions.Microsoft365).Validate(d).Select(e=>$"{e.Description} [{e.Node?.LocalName}]").ToHashSet(); }
  static List<string> Faults(XDocument x){ var f=new List<string>(); var all=x.Descendants().ToList();
    string I(XElement e)=>(string?)e.Attribute(w+"id")??"";
    foreach(var (s,e) in new[]{("bookmarkStart","bookmarkEnd"),("commentRangeStart","commentRangeEnd")}){ var ss=all.Where(a=>a.Name==w+s).Select(I).ToList(); var es=all.Where(a=>a.Name==w+e).Select(I).ToList();
      if(ss.Distinct().Count()!=ss.Count||es.Distinct().Count()!=es.Count) f.Add($"{s} doubled"); foreach(var o in ss.Except(es).Concat(es.Except(ss))) f.Add($"{s} {o} unbalanced");
      foreach(var o in ss.Intersect(es)) if(all.FindIndex(a=>a.Name==w+s&&I(a)==o)>all.FindIndex(a=>a.Name==w+e&&I(a)==o)) f.Add($"{s} {o} order"); }
    foreach(var g in all.Select(a=>(string?)a.Attribute(w14+"paraId")).Where(a=>a!=null).GroupBy(a=>a).Where(g=>g.Count()>1)) f.Add("paraId doubled");
    var tr=all.Where(a=>a.Name==w+"ins"||a.Name==w+"del"||a.Name==w+"pPrChange").Select(I).ToList(); if(tr.Distinct().Count()!=tr.Count) f.Add("revision id doubled");
    foreach(var tc in all.Where(a=>a.Name==w+"tc")) if(tc.Elements().LastOrDefault()?.Name!=w+"p") f.Add("cell without last p");
    int d=0; foreach(var c in all.Where(a=>a.Name==w+"fldChar")){ var t=(string)c.Attribute(w+"fldCharType")!; d+=t=="begin"?1:t=="end"?-1:0; if(d<0)f.Add("field"); } if(d!=0)f.Add("field open"); return f; }
  static Dictionary<string,int> Count(XDocument x)=>new[]{"sectPr","footnoteReference","commentReference","bookmarkStart","tbl","tr","tc","fldChar","ins","del","pPrChange","hyperlink"}.ToDictionary(n=>n,n=>x.Descendants(w+n).Count());
  static string Block(DocxWindowedDocument d)=>string.Join("|",Enumerable.Range(0,d.BlockCount).Select(d.BlockXml));
  // model
  static string Model(string?[] blocks,bool[] isT,bool[] sect,Regex re,string with,out int left){
    var t=new StringBuilder(); var kind=new List<char>(); var blk=new List<int>();
    for(int i=0;i<blocks.Length;i++){ if(i>0){t.Append('\n');kind.Add('B');blk.Add(i-1);} foreach(char c in blocks[i]??""){ t.Append(c is '\r' or '\x07'?'\n':c); kind.Add(c); blk.Add(i);} }
    blk.Add(blocks.Length-1); string s=t.ToString(); var o=new StringBuilder(); int at=0; left=0;
    void Copy(int a,int b){ for(;a<b;a++) o.Append(kind[a]=='B'?'\u2029':kind[a]=='\n'?'\v':kind[a]); }
    foreach(Match m in re.Matches(s)){ int a=m.Index,b=a+m.Length; int fb=blk[a], lb=blk[b]; if(b>a&&kind.Count>b&&false){} // block of end position
      bool cross=Enumerable.Range(a,b-a).Any(i=>kind[i]=='B'); 
      if(cross&&(Enumerable.Range(fb,lb-fb+1).Any(i=>isT[i]||blocks[i] is null))) continue;
      if(cross&&Enumerable.Range(fb,lb-fb).Any(i=>sect[i])){ left++; continue; }
      Copy(at,a); string res=Regex.Replace(with,@"\$(\d)",g=>{ var gr=m.Groups[int.Parse(g.Groups[1].Value)]; var q=new StringBuilder(); for(int i=gr.Index;i<gr.Index+gr.Length;i++) q.Append(kind[i]=='\n'?'\v':kind[i] is 'B' or '\r' or '\x07'?'\n':kind[i]); return q.ToString(); });
      o.Append(res.Replace('\n',isT[fb]?'\r':'\u2029')); for(int i=a;i<b;i++) if(kind[i]=='\x07') o.Append('\x07'); at=b; }
    Copy(at,s.Length); return o.ToString(); }
  public static void Go(int count,int seed){ string dir=Path.Combine(TestReport.OutputDirectory,"rev"); Directory.CreateDirectory(dir); string path=Path.Combine(dir,"d.docx"),copy=Path.Combine(dir,"c.docx");
    string[] src=[@"\n",@"\n",@"\n+",@"\n\n",@"\s*\n",@"(\w*)\n(\w*)",@"b\n",@"\na",@"(?<=a)\n",@"(?<=\n)a",@"a$\n^",@"\n\b",@"\b\n",@"(.*)\n",@"[ \n]+",@"\n$",@"^\n",@"(a|b)\n+(a|b)",@"a\n?",@"(?<=\n\s*)b",@"\n(?=\W*a)",@"\n*b",@"a\n{0,2}"]; string[] withs=["",""," ","\n","x","x\n","\nx","\n\n","$1","$0\n","y\nz"];
    var tally=new SortedDictionary<string,(int n,string ex)>(); void T(string k,string ex){ tally[k]=tally.TryGetValue(k,out var v)?(v.n+1,v.ex.Length<=ex.Length?v.ex:ex):(1,ex); }
    int done=0,refused=0,matches=0; double saved=0;
    for(int n=0;n<count;n++){ r=new Random(seed+n); id=0; notes=[];comments=[];open=[];bms=[]; feat=n%3!=0; int blocks=2+r.Next(9); var b=new StringBuilder();
      for(int i=0;i<blocks;i++){ if(n%4>1&&r.Next(4)==0) b.Append(Table(0)); else b.Append(Para(sect:n%5==0&&r.Next(5)==0)); if(feat&&r.Next(12)==0) CloseB(b); }
      var e=new StringBuilder(); OpenB(e); CloseB(e); CloseC(e); b.Append($"<w:p>{e}</w:p>"); string body=b.ToString(); Write(path,body);
      string s=src[r.Next(src.Length)],wi=withs[r.Next(withs.Length)]; if(wi=="$1"&&!s.Contains("(.*")&&!s.Contains("(\\w")&&!s.Contains("(a|b")) wi="Q"; if(wi=="$0\n")wi="$&\n"; string mw=wi.Replace("$&","$0");
      string ex=$"seed {seed+n} /{s}/->{wi.Replace("\n","\\n")}"; 
      try{ var before=Valid(path); var x0=XDocument.Parse(Entry(path,"word/document.xml")); if(Faults(x0) is {Count:>0} pre){ T("GEN "+pre[0],ex); continue; }
        DocxWindowedDocument.SearchPieceBlocksForTest=n%2==0?1+r.Next(4):null; DocxWindowedDocument.ParagraphsOfOneThreadForTest=n%3==1?1+r.Next(3):null;
        using var d=DocxWindowedDocument.Open(path,new WordIndexPolicy{ForcedMode=WordIndexMode.InMemory}); d.ScanAhead(int.MaxValue);
        string was=Block(d); int bc=d.BlockCount; var texts=d.FindTexts(0,int.MaxValue).Texts.Take(bc).ToArray(); var xm=Enumerable.Range(0,bc).Select(d.BlockXml).ToArray();
        string want=Model(texts,xm.Select(q=>q.StartsWith("<w:tbl")).ToArray(),xm.Select(q=>q.StartsWith("<w:p")&&q.Contains("<w:sectPr")).ToArray(),new Regex(s,RegexOptions.Multiline),mw,out int left);
        DocxEditOutcome o; try{ o=d.ApplyParagraphEdit(0,new DocxParagraphReplacePlain(0,bc-1,int.MaxValue,new DocxExpressionFind(s,true,false),new DocxReplaceText(wi.Replace("\n","\\n"),true,false))); } catch(DocxEditRefusedException q){ refused++; T("refused "+q.Reason+" "+q.Message,ex); if(Block(d)!=was)T("refused but changed",ex); continue; }
        done++; matches+=o.Replaced; string got=string.Join('\u2029',d.FindTexts(0,int.MaxValue).Texts.Take(d.BlockCount).Select(q=>q?.Replace('\n','\v')));
        if(got!=want) T(feat?"TEXT(feat)":"TEXT",ex+"\n   was  "+string.Join('¶',texts).Replace('\r','/').Replace('\x07','#')+"\n   got  "+got.Replace('\u2029','¶').Replace('\r','/').Replace('\x07','#')+"\n   want "+want.Replace('\u2029','¶').Replace('\r','/').Replace('\x07','#'));
        if(o.LeftOutMatches!=left) T("leftout",ex+$" {o.LeftOutMatches}/{left}");
        string now=Block(d); if(!d.LiveIndexMatchesFreshScan(out string pr)) T("index",ex+pr);
        if(now!=was){ File.Delete(copy); d.SaveEditsAsCopy(copy); XDocument x1; try{x1=XDocument.Parse(Entry(copy,"word/document.xml"));}catch(Exception q){T("XML",ex+q.Message);continue;}
          foreach(var v in Valid(copy).Except(before)) T("schema "+v,ex); foreach(var v in Faults(x1)) T("fault "+Regex.Replace(v,@"\d+","N"),ex);
          var c0=Count(x0); foreach(var kv in Count(x1)) if(kv.Value!=c0[kv.Key]) T($"count {kv.Key} {(kv.Value>c0[kv.Key]?"more":"fewer")}{(Regex.IsMatch(s,@"^(\\n[+]?|\\n\\n)$")?" (line ends only)":"")}",ex+$" {c0[kv.Key]}->{kv.Value}");
          d.Undo(); if(Block(d)!=was)T("UNDO",ex); File.Delete(copy); d.SaveEditsAsCopy(copy); if(File.Exists(copy)&&Entry(copy,"word/document.xml")!=Entry(path,"word/document.xml"))T("UNDO saved bytes",ex);
          d.Redo(); if(Block(d)!=now)T("REDO",ex); saved++; }
      }catch(Exception q){ T("EXC "+q.GetType().Name+" "+q.Message.Split('\n')[0]+" "+q.StackTrace?.Split('\n').FirstOrDefault(l=>l.Contains("Docx"))?.Trim(),ex); } }
    Console.WriteLine($"{count} docs, {done} done, {refused} refused, {matches} replaced, {saved} saved"); foreach(var kv in tally) Console.WriteLine($"{kv.Value.n,5} {kv.Key}\n      {kv.Value.ex}"); }
  public static void Show(int seed){ } 
}
