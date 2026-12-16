"""Compare paired baseline/candidate probe JSONL files.

Usage: python3 docs/perf/compare.py baseline.jsonl candidate.jsonl
Percentiles use the same rank rule as summary.py: sorted[ceil(p * n) - 1].
"""
import collections
import json
import math
import pathlib
import sys


def percentile(values, p):
    ordered = sorted(values)
    return ordered[math.ceil(len(ordered) * p) - 1]


def load(path):
    rows = [json.loads(line) for line in pathlib.Path(path).read_text().splitlines() if line.strip()]
    collect_rows = [row for row in rows if 'calls' in row]
    page_rows = [row for row in rows if 'ready' in row]
    return collect_rows, page_rows


def collect_metrics(rows):
    metrics = collections.defaultdict(list)
    for row in rows:
        metrics['m1_ms'].append(row['ms'])
        metrics['cli_calls'].append(len(row['calls']))
        metrics['cpu_ms'].append(row['cpu'])
        metrics['rss_mib'].append(row['rss'])
        if row.get('calls'):
            metrics['cli_sum_ms'].append(sum(call[3] - call[2] for call in row['calls']))
            peak = max(
                sum(1 for other in row['calls'] if other[2] <= call[2] < other[3])
                for call in row['calls']
            )
            metrics['peak_concurrency'].append(peak)
        per_group = collections.defaultdict(list)
        for call in row['calls']:
            per_group[f'{call[0]} {call[1]}'].append(call[3] - call[2])
        for key, values in per_group.items():
            metrics[key].append(sum(values))
    return metrics


def page_metrics(rows):
    metrics = collections.defaultdict(list)
    for row in rows:
        requests = row['requests']
        ready = row['ready']
        pairs = min(len(requests), len(ready))
        for index in range(pairs):
            metrics['m2_request_to_ready_ms'].append(ready[index][0] - requests[index])
        if ready:
            metrics['navigation_ms'].append(ready[0][0])
        metrics['live_pages'].append(1 if ready and all(entry[1] == 'live' for entry in ready) else 0)
        metrics['ready_count'].append(len(ready))
        metrics['request_count'].append(len(requests))
    return metrics


def report(label, baseline, candidate):
    print(f'== {label} ==')
    print(f"{'metric':36} {'base_n':>6} {'cand_n':>6} {'base_p50':>10} {'cand_p50':>10} {'ratio50':>8} {'base_p95':>10} {'cand_p95':>10} {'ratio95':>8}")
    for key in sorted(set(baseline) | set(candidate)):
        b = baseline.get(key, [])
        c = candidate.get(key, [])
        if not b or not c:
            continue
        b50, c50 = percentile(b, 0.5), percentile(c, 0.5)
        b95, c95 = percentile(b, 0.95), percentile(c, 0.95)
        print(
            f'{key:36} {len(b):6} {len(c):6} {b50:10.2f} {c50:10.2f} '
            f'{c50 / b50 if b50 else float("nan"):8.3f} {b95:10.2f} {c95:10.2f} '
            f'{c95 / b95 if b95 else float("nan"):8.3f}'
        )


def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: compare.py baseline.jsonl candidate.jsonl')
    baseline_rows, baseline_pages = load(sys.argv[1])
    candidate_rows, candidate_pages = load(sys.argv[2])
    report('M1 collectSnapshot', collect_metrics(baseline_rows), collect_metrics(candidate_rows))
    if baseline_pages or candidate_pages:
        report('M2 panel refresh', page_metrics(baseline_pages), page_metrics(candidate_pages))


if __name__ == '__main__':
    main()
