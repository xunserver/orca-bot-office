"""python3 docs/perf/summary.py docs/perf"""
import collections, json, math, pathlib, sys

def intervals(v):
    return [b-a for a,b in zip(v,v[1:])]

def report(name, values):
    ordered = sorted(values)
    if ordered:
        print(f'{name:20} {len(ordered):5}', *(f'{ordered[math.ceil(len(ordered)*p)-1]:8.2f}' for p in (.5,.95,1)))

print('series                    n      P50      P95      max')
for path in sorted(pathlib.Path(sys.argv[1]).glob('*.jsonl')):
    print(path.name)
    rows = [json.loads(line) for line in path.read_text().splitlines()]
    samples = collections.defaultdict(list)
    statuses = collections.Counter()
    for r in rows:
        if 'calls' in r:
            calls = r['calls']
            statuses[r['source']] += 1
            for key in ['ms','cpu','rss']:
                samples[key].append(r[key])
            samples['calls'].append(len(calls))
            samples['sum CLI'].append(sum(c[3]-c[2] for c in calls))
            samples['peak'].append(max(sum(x[2]<=c[2]<x[3] for x in calls) for c in calls))
            for a,b,start,end,size in calls:
                samples[a+' '+b].append(end-start)
            for key in ['worker-list','chats']:
                sub = [c for c in calls if c[1]==key]
                if sub:
                    samples[key+' span'].append(max(c[3] for c in sub)-min(c[2] for c in sub))
                    samples[key+' rows'].append(sum(c[4] for c in sub))
            samples['tail'].append(r['ms']-max(c[3] for c in calls))
        if 'ready' in r:
            t = [a for a,b in r['ready']]
            assert all(b=='live' for a,b in r['ready'])
            samples['navigation'].append(t[0])
            samples['request to ready'].extend(b-a for a,b in zip(r['requests'],t))
            samples['cycle'].extend(intervals(r['requests']))
            samples['ready interval'].extend(intervals(t))
            samples['draw'].extend(r['draw'])
            samples['frame delta'].extend(intervals(r['frames']))
            if len(t)>1:
                samples['draw ms/s'].append(1000*sum(r['draw'])/(t[-1]-r['frames'][0]))
        if 'childCPU' in r:
            for k,v in r.items():
                samples[k].append(v)
    print(statuses)
    for k,v in samples.items():
        report(k,v)
