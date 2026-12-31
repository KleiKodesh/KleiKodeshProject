import json,sys,statistics as st,collections
for n in sys.argv[1:]:
    rows=[]
    for l in open(f'r-{n}.json'):
        try: rows.append(json.loads(l))
        except Exception: pass
    d={}
    for r in rows: d[(r['command'],r['scope'],r['action'])]=r
    rs=list(d.values()); w=[r for r in rs if r.get('monaco')]
    print('==',n,len(rs),'median ours',st.median(r['ours']['ms'] for r in w),'monaco',st.median(r['monaco']['ms'] for r in w),'over by>3ms:',sum(r['ours']['ms']>r['monaco']['ms']+3 for r in w),'settled max',max((r['ours']['settled'] or 0,r['command'],r['scope'],r['action']) for r in rs))
    for r in rs[-14:]: print('  ',r['command'],'/',r['scope'],r['action'],r['ours']['ms'],'long',r['ours']['longest'],'settled',r['ours']['settled'],'monaco',r['monaco'] and r['monaco']['ms'],json.dumps(r['ours']['stages'])[:260])
