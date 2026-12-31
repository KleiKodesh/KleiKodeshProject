import re,sys
S=sys.argv[1]
c=[l.rstrip('\n') for l in open('paged-view/playwright/layout-corpus.txt',encoding='utf8')]
rec={}
for l in open('test-data/paged-golden/letters.txt',encoding='utf8'):
    p=l.rstrip('\n').split('\t'); rec[p[0]]=tuple(p[1:3])
n=t=0
for i in sys.argv[2].split(','):
    for l in open(f'{S}/g-{i}',encoding='utf8',errors='replace'):
        m=re.search(r'LETTERS (\d+) seen=(\d+) lost=(\d+) twice=(\d+)',l)
        if m:
            t+=1;f=c[int(m[1])-1].split('\t')[0]; r=rec.get(f,('0','0')); now=(m[3],m[4])
            if now!=r: print(m[1],f[-55:],'now',now,'recorded',r); n+=1
print(t,'compared',n,'differ')
