"""Compare paired baseline/candidate probe JSONL files.

Usage: python3 docs/perf/compare.py baseline.jsonl candidate.jsonl
Percentiles use the same rank rule as summary.py: sorted[ceil(p * n) - 1].
Non-live, failed, sample, unpaired or round-mismatched samples fail loudly
instead of being silently dropped or mixed into the aggregates.
"""
import collections
import json
import math
import pathlib
import sys


def fail(message):
    raise SystemExit(f'compare.py: {message}')


def percentile(values, p):
    ordered = sorted(values)
    return ordered[math.ceil(len(ordered) * p) - 1]


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def load(path):
    rows = []
    collect_rows = []
    page_rows = []
    for line_number, line in enumerate(pathlib.Path(path).read_text().splitlines(), 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as error:
            fail(f'{path}:{line_number} invalid JSON: {error}')
        if not isinstance(row, dict):
            fail(f'{path}:{line_number} row is not an object')
        has_calls = 'calls' in row
        has_ready = 'ready' in row
        if has_calls and has_ready:
            fail(f'{path}:{line_number} row mixes collect and panel samples')
        if has_calls:
            collect_rows.append(row)
        elif has_ready:
            page_rows.append(row)
        elif 'browser' not in row:
            fail(f'{path}:{line_number} unknown sample row without calls or ready')
        rows.append(row)
    return collect_rows, page_rows


def validate_collect(rows, label):
    if not rows:
        fail(f'{label}: no M1 collect samples')
    for index, row in enumerate(rows, 1):
        if row.get('source') != 'live':
            fail(f'{label}: M1 row {index} source={row.get("source")!r} is not live')
        for key in ('ms', 'cpu', 'rss'):
            if not is_number(row.get(key)):
                fail(f'{label}: M1 row {index} missing numeric {key}')
        calls = row.get('calls')
        if not isinstance(calls, list) or not calls:
            fail(f'{label}: M1 row {index} has no CLI call records')
        for call_index, call in enumerate(calls, 1):
            if not isinstance(call, list) or len(call) < 4:
                fail(f'{label}: M1 row {index} call {call_index} is malformed')
            if not is_number(call[2]) or not is_number(call[3]) or call[3] < call[2]:
                fail(f'{label}: M1 row {index} call {call_index} has invalid timing')


def validate_pages(rows, label):
    if not rows:
        fail(f'{label}: no M2 panel samples')
    total_pairs = 0
    for index, row in enumerate(rows, 1):
        requests = row.get('requests')
        ready = row.get('ready')
        if not isinstance(requests, list) or not isinstance(ready, list):
            fail(f'{label}: M2 row {index} must contain requests and ready arrays')
        if not requests:
            fail(f'{label}: M2 row {index} has no page requests')
        if len(requests) != len(ready):
            fail(
                f'{label}: M2 row {index} has {len(requests)} requests but '
                f'{len(ready)} ready samples (unpaired)'
            )
        for pair_index, (request_time, ready_entry) in enumerate(zip(requests, ready), 1):
            if not is_number(request_time):
                fail(f'{label}: M2 row {index} request {pair_index} time is invalid')
            if not isinstance(ready_entry, list) or len(ready_entry) < 2:
                fail(f'{label}: M2 row {index} ready {pair_index} entry is malformed')
            if not is_number(ready_entry[0]):
                fail(f'{label}: M2 row {index} ready {pair_index} time is invalid')
            if ready_entry[1] != 'live':
                fail(
                    f'{label}: M2 row {index} ready {pair_index} source='
                    f'{ready_entry[1]!r} is not live'
                )
        total_pairs += len(requests)
    return total_pairs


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
        for request_time, ready_entry in zip(requests, ready):
            metrics['m2_request_to_ready_ms'].append(ready_entry[0] - request_time)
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
    baseline_path, candidate_path = sys.argv[1], sys.argv[2]
    baseline_rows, baseline_pages = load(baseline_path)
    candidate_rows, candidate_pages = load(candidate_path)
    if not baseline_rows and not baseline_pages:
        fail(f'{baseline_path}: no samples found')
    if not candidate_rows and not candidate_pages:
        fail(f'{candidate_path}: no samples found')

    if baseline_rows or candidate_rows:
        validate_collect(baseline_rows, baseline_path)
        validate_collect(candidate_rows, candidate_path)
        if len(baseline_rows) != len(candidate_rows):
            fail(
                f'collect round mismatch: baseline has {len(baseline_rows)} rows, '
                f'candidate has {len(candidate_rows)}'
            )
    if bool(baseline_pages) != bool(candidate_pages):
        fail('panel sample mismatch: only one side has M2 page samples')
    page_pairs_baseline = 0
    page_pairs_candidate = 0
    if baseline_pages:
        page_pairs_baseline = validate_pages(baseline_pages, baseline_path)
        page_pairs_candidate = validate_pages(candidate_pages, candidate_path)
        if page_pairs_baseline != page_pairs_candidate:
            fail(
                f'panel round mismatch: baseline has {page_pairs_baseline} request/ready pairs, '
                f'candidate has {page_pairs_candidate}'
            )
        if baseline_rows and page_pairs_baseline != len(baseline_rows):
            fail(
                f'{baseline_path}: collect rows ({len(baseline_rows)}) do not match '
                f'paired panel rounds ({page_pairs_baseline})'
            )
        if candidate_rows and page_pairs_candidate != len(candidate_rows):
            fail(
                f'{candidate_path}: collect rows ({len(candidate_rows)}) do not match '
                f'paired panel rounds ({page_pairs_candidate})'
            )

    if baseline_rows and candidate_rows:
        report('M1 collectSnapshot', collect_metrics(baseline_rows), collect_metrics(candidate_rows))
    if baseline_pages and candidate_pages:
        report('M2 panel refresh', page_metrics(baseline_pages), page_metrics(candidate_pages))


if __name__ == '__main__':
    main()
