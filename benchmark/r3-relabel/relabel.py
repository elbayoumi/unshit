import json,glob,subprocess,sys,os,collections
B='/Volumes/data/projects/unshit-bench/r18'
BIN=sys.argv[1]
key=json.load(open(f'{B}/sample/key.json'))
items={i['id']:i for i in json.load(open(f'{B}/sample/judge.json'))}
verd={}
for d in ['out','second','third']:
    for f in sorted(glob.glob(f'{B}/judging/{d}/*verdicts.json')):
        try: data=json.load(open(f))
        except Exception: continue
        for v in [x for x in data if 'verdict' in x]:
            verd[v['id']]=v['verdict']   # later passes override
strat={(c['project'],c['rule'],c['file'],c['symbol']):c['stratum'] for c in key['population']}
labeled=[]
for i,it in items.items():
    if i in verd:
        labeled.append((it['project'],it['rule'],it['file'],it['symbol'],verd[i],strat.get((it['project'],it['rule'],it['file'],it['symbol']),'?')))
print('labeled',len(labeled),collections.Counter(l[4] for l in labeled))
cur={}
for p in key['projects']:
    out=subprocess.run(['node',BIN,'scan',f'{B}/holdout/{p}','--format','json','--no-cache'],capture_output=True,text=True,env={**os.environ}).stdout
    cur[p]=json.loads(out)['findings']
def sym(f,rule):
    return f.get('symbol') or ''
rows=collections.defaultdict(lambda: collections.Counter())
for (p,rule,file,symbol,v,s) in labeled:
    if s not in ('unshit','both'): continue
    found=False
    for f in cur[p]:
        if f['ruleId']!=rule or f['file']!=file: continue
        if rule in('ts/unused-file',): found=True;break
        msg=f.get('message','')
        if symbol and ('`'+symbol+'`' in msg or symbol in msg): found=True;break
    rows[rule][(v,'still' if found else 'gone')]+=1
for rule,c in sorted(rows.items()):
    print(rule, dict(c))
json.dump({p:[(f['ruleId'],f['file'],f['span']['line'],f.get('message','')[:80]) for f in fs if f['ruleId'] in ('ts/unused-file','deps/unused-dependency','ts/unused-type-export','ts/unused-export')] for p,fs in cur.items()},open('current.json','w'))
