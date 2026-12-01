"""Quick test of the Pardes distilled embedding model on a sample of seforim.db.
Prints: model manifest, throughput (extrapolated to the full DB), and top hits for sample questions."""
import json, os, re, sqlite3, sys, time, glob
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer
import zstandard

db_path, model_dir, sample_n, questions_file = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
model_dir = os.path.dirname(glob.glob(os.path.join(model_dir, "**", "model.int8.onnx"), recursive=True)[0])
manifest = json.load(open(os.path.join(model_dir, "pardes-model.json"), encoding="utf-8"))
print("MANIFEST", json.dumps(manifest, ensure_ascii=False))
q_max = int(manifest.get("queryMaxTokens", 64)); d_max = int(manifest.get("documentMaxTokens", 256))
q_prefix = manifest.get("queryPrefix", "query:")
print(f"query_max={q_max} doc_max={d_max} prefix={q_prefix!r}")

tok = Tokenizer.from_file(os.path.join(model_dir, "tokenizer.json"))
tok.no_padding()
sess = ort.InferenceSession(os.path.join(model_dir, "model.int8.onnx"), providers=["CPUExecutionProvider"])
in_names = {i.name for i in sess.get_inputs()}
print("inputs", [(i.name, i.type) for i in sess.get_inputs()], "outputs", [(o.name, o.shape) for o in sess.get_outputs()], "threads", os.cpu_count())

TAG = re.compile(r"<[^>]+>")
NIKUD = re.compile(r"[֑-ׇ]")
def clean(s):
    s = TAG.sub(" ", s); s = NIKUD.sub("", s)
    return re.sub(r"\s+", " ", s).strip()

def embed(texts, max_tokens, bs=64):
    encs = [tok.encode(t) for t in texts]
    ids_list = [e.ids[:max_tokens] for e in encs]
    order = np.argsort([len(x) for x in ids_list])
    out = None
    for s in range(0, len(order), bs):
        idx = order[s:s+bs]; L = max(len(ids_list[i]) for i in idx)
        ids = np.zeros((len(idx), L), dtype=np.int64); mask = np.zeros((len(idx), L), dtype=np.int64)
        for r, i in enumerate(idx):
            ids[r, :len(ids_list[i])] = ids_list[i]; mask[r, :len(ids_list[i])] = 1
        feed = {"input_ids": ids}
        if "token_type_ids" in in_names: feed["token_type_ids"] = np.zeros_like(ids)
        if "attention_mask" in in_names: feed["attention_mask"] = mask
        v = sess.run(None, feed)[0]
        if v.ndim == 3:
            m = mask[:, :, None].astype(np.float32); v = (v * m).sum(1) / np.maximum(m.sum(1), 1)
        if out is None: out = np.zeros((len(texts), v.shape[1]), dtype=np.float32)
        out[idx] = v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-9)
    return out

con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
tabs = [r[0] for r in con.execute("select name from sqlite_master where type='table'")]
print("tables", tabs)
line_cols = [r[1] for r in con.execute("pragma table_info(line)")]
print("line cols", line_cols)
total = con.execute("select count(*) from line").fetchone()[0]
print("TOTAL line rows", total)
if "line_content" in tabs:
    cc = [r[1] for r in con.execute("pragma table_info(line_content)")]
    print("line_content cols", cc)
    textcol = next(c for c in cc if c in ("content", "text", "html", "content_bare"))
    sql = f"select l.id, l.bookId, c.{textcol} from line l join line_content c on c.id=l.id where l.id % ? = 0"
else:
    textcol = next(c for c in line_cols if c in ("content", "text", "html"))
    sql = f"select id, bookId, {textcol} from line where id % ? = 0"
step = max(1, total // (sample_n * 2))
dicts = {}
if "zstd_dict" in tabs:
    for (d,) in con.execute("select dict from zstd_dict"):
        zd = zstandard.ZstdCompressionDict(bytes(d)); dicts[zd.dict_id()] = zstandard.ZstdDecompressor(dict_data=zd)
    print("zstd dicts", list(dicts))
def decode(v):
    if isinstance(v, (bytes, bytearray, memoryview)):
        b = bytes(v); did = zstandard.get_frame_parameters(b).dict_id
        return (dicts[did] if did in dicts else zstandard.ZstdDecompressor()).decompress(b, max_output_size=1 << 24).decode("utf-8", "replace")
    return v or ""
rows = []
for lid, bid, txt in con.execute(sql, (step,)):
    t = clean(decode(txt))
    if 40 <= len(t) <= 700: rows.append((lid, bid, t))
first = con.execute(sql, (step,)).fetchone(); print("content python type:", type(first[2]).__name__)
print("sample rows", len(rows), "avg chars", sum(len(r[2]) for r in rows)//max(1, len(rows)))
titles = dict(con.execute("select id, title from book"))

t0 = time.time(); D = embed([r[2] for r in rows], d_max); dt = time.time() - t0
rate = len(rows) / dt
print("avg tokens", sum(min(len(tok.encode(r[2]).ids), d_max) for r in rows[:500]) / min(500, len(rows)))
print(f"EMBED {len(rows)} passages in {dt:.0f}s = {rate:.0f}/s")
print(f"EXTRAPOLATED full DB ({total} rows, 1 runner, assuming sample is typical): {total/rate/3600:.1f} h; with 8 shards: {total/rate/3600/8:.1f} h")

qs = [l.strip() for l in open(questions_file, encoding="utf-8") if l.strip()]
t0 = time.time(); Q = embed([q_prefix + " " + q if q_prefix else q for q in qs], q_max); qd = time.time() - t0
print(f"QUERY embed {len(qs)} in {qd:.2f}s = {qd/len(qs)*1000:.0f} ms each (batched)")
t0 = time.time(); one = embed([q_prefix + " " + qs[0]], q_max); print(f"single query {(time.time()-t0)*1000:.0f} ms")
S = Q @ D.T
for qi, q in enumerate(qs):
    print(f"\nQ: {q}")
    for j in np.argsort(-S[qi])[:5]:
        lid, bid, t = rows[j]
        print(f"  {S[qi, j]:.3f} [{titles.get(bid, bid)}] {t[:160]}")
