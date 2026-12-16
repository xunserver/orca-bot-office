"""Linux, from repository root. Include CLI descendants via RUSAGE_CHILDREN."""
import json, subprocess, resource, time
for _ in range(20):
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    start = time.monotonic()
    result = subprocess.check_output(['node','docs/perf/probe.mjs','collect','1'])
    end = time.monotonic()
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    assert json.loads(result)['source']=='live'
    print(json.dumps(dict(childCPU=round(1000*(after.ru_utime+after.ru_stime-before.ru_utime-before.ru_stime),2),
                          processMS=round(1000*(end-start),2))),flush=True)
