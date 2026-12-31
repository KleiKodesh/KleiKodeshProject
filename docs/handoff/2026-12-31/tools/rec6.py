import re,sys
S=sys.argv[1]; src=open(S+'/gcmp.py').read(); ids=[int(x) for x in re.findall(r'\d{9,}',src.split('\n')[1])][:3]
corpus=[l.rstrip('\n') for l in open('paged-view/playwright/layout-corpus.txt',encoding='utf8')]
new={}
for i in ids:
    for l in open(f'{S}/g-{i}',encoding='utf8',errors='replace'):
        m=re.search(r'GOLDEN (\d+) (\S+) ?(.*)$',l.rstrip('\n'))
        if m: new[corpus[int(m[1])-1].split('\t')[0]]=(m[2],m[3].strip())
p='test-data/paged-golden/page-starts.txt'; out=[];n=0
for l in open(p,encoding='utf8',newline=''):
    e='\r\n' if l.endswith('\r\n') else '\n'; a=l.rstrip('\r\n').split('\t')
    if a[0] in new and (a[1],a[2].strip())!=new[a[0]]: a[1],a[2]=new[a[0]]; n+=1; l='\t'.join(a)+e
    out.append(l)
open(p,'w',encoding='utf8',newline='').write(''.join(out)); print(n)
