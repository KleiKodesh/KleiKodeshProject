import zipfile,random,struct,zlib,sys,os
out=sys.argv[1]; n=int(sys.argv[2])
def png():
    def c(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+c(b'IHDR',struct.pack('>IIBBBBB',1,1,8,2,0,0,0))+c(b'IDAT',zlib.compress(b'\0\x80\x90\xa0'))+c(b'IEND',b'')
W='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
def anchor(i,w,h,side):
    cx,cy=int(w*12700),int(h*12700)
    return f'<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="{i}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="0"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>{side}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="{cx}" cy="{cy}"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="{i}" name="p{i}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="{i}" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
words='lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore'.split()
def doc(r,kind):
    b=[];i=1
    def para(k,flo=None,before=0,keep=False,brk=False,at=0,note=False):
        nonlocal i
        t=[r.choice(words) for _ in range(k)]
        run=lambda s:f'<w:r><w:t xml:space="preserve">{s} </w:t></w:r>' if s else ''
        x=f'<w:p><w:pPr>{"<w:keepNext/>" if keep else ""}{"<w:pageBreakBefore/>" if brk else ""}<w:spacing w:before="{before*20}" w:after="{r.choice([0,160])}"/></w:pPr>'
        x+=run(' '.join(t[:at]))
        if flo: x+=anchor(i,*flo); i+=1
        x+=run(' '.join(t[at:]))+'</w:p>'
        b.append(x)
    if kind=='top':
        para(30); para(200,(200,r.choice([600,640,680,700]),r.choice(['left','right'])),before=r.choice([6,20,40,80]),brk=True,at=r.choice([0,0,60])); para(80)
    else:
        for _ in range(r.randint(8,25)):
            k=r.choice([3,20,80,200,500]); f=(r.choice([80,200,300]),r.choice([60,200,400,650]),r.choice(['left','right'])) if r.random()<.35 else None
            para(k,f,before=r.choice([0,0,12,40]),keep=r.random()<.2,brk=r.random()<.06,at=r.choice([0,0,r.randint(0,k)]))
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W}><w:body>{"".join(b)}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>'
for s in range(n):
    r=random.Random(s*7919+918273); kind='top' if s%4==0 else 'any'
    with zipfile.ZipFile(f'{out}/f{s:03}-{kind}.docx','w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        z.writestr('_rels/.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr('word/_rels/document.xml.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/i.png"/></Relationships>')
        z.writestr('word/media/i.png',png()); z.writestr('word/document.xml',doc(r,kind))
