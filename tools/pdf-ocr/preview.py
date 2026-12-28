#!/usr/bin/env python3
"""Local-only, six-page OCR pilot. No application or database writes.
Uses image whitespace, then independent region OCR; a second image-based pass
flags disagreements instead of guessing. Results are review candidates only.
"""
import argparse, ctypes, ctypes.util, csv, difflib, hashlib, io, json, os, re, subprocess, tempfile, time
from pathlib import Path
import fitz
import numpy as np
from PIL import Image

REVISION = 'preview-2'

def runs(indices):
    return [r for r in np.split(indices, np.where(np.diff(indices)>1)[0]+1) if len(r)]

def layout(image, page_number):
    a = np.array(image.convert('L')) < 140
    h,w = a.shape
    active = np.flatnonzero(a.sum(1)>w*.007)
    if not len(active): return []
    # Graphic and complex pages cannot safely be treated as prose.
    if a.mean() > .28: return [('graphic-review',(0,0,w,h))]
    row_runs = runs(active)
    gaps = [(int(b[-1]),int(c[0])) for b,c in zip(row_runs,row_runs[1:])]
    footer = next(((i,j) for i,j in reversed(gaps) if j > h*.8 and j-i > w*.011 and active[-1]-j < h*.035), None)
    body_end = footer[0]+1 if footer else int(active[-1])+1
    body_top = int(active[0]); header = next(((i,j) for i,j in gaps if i < h*.13 and j-i>w*.013 and i-body_top<h*.025),None)
    if header: body_top=header[1]
    cols = np.flatnonzero(a[body_top:body_end,:].sum(0)>2)
    if not len(cols): return [('graphic-review',(0,0,w,h))]
    splits = [(int(x)+int(y))//2 for x,y in zip(cols,cols[1:]) if y-x>w*.009]
    edges = [max(0,int(cols[0])-8), *splits, min(w,int(cols[-1])+9)]
    widths = np.diff(edges)
    if len(widths)>3 or min(widths)<w*.06: return [('layout-review',(0,0,w,h))]
    result=[]
    for i,(x1,x2) in enumerate(zip(edges,edges[1:])):
        role='margin' if len(widths)==2 and widths[i] < max(widths)*.55 else ('index-column' if len(widths)==3 else 'body')
        result.append((role,(int(x1),max(0,body_top-8),int(x2),min(h,body_end+8))))
    # Main reading order first, then separately stored ancillary regions.
    result.sort(key=lambda r: r[0]=='margin')
    if header: result.append(('header',(0,max(0,int(active[0])-8),w,header[0]+8)))
    if footer: result.append(('footer',(0,max(0,footer[1]-8),w,min(h,int(active[-1])+9))))
    return result

def render(page, scale):
    pix=page.get_pixmap(matrix=fitz.Matrix(scale,scale),colorspace=fitz.csGRAY)
    return Image.frombytes('L',(pix.width,pix.height),pix.samples)

def ocr(image, psm):
    with tempfile.TemporaryDirectory() as td:
        p=Path(td)/'crop.png'; image.save(p)
        res=subprocess.run(['tesseract',str(p),'stdout','-l','eng','--psm',str(psm),'tsv'],capture_output=True,text=True,check=True,timeout=90,env={**os.environ,'OMP_THREAD_LIMIT':'1'})
    words=[]; lines={}
    for r in csv.DictReader(io.StringIO(res.stdout),delimiter='\t'):
        if r['level']!='5' or not r['text'].strip():continue
        word={'text':r['text'],'confidence':float(r['conf']),'box':[int(r[k]) for k in ['left','top','width','height']]}
        words.append(word)
        key=tuple(int(r[k]) for k in ['block_num','par_num','line_num']); lines.setdefault(key,[]).append(word)
    return words,list(lines.items())

def spelling_check(dictionary_path):
    # Hunspell handles inflections rather than treating the raw dictionary as a word list.
    library=ctypes.util.find_library('hunspell-1.7')
    aff=dictionary_path.with_suffix('.aff')
    if not library or not aff.exists() or not dictionary_path.exists():return lambda _word:False
    lib=ctypes.CDLL(library)
    lib.Hunspell_create.argtypes=[ctypes.c_char_p,ctypes.c_char_p];lib.Hunspell_create.restype=ctypes.c_void_p
    lib.Hunspell_spell.argtypes=[ctypes.c_void_p,ctypes.c_char_p];lib.Hunspell_spell.restype=ctypes.c_int
    handle=lib.Hunspell_create(os.fsencode(aff),os.fsencode(dictionary_path))
    if not handle:return lambda _word:False
    return lambda word:bool(lib.Hunspell_spell(handle,word.encode()))

def paragraphs(lines, role, known):
    if not lines: return [],[]
    rows=[]
    for k,ws in lines:
        x=min(w['box'][0] for w in ws); y=min(w['box'][1] for w in ws); right=max(w['box'][0]+w['box'][2] for w in ws); height=max(w['box'][3] for w in ws)
        rows.append((k,' '.join(w['text'] for w in ws),x,y,right,height))
    if role in ('graphic-review','layout-review','footer','header','index-column'):return [r[1] for r in rows],[]
    height=float(np.median([r[5] for r in rows])); leading=float(np.median([b[3]-a[3] for a,b in zip(rows,rows[1:]) if b[3]>a[3]] or [height])); left=float(np.percentile([r[2] for r in rows],20)); right=max(r[4] for r in rows)
    result=[]; uncertain=[]; cur=''; prev=None
    def flush():
        nonlocal cur
        if cur: result.append(cur); cur=''
    for r in rows:
        k,s,x,y,x2,hh=r
        if prev:
            pk,ps,px,py,pr,ph=prev
            heading=ps.isupper() and len(ps)>3
            indent=x-left>height*.8 and px-left<height*.6
            gap=y-py>leading*1.45
            short=pr < left+(right-left)*.75 and bool(re.search(r'[.!?]$',ps))
            new=gap or heading or ((indent or short) and role=='body') or (role=='index-column' and x-left<height*.7)
            if role=='margin':new=gap or (k[:2]!=pk[:2] and not ps.endswith('-'))
            if new and not cur.endswith('-'):flush()
        if cur:
            m=re.search(r'([A-Za-z]+)-$',cur); nxt=re.match(r'([a-z]+)',s)
            if m and nxt:
                joined=m[1]+nxt[1]; compound=m[1]+'-'+nxt[1]
                if known(joined) and not known(compound):cur=cur[:-1]+s
                else:
                    cur+=s; uncertain.append(compound)
            else:cur+=' '+s
        else:cur=s
        prev=r
    flush(); return result,uncertain

def assess(page):
    traces=page.get_texttrace(); images=page.get_image_info(); area=page.rect.get_area();
    # A full-page scan with overlaid or occluded OCR is not a trusted text layer.
    largest=max((fitz.Rect(i['bbox']).intersect(page.rect).get_area()/area for i in images),default=0)
    hidden=any(t['type']==3 or t.get('opacity',1)==0 for t in traces)
    return {'imageCoverage':round(largest,4),'invisibleText':hidden,'forceOcr':largest>=.7 or hidden or not page.get_text().strip()}

def main():
    ap=argparse.ArgumentParser();ap.add_argument('pdf',type=Path);ap.add_argument('--pages',required=True);ap.add_argument('--out',type=Path,required=True);ap.add_argument('--dictionary',type=Path,default=Path('/usr/share/hunspell/en_US.dic'));args=ap.parse_args()
    ns=list(dict.fromkeys(int(x) for x in args.pages.split(',')))
    if not 1<=len(ns)<=6:ap.error('Pilot only: select at most six pages. No whole-book processing.')
    digest=hashlib.file_digest(args.pdf.open('rb'),'sha256').hexdigest(); args.out.mkdir(parents=True,exist_ok=True)
    dictionary={line.strip().split('/')[0].lower() for line in args.dictionary.read_text(errors='replace').splitlines()} if args.dictionary.exists() else set()
    known=spelling_check(args.dictionary)
    engine=subprocess.check_output(['tesseract','--version'],text=True).splitlines()[0]
    key=hashlib.sha256((REVISION+digest+engine+hashlib.sha256('\n'.join(sorted(dictionary)).encode()).hexdigest()).encode()).hexdigest()
    pdf=fitz.open(args.pdf)
    if any(n<1 or n>len(pdf) for n in ns):ap.error('Invalid page number')
    for n in ns:
        path=args.out/f'{n}.candidate.json'
        if path.exists() and json.loads(path.read_text()).get('cacheKey')==key:print(n,'cached',flush=True);continue
        start=time.monotonic(); page=pdf[n-1]; image=render(page,3); second=render(page,4); regions=[]
        image.save(args.out/f'{n}.png')
        for role,box in layout(image,n):
            psm=3 if role.endswith('review') else (7 if role=='footer' else 6)
            words,lines=ocr(image.crop(box),psm); other,_=ocr(second.crop(tuple(round(x*4/3) for x in box)),psm)
            tokens=[w['text'] for w in words]; alt=[w['text'] for w in other]
            flags=[{'index':i,'word':w['text'],'reason':'low-confidence'} for i,w in enumerate(words) if w['confidence']<80]
            for tag,i,j,k,l in difflib.SequenceMatcher(None,tokens,alt,autojunk=False).get_opcodes():
                if tag!='equal':flags.append({'index':i,'word':' '.join(tokens[i:j]),'alternative':' '.join(alt[k:l]),'reason':'image-pass-disagreement'})
            paras,hyphens=paragraphs(lines,role,known)
            regions.append({'role':role,'box':box,'paragraphs':paras,'rawWords':words,'uncertain':flags,'uncertainHyphens':hyphens,'alternateWords':alt, 'reviewState':'unreviewed'})
        out={'cacheKey':key,'page':n,'reviewRequired':True,'assessment':assess(page),'regions':regions,'seconds':round(time.monotonic()-start,3),'engine':engine,'sourceSha256':digest}
        tmp=path.with_suffix('.tmp');tmp.write_text(json.dumps(out,ensure_ascii=False,indent=2));tmp.replace(path);print(n,[(r['role'],len(r['paragraphs']),len(r['uncertain'])) for r in regions],out['seconds'],flush=True)
if __name__=='__main__':main()
