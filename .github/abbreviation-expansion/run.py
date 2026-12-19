"""Expand the abbreviations of the Torani word list with Sefaria's BeRTevot (Sefaria/BeRTevot on Hugging Face).

Input : contexts.json       abbreviation -> up to 2 sentences from our library (commentaries, Chavruta)
        abbreviations-missing.txt   every word missing from Dictionary.db; the ones with a quote mark are the abbreviations
Output: abbreviations.jsonl one line per abbreviation: its readings (best first), whether a sentence was used,
        and the model's own cosine score. Abbreviations with no library sentence are expanded from the bare
        token (the model then falls back on its frequency prior) and are marked context=false.
"""
import json, sys, re
from huggingface_hub import snapshot_download

folder = snapshot_download("Sefaria/BeRTevot")
sys.path.insert(0, folder)
from roshei_tevot.predict import RosheiTevot

rt = RosheiTevot.from_pretrained(folder)
ctx = json.load(open("contexts.json", encoding="utf-8"))
abbr = [w for w in open("abbreviations-missing.txt", encoding="utf-8").read().split() if '"' in w]
print(f"abbreviations: {len(abbr)}, with a library sentence: {len(ctx)}", flush=True)

def norm(x):
    return re.sub(r'[\u05f3\u05f4\'"`.,;:()\[\]]', '', x or "")

def pick(result, word):
    toks = result.get("tokens", [])
    for t in toks:
        if t.get("surface") == word:
            return t
    for t in toks:
        if norm(t.get("surface")) == norm(word):
            return t
    return toks[0] if len(toks) == 1 else None  # bare-token run: the only token is ours

for w in abbr[:3]:  # raw output of the first calls, to see the real shape in the log
    print("RAW", w, json.dumps(rt.expand(ctx.get(w, [w])[0]), ensure_ascii=False)[:600], flush=True)

done = failed = with_reading = 0
with open("abbreviations.jsonl", "w", encoding="utf-8", newline="\n") as out:
    for w in abbr:
        row = {"word": w, "context": w in ctx, "readings": []}
        try:
            for sentence in ctx.get(w, [w])[:2]:
                t = pick(rt.expand(sentence), w)
                if t and t.get("senses"):
                    row["readings"].append({
                        "sentence": sentence if w in ctx else None,
                        "top_cosine": t.get("top_cosine"),
                        "senses": [{"text": s["text"], "p": round(s["probability"], 3), "label": s.get("label")}
                                   for s in t["senses"][:3]],
                    })
        except Exception as e:  # one bad row must not stop the run
            failed += 1
            row["error"] = f"{type(e).__name__}: {e}"[:200]
        out.write(json.dumps(row, ensure_ascii=False) + "\n")
        done += 1
        with_reading += bool(row["readings"])
        if done == 20 and with_reading == 0:
            out.flush()
            sys.exit("first 20 abbreviations produced no reading: API shape differs, see the RAW lines above")
        if done % 500 == 0:
            out.flush()
            print(f"{done}/{len(abbr)} (failed {failed})", flush=True)

rows = [json.loads(l) for l in open("abbreviations.jsonl", encoding="utf-8")]
have = [r for r in rows if r["readings"]]
print(f"done: {len(rows)} rows, {len(have)} with a reading, {failed} errors")
print("first 15 with a sentence:")
for r in [r for r in have if r["context"]][:15]:
    s = r["readings"][0]["senses"][0]
    print(" ", r["word"], "->", s["text"], s["p"])
