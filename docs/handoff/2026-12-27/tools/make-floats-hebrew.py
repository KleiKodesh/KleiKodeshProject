import zipfile,random,struct,zlib,sys,os
out=sys.argv[1]; n=int(sys.argv[2])
def png():
    def c(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
    return b'\x89PNG\r\n\x1a\n'+c(b'IHDR',struct.pack('>IIBBBBB',1,1,8,2,0,0,0))+c(b'IDAT',zlib.compress(b'\0\x80\x90\xa0'))+c(b'IEND',b'')
W='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
def anchor(i,w,h,side):
    cx,cy=int(w*12700),int(h*12700)
    return f'<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="{i}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="0"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>{side}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="{cx}" cy="{cy}"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="{i}" name="p{i}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="{i}" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
words='שלום בית ספר מלך ארץ דבר איש יום לילה מים עיר דרך עץ אבן שדה כרם לחם יין חכם תלמיד אמר רבי שנה ראשון אחרון גדול קטן טוב כאשר, לפיכך אינו צריך. ואם כן, מדוע? (וכן) להלכה'.split()
SECT='<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>'
def doc(r,kind):
    b=[];st={'i':1,'n':2}
    def run(s): return f'<w:r><w:rPr><w:rtl/></w:rPr><w:t xml:space="preserve">{s} </w:t></w:r>' if s else ''
    def para(k,flo=None,before=0,keep=False,brk=False,at=0,notes=0,cell=False,sect=''):
        t=[r.choice(words) for _ in range(k)]
        x=f'<w:p><w:pPr>{"<w:keepNext/>" if keep else ""}{"<w:pageBreakBefore/>" if brk else ""}<w:bidi/><w:spacing w:before="{before*20}" w:after="{r.choice([0,160])}"/><w:jc w:val="both"/>{sect}</w:pPr>'
        x+=run(' '.join(t[:at]))
        for f in (flo or []): x+=anchor(st['i'],*f); st['i']+=1
        cuts=sorted(r.randint(at,k) for _ in range(notes)); last=at
        for c in cuts:
            x+=run(' '.join(t[last:c]))+f'<w:r><w:rPr><w:rtl/><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="{st["n"]}"/></w:r>'; st['n']+=1; last=c
        x+=run(' '.join(t[last:]))+'</w:p>'
        if cell: return x
        b.append(x)
    def table():
        rows=r.randint(2,14); h=r.random()<.4
        x='<w:tbl><w:tblPr><w:bidiVisual/><w:tblW w:w="9000" w:type="dxa"/><w:tblBorders><w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>'
        for q in range(rows): x+='<w:tr>'+('<w:trPr><w:tblHeader/></w:trPr>' if h and q==0 else '')+''.join(f'<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>{para(r.choice([2,10,40]),cell=True)}</w:tc>' for _ in 'ab')+'</w:tr>'
        b.append(x+'</w:tbl>')
    n=r.randint(8,20); col=(n//3,2*n//3) if kind=='col' else None
    for q in range(n):
        F=None
        if r.random()<.45: F=[(r.choice([80,200,300]),r.choice([60,200,400,650]),r.choice(['left','right'])) for _ in range(r.choice([1,1,1,2]))]
        k=r.choice([3,20,80,200,400])
        if F and kind=='tab' and r.random()<.5: table()
        para(k,F,before=r.choice([0,0,12,40]),keep=r.random()<.2,brk=r.random()<.06,at=r.choice([0,0,r.randint(0,k)]),notes=r.choice([0,1,3]) if kind=='note' or r.random()<.15 else 0)
        if F and kind=='tab' and r.random()<.5: table()
        if F and kind=='note': para(r.choice([20,80]),notes=2)
        if col and q in col: para(5,sect=f'<w:sectPr><w:type w:val="{r.choice(["continuous","nextPage"])}"/>{SECT}<w:cols w:num="{2 if q==col[1] else 1}" w:space="400"/><w:bidi/></w:sectPr>')
    global notes_xml
    P=lambda t:f'<w:p><w:pPr><w:bidi/><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:rtl/><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>{run(t)}</w:p>'
    notes_xml=f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes {W}><w:footnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'+''.join(f'<w:footnote w:id="{q}">{P(" ".join(r.choice(words) for _ in range(r.choice([5,30,120]))))}</w:footnote>' for q in range(2,st['n']))+'</w:footnotes>'
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W}><w:body>{"".join(b)}<w:sectPr>{SECT}<w:cols w:num="{2 if kind=="col" and r.random()<.5 else 1}" w:space="400"/><w:bidi/></w:sectPr></w:body></w:document>'
for s in range(n):
    r=random.Random(s*104729+55501); kind=['any','tab','note','col'][s%4]
    with zipfile.ZipFile(f'{out}/f{s:03}-{kind}.docx','w',zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>')
        z.writestr('_rels/.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr('word/_rels/document.xml.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/i.png"/><Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>')
        z.writestr('word/media/i.png',png()); z.writestr('word/document.xml',doc(r,kind)); z.writestr('word/footnotes.xml',notes_xml)
