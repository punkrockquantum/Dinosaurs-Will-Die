from pathlib import Path
import re,hashlib
parts=sorted(Path('.').glob('V7_2_Code_Part_*.md'))
if not parts: raise SystemExit('No source parts found')
chunks=[]
for p in parts:
    text=p.read_text(encoding='utf-8')
    match=re.search(r'````html\n(.*?)\n````\s*$',text,re.S)
    if not match: raise SystemExit(f'Invalid code block in {p}')
    chunks.append(match.group(1))
source=''.join(chunks)
Path('index.html').write_text(source,encoding='utf-8')
print('Restored index.html',len(source),'characters, SHA256',hashlib.sha256(source.encode()).hexdigest())
