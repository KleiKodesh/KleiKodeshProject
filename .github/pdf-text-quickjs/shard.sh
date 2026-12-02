#!/bin/bash
# One shard of the corpus: every PDF whose index % SHARDS == SHARD. Per file: its kind (classify.mjs) and
# Node vs QuickJS (time, identical pages). NUMBERS ONLY; texts are deleted right away. Output: results-<shard>.tsv
set -u
cd "$(dirname "$0")"
QJS=${QJS:-./qjs}
out="results-$SHARD.tsv"; : > "$out"
mkdir -p work
i=-1
while read -r src; do
  i=$((i+1)); [ $((i % SHARDS)) -eq "$SHARD" ] || continue
  f="work/f$i.pdf"; cp "$src" "$f"
  kind=$(timeout 300 node classify.mjs "$f" 2>/dev/null | tail -1 | cut -f11); kind=${kind:-classify-timeout}
  nl=$(timeout 600 node extract-node.mjs "$f" 2>/dev/null | grep '^RESULT')
  ql=$(timeout 900 $QJS --stack-size 0 -m bundle-qjs.mjs "$f" 2>/dev/null | grep -E '^RESULT' | head -1)
  nms=$(echo "$nl" | sed -n 's/.*ms=\([0-9]*\).*/\1/p'); qms=$(echo "$ql" | sed -n 's/.*ms=\([0-9]*\).*/\1/p')
  pages=$(echo "$nl" | sed -n 's/.*pages=\([0-9]*\).*/\1/p')
  same=$(node -e '
    const fs=require("fs"),f=process.argv[1]; let a,b;
    try{a=JSON.parse(fs.readFileSync(f+".node.json","utf8"))}catch{console.log("node-failed");process.exit()}
    try{b=JSON.parse(fs.readFileSync(f+".qjs.json","utf8"))}catch{console.log("qjs-failed");process.exit()}
    const s=a.filter((p,i)=>p===b[i]).length; console.log(s===a.length&&a.length===b.length?"identical":"differ:"+s+"/"+a.length);' "$f")
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$(basename "$src")" "$kind" "$pages" "$nms" "$qms" "$same" >> "$out"
  rm -f "$f" "$f.node.json" "$f.qjs.json"
done < list.txt
echo "shard $SHARD: $(wc -l < "$out") files"
