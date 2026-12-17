"""Vectors of a Pardes format-2 (joint) query model, for SemanticSearchCheck pardes-joint: each part's model through
Hugging Face tokenizers and ONNX Runtime, joined as pardes-model.json says.
Needs tokenizers<1 (1.0 has another API).
Usage: joint_reference.py <pardes-model folder> <queries.txt> <out.json>"""
import html
import json
import os
import re
import sys

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

root = sys.argv[1]


def manifest(folder):
    return json.load(open(os.path.join(folder, "pardes-model.json"), encoding="utf-8"))


def clean(text):  # pardes-clean-1
    text = re.sub("<[^>]*>", " ", text)
    text = re.sub("&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|amp|lt|gt|quot|apos|nbsp);", lambda m: html.unescape(m.group()), text)
    return " ".join(text.replace("\u05f4", '"').replace("\u05f3", "'").replace("\ufeff", " ").split())


joint = manifest(root)
parts = []
for name in joint["parts"]:
    folder = os.path.join(root, name)
    m = manifest(folder)
    spec = json.load(open(os.path.join(folder, m["tokenizer"]), encoding="utf-8"))
    spec["padding"] = None  # one query at a time, as the app
    spec["truncation"] = {"direction": "Right", "max_length": m.get("queryMaxTokens", 128), "strategy": "LongestFirst", "stride": 0}
    tokenizer = Tokenizer.from_str(json.dumps(spec))
    parts.append((m, tokenizer, ort.InferenceSession(os.path.join(folder, m["onnx"]), providers=["CPUExecutionProvider"])))
projection = np.fromfile(os.path.join(root, joint["projection"]), "<f4").reshape(joint["projectionShape"])
hebrew_only = joint.get("hebrewOnly") or [False] * len(parts)

queries = [q.strip() for q in open(sys.argv[2], encoding="utf-8") if q.strip()]
queries += ["laws of the sabbath", "123", " ".join(["הלכות תפילה"] * 120)]
out = []
for q in queries:
    text = clean(q)
    hebrew = re.search("[א-ת]", q) is not None
    joined = []
    for (m, tokenizer, session), weight, only in zip(parts, joint["weights"], hebrew_only):
        if only and not hebrew:
            joined.append(np.zeros(m["dimension"], np.float32))
            continue
        ids = np.array([tokenizer.encode(m.get("queryPrefix", "") + text).ids], np.int64)
        v = session.run([m.get("output", "sentence_embedding")], {"input_ids": ids, "attention_mask": np.ones_like(ids)})[0][0]
        joined.append(v / np.linalg.norm(v) * weight ** 0.5)
    v = projection @ np.concatenate(joined)
    out.append({"query": q, "vector": [float(x) for x in v / np.linalg.norm(v)]})
json.dump(out, open(sys.argv[3], "w", encoding="utf-8"), ensure_ascii=False)
print(len(out), "reference queries")
