"""A tiny Pardes semantic pack for --semantic-pack-selftest (SemanticPackLifecycleCheck.cs): the model folder and the vectors
MakeIndex.java writes into the index. The committed files were made by:
  python make_model.py . && javac -cp lucene-core-10.5.2.jar MakeIndex.java && java -cp lucene-core-10.5.2.jar:. MakeIndex .
(onnx 1.24, numpy). Each word of lines.tsv has its own direction, so a line's own text finds that line first.

otzaria-old-set holds two vector sets of Otzaria's earlier format (OXV), one of its Meivin model and one of its Daas, as
Otzaria installs them, with the library they are of (the same lines, all in the library's own books, version 12) and one
small model standing in for both. The sets were written by this app's own port of Otzaria's installer
(KitveiHakodesh.Semantic/Otzaria Writer.cs and Install.cs, last in the app at commit c96f6be9), which is gone; they are kept
as they are, and only read.
"""
import hashlib, json, sys
import numpy as np, onnx
from onnx import TensorProto as T, helper as h

out = sys.argv[1]
rows = [l.rstrip("\n").split("\t") for l in open(f"{out}/lines.tsv", encoding="utf-8")]
words = sorted({w for r in rows for w in r[3].split()})
vocab = {w: i for i, w in enumerate(["[UNK]", "[CLS]", "[SEP]", *words])}
dim = 16
table = np.random.default_rng(1).normal(size=(len(vocab), dim)).astype(np.float32)
table[:3] = 0  # no direction for the marks
table[0, 0] = 1e-3
import os
os.makedirs(f"{out}/pardes-model", exist_ok=True)
graph = h.make_graph(
    [h.make_node("Gather", ["table", "input_ids"], ["tokens"]),
     h.make_node("Constant", [], ["one"], value=h.make_tensor("one", T.INT64, [1], [1])),
     h.make_node("ReduceSum", ["tokens", "one"], ["sentence_embedding"], keepdims=0)],
    "tiny", [h.make_tensor_value_info("input_ids", T.INT64, ["b", "n"])],
    [h.make_tensor_value_info("sentence_embedding", T.FLOAT, ["b", dim])],
    [h.make_tensor("table", T.FLOAT, table.shape, table.tobytes(), raw=True)])
model = h.make_model(graph, opset_imports=[h.make_opsetid("", 17)], ir_version=8)
onnx.checker.check_model(model)
onnx.save(model, f"{out}/pardes-model/model.onnx")
# The same model as Otzaria's are read (256 values, the 16 and then zeros), for the sets in otzaria-old-set.
graph.node[-1].output[0] = "short"
graph.node.append(h.make_node("Constant", [], ["pads"], value=h.make_tensor("pads", T.INT64, [4], [0, 0, 0, 256 - dim])))
graph.node.append(h.make_node("Pad", ["short", "pads"], ["sentence_embedding"]))
del graph.output[:]
graph.output.append(h.make_tensor_value_info("sentence_embedding", T.FLOAT, ["b", 256]))
model = h.make_model(graph, opset_imports=[h.make_opsetid("", 17)], ir_version=8)
onnx.checker.check_model(model)
os.makedirs(f"{out}/otzaria-old-set", exist_ok=True)
onnx.save(model, f"{out}/otzaria-old-set/query.onnx")
json.dump({"model": {"type": "WordPiece", "unk_token": "[UNK]", "continuing_subword_prefix": "##", "vocab": vocab},
           "pre_tokenizer": {"type": "WhitespaceSplit"}},
          open(f"{out}/pardes-model/tokenizer.json", "w", encoding="utf-8", newline="\n"), ensure_ascii=False)
sha = lambda f: hashlib.sha256(open(f"{out}/pardes-model/{f}", "rb").read()).hexdigest()
json.dump({"format": 1, "id": "tiny-test-model", "cleaner": "pardes-clean-1", "dimension": dim, "onnx": "model.onnx",
           "tokenizer": "tokenizer.json", "output": "sentence_embedding", "queryPrefix": "", "queryMaxTokens": 64,
           "attribution": "test", "onnxSha256": sha("model.onnx"), "tokenizerSha256": sha("tokenizer.json")},
          open(f"{out}/pardes-model/pardes-model.json", "w", encoding="utf-8", newline="\n"), indent=1)
with open(f"{out}/vectors.tsv", "w", newline="\n") as f:
    for line_id, book, base, text in rows:
        v = sum(table[vocab[w]] for w in text.split())
        q = np.rint(v * 127 / np.abs(v).max()).astype(int)
        f.write("\t".join([line_id, book, base, *map(str, q)]) + "\n")
