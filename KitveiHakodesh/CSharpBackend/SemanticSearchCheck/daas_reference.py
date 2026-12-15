"""Token ids and vectors of Otzaria's own Daas query encoder, for SemanticSearchCheck otzaria-embed.
Usage: daas_reference.py <model folder with query_encoder.py> <queries.txt> <out.json>"""
import json
import sys

sys.path.insert(0, sys.argv[1])
from query_encoder import QueryEncoder, clean  # noqa: E402

queries = [q.strip() for q in open(sys.argv[2], encoding="utf-8") if q.strip()]
# What the cleaner must handle: tags, points and maqaf, gershayim, presentation forms, odd spaces, > 128 tokens.
queries += [
    "<b>\u05e9\u05d1\u05ea</b> \u05e7\u05d5\u05d3\u05e9",
    "\u05d1\u05b0\u05bc\u05e8\u05b5\u05d0\u05e9\u05b4\u05c1\u05d9\u05ea \u05d1\u05b8\u05bc\u05e8\u05b8\u05d0",
    "\u05db\u05dc\u05be\u05d4\u05d0\u05e8\u05e5 \u05e8\u05de\u05d1\u05f4\u05dd \u05e8\u05f3 \u05e2\u05e7\u05d9\u05d1\u05d0",
    "\ufb2a\ufb35\u00a0\u2003 abc 123 a<>b &amp; x",
    " ".join(["\u05d4\u05dc\u05db\u05d5\u05ea \u05ea\u05e4\u05d9\u05dc\u05d4"] * 120),
]
encoder = QueryEncoder(sys.argv[1])
out = []
for q in queries:  # one by one, as the app: no padding
    ids = encoder.tokenizer.encode("query: " + clean(q), add_special_tokens=True).ids
    out.append({"query": q, "ids": ids, "vector": [float(x) for x in encoder.encode_queries([q])[0]]})
json.dump(out, open(sys.argv[3], "w", encoding="utf-8"), ensure_ascii=False)
print(len(out), "reference queries")
