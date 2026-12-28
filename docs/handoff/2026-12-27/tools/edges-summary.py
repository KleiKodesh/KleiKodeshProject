import re,sys
S='/tmp/claude-0/s/644687074087/scratchpad/'
for d in ('float','floatB'):
  for v in ('147','131'):
    try: L=open(f'{S}af-{d}-{v}.txt').read().splitlines()
    except OSError: continue
    p=sum(l.startswith('PASS') for l in L); print(d,v,'pass',p,'fail',sum(l.startswith('FAIL') for l in L),'empty-pages',end=' ')
    e=0;pg=0
    for l in L:
        if l.startswith('   '):
            pg+=1
            if not re.search(r'\d+\[',l.split(' floats ')[0]): e+=1
    print(e,'of',pg)
    buf=[]
    for l in L:
        if l.startswith('   '): buf.append(l.strip())
        elif l.startswith(('PASS','FAIL')):
            if l.startswith('FAIL'):
                print('  ',re.search(r'(f\d+-\w+)',l)[1],l.split('letters; ',1)[1][:160]); seen={}
                for i,q in enumerate(buf):
                    for b,x,y in re.findall(r'(\d+)\[(\d+)-(\d+)\]',q):
                        for j,x2,y2 in seen.get(b,[]):
                            if int(x)<=y2 and int(y)>=x2: print('       ',buf[j][:170],'\n       ',q[:170])
                        seen.setdefault(b,[]).append((i,int(x),int(y)))
            buf=[]
        elif l.strip(): print('  ?',l[:200])
