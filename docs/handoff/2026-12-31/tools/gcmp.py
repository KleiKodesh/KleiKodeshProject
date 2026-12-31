import sys,re,subprocess
logs={'head':[162189076113,162189076256,162189076358],'tiny':[162189076197,162189076209,162189076224]}
corpus=[l.rstrip('\n') for l in open('paged-view/playwright/layout-corpus.txt',encoding='utf8')]
gold={}
for l in open('test-data/paged-golden/page-starts.txt',encoding='utf8'):
    p=l.rstrip('\n').split('\t')
    if len(p)>=3: gold[p[0]]=(p[1],p[2])
res={}
for side,ids in logs.items():
    r={}
    for i in ids:
        for l in open(f"{sys.argv[1]}/g-{i}",encoding='utf8',errors='replace'):
            m=re.search(r'GOLDEN (\d+) (\S+) ?(.*)$',l.rstrip('\n'))
            if m: r[int(m[1])]=(m[2],m[3].strip())
    res[side]=r
    bad=0
    for n,(st,s) in sorted(r.items()):
        f=corpus[n-1]; g=gold.get(f) or gold.get(f.split('\t')[0])
        if g is None: print(side,n,f,'not in golden');continue
        if (st,s)!=(g[0],g[1].strip()):
            bad+=1;a=g[1].split();b=s.split();d=next((i for i,(x,y) in enumerate(zip(a,b)) if x!=y),min(len(a),len(b)))
            print(side,n,f[-60:],g[0],len(a),'->',st,len(b),'first differs at page',d+1,a[d:d+2],b[d:d+2])
    print(side,len(r),'documents,',bad,'differ')
print('head/tiny disagree:',[n for n in res['head'] if n in res['tiny'] and res['head'][n]!=res['tiny'][n]], 'missing', [n for n in range(1,932) if n not in res['head'] or n not in res['tiny']][:20])
