#!/usr/bin/env python3
"""Run steady-bench.mjs and sample its Linux process tree.

Wraps the Node probe so RUSAGE_CHILDREN covers the probe, headless browser and
short-lived Orca CLI descendants, and samples /proc for tree RSS and process
count. Emits sanitized JSONL from the probe and a small JSON summary.
"""
import argparse
import collections
import json
import math
import os
import pathlib
import platform
import resource
import subprocess
import sys
import tempfile
import time


def quantile(values, p):
    if not values:
        return None
    ordered = sorted(values)
    return round(ordered[max(0, math.ceil(p * len(ordered)) - 1)], 2)


def summarize(values):
    if not values:
        return {"n": 0, "p50": None, "p95": None, "max": None}
    return {
        "n": len(values),
        "p50": quantile(values, 0.5),
        "p95": quantile(values, 0.95),
        "max": round(max(values), 2),
    }


def read_proc_tree(root_pid):
    procs = {}
    try:
        names = os.listdir("/proc")
    except OSError:
        return 0.0, 0, 0.0
    for name in names:
        if not name.isdigit():
            continue
        try:
            with open(f"/proc/{name}/stat", "r", encoding="utf-8", errors="replace") as handle:
                stat = handle.read()
        except OSError:
            continue
        open_paren = stat.find("(")
        close_paren = stat.rfind(")")
        if open_paren < 0 or close_paren < 0:
            continue
        rest = stat[close_paren + 2 :].split(" ")
        try:
            ppid = int(rest[1])
            rss_pages = int(rest[21])
        except (IndexError, ValueError):
            continue
        procs[int(name)] = (ppid, rss_pages * 4096)
    children = collections.defaultdict(list)
    for pid, (ppid, _rss) in procs.items():
        children[ppid].append(pid)
    stack = [root_pid]
    seen = set()
    rss_bytes = 0
    max_bytes = 0
    while stack:
        pid = stack.pop()
        if pid in seen or pid not in procs:
            continue
        seen.add(pid)
        rss = procs[pid][1]
        rss_bytes += rss
        max_bytes = max(max_bytes, rss)
        stack.extend(children.get(pid, []))
    return rss_bytes / 2**20, len(seen), max_bytes / 2**20


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=".")
    parser.add_argument("--mode", choices=["auto", "toggle"], default="auto")
    parser.add_argument("--duration", type=int, default=600)
    parser.add_argument("--cycles", type=int, default=10)
    parser.add_argument("--label", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--summary", required=True)
    parser.add_argument("--sample-interval", type=float, default=0.5)
    args = parser.parse_args()

    for name in ("ORCA_CLI_COMMAND", "PW", "CHROME_PATH"):
        if not os.environ.get(name):
            print(f"Set {name} before running", file=sys.stderr)
            return 2

    script = pathlib.Path(__file__).with_name("steady-bench.mjs")
    out_path = pathlib.Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    summary_path = pathlib.Path(args.summary)
    summary_path.parent.mkdir(parents=True, exist_ok=True)

    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    load_before = os.getloadavg()
    started = time.monotonic()
    peak_tree_rss = 0.0
    peak_process_rss = 0.0
    max_processes = 0
    samples = 0
    with tempfile.TemporaryFile() as stderr_file:
        with open(out_path, "wb") as stdout_file:
            proc = subprocess.Popen(
                [
                    "node",
                    str(script),
                    "--root",
                    args.root,
                    "--mode",
                    args.mode,
                    "--duration",
                    str(args.duration),
                    "--cycles",
                    str(args.cycles),
                    "--label",
                    args.label,
                ],
                stdout=stdout_file,
                stderr=stderr_file,
            )
            while proc.poll() is None:
                tree_rss, process_count, process_rss = read_proc_tree(proc.pid)
                samples += 1
                peak_tree_rss = max(peak_tree_rss, tree_rss)
                peak_process_rss = max(peak_process_rss, process_rss)
                max_processes = max(max_processes, process_count)
                time.sleep(args.sample_interval)
            returncode = proc.wait()
        stderr_file.seek(0)
        stderr_text = stderr_file.read().decode("utf-8", errors="replace")
    ended = time.monotonic()
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    load_after = os.getloadavg()
    if returncode != 0:
        print(stderr_text[-4000:], file=sys.stderr)
        return returncode or 1
    elapsed = ended - started
    cpu_seconds = (after.ru_utime + after.ru_stime) - (before.ru_utime + before.ru_stime)

    rows = []
    for line in out_path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))
    snapshots = [row for row in rows if row.get("kind") == "snapshot"]
    pages = [row for row in rows if row.get("kind") == "page"]
    toggles = [row for row in rows if row.get("kind") == "toggle"]
    sources = collections.Counter(row.get("source") for row in snapshots)
    live_snapshots = [row for row in snapshots if row.get("source") == "live"]

    summary = {
        "label": args.label,
        "mode": args.mode,
        "platform": {"system": platform.system(), "release": platform.release(), "machine": platform.machine(), "cpus": os.cpu_count()},
        "wallSeconds": round(elapsed, 1),
        "cpuSecondsTotal": round(cpu_seconds, 2),
        "cpuSecPerMin": round(cpu_seconds / (elapsed / 60), 2) if elapsed > 0 else None,
        "peakTreeRssMiB": round(peak_tree_rss, 2),
        "peakProcessRssMiB": round(peak_process_rss, 2),
        "maxProcessCount": max_processes,
        "procSamples": samples,
        "load1Before": round(load_before[0], 2),
        "load1After": round(load_after[0], 2),
        "snapshots": {
            "rows": len(snapshots),
            "live": len(live_snapshots),
            "sources": dict(sources),
            "ms": summarize([row["ms"] for row in live_snapshots]),
            "nodeCpuMs": summarize([row["cpu"] for row in live_snapshots]),
            "nodeCpuSecTotal": round(sum(row["cpu"] for row in live_snapshots) / 1000, 2),
            "nodeRssMiB": summarize([row["rss"] for row in live_snapshots]),
            "treeRssMiB": summarize([row["treeRss"] for row in live_snapshots]),
            "processesAtSnapshot": summarize([row["treeProcesses"] for row in live_snapshots]),
            "calls": summarize([len(row["calls"]) for row in live_snapshots]),
        },
    }
    if pages:
        page = pages[0]
        requests = page.get("requests", [])
        ready = page.get("ready", [])
        pairs = []
        for index in range(min(len(requests), len(ready))):
            entry = ready[index]
            if isinstance(entry, list) and len(entry) >= 2 and entry[1] == "live":
                pairs.append(entry[0] - requests[index])
        intervals = [b - a for a, b in zip(requests, requests[1:])]
        ready_times = [entry[0] for entry in ready if isinstance(entry, list)]
        ready_intervals = [b - a for a, b in zip(ready_times, ready_times[1:])]
        draw = page.get("draw", [])
        duration_ms = page.get("durationMs") or 0
        summary["page"] = {
            "durationMs": duration_ms,
            "requests": len(requests),
            "ready": len(ready),
            "readyLive": len(pairs),
            "pollsPerMin": round(len(requests) / (duration_ms / 60000), 2) if duration_ms > 0 else None,
            "m2Ms": summarize(pairs),
            "navigationFirstReadyMs": round(ready_times[0], 2) if ready_times else None,
            "requestIntervalMs": summarize(intervals),
            "readyIntervalMs": summarize(ready_intervals),
            "frameDeltaMs": summarize(
                [b - a for a, b in zip(page.get("frames", []), page.get("frames", [])[1:])]
            ),
            "drawMs": summarize(draw),
            "panelState": page.get("panelState"),
        }
    if toggles:
        ready_rows = [row for row in toggles if row.get("phase") == "ready"]
        closed_rows = [row for row in toggles if row.get("phase") == "closed"]
        summary["toggle"] = {
            "cycles": len(ready_rows),
            "ready": ready_rows,
            "closed": closed_rows,
            "treeRssReadyMs": summarize([row["treeRssMiB"] for row in ready_rows]),
            "treeRssClosedMiB": summarize([row["treeRssMiB"] for row in closed_rows]),
            "nodeRssReadyMs": summarize([row["nodeRssMiB"] for row in ready_rows]),
            "heapMs": summarize([row["heapMiB"] for row in ready_rows if row.get("heapMiB") is not None]),
            "allLive": all(row.get("source") == "live" for row in ready_rows),
        }
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
