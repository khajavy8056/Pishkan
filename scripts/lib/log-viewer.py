#!/usr/bin/env python3
"""Pishkan unified log viewer (stdlib only).

Modes:
  --archive DAY          Read one daily JSONL archive (YYYY-MM-DD)
  --live --since-hours H Show last H hours from today's (+yesterday's) archive, then follow
  --stdin                Read JSON lines from stdin (for journal/pipe)

Filters:
  --level LEVEL          Comma-separated levels (e.g. ERROR,WARNING)
  --service NAME         Service/category/source filter (substring match)
  --action TEXT          Action filter (substring)
  --search TEXT          Text search across message/action/error/request/correlation/entity
  --request-id ID        Exact/substring match on requestId
  --correlation-id ID    Exact/substring match on correlationId
  --no-color             Disable ANSI colors
  --max-lines N          Max lines to print (archive mode); 0 = unlimited
"""
from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import re
import select
import signal
import sys
import time

LEVELS = ["TRACE","DEBUG","INFO","NOTICE","WARNING","ERROR","CRITICAL","ALERT","EMERGENCY","SECURITY"]
LEVEL_WEIGHT = {k:i for i,k in enumerate(LEVELS)}
LEVEL_COLOR = {
    "TRACE": "\033[90m",
    "DEBUG": "\033[90m",
    "INFO": "\033[36m",
    "NOTICE": "\033[96m",
    "WARNING": "\033[33m",
    "ERROR": "\033[31m",
    "CRITICAL": "\033[1;31m",
    "ALERT": "\033[1;91m",
    "EMERGENCY": "\033[1;97;41m",
    "SECURITY": "\033[35m",
}
RESET = "\033[0m"
DIM = "\033[2m"
BOLD = "\033[1m"

def _use_color(no_color: bool) -> bool:
    if no_color or os.environ.get("NO_COLOR"):
        return False
    return sys.stdout.isatty()

def _parse_ts(value):
    if not value:
        return None
    if isinstance(value, (int, float)):
        try:
            return _dt.datetime.utcfromtimestamp(value / 1000 if value > 10_000_000_000 else value)
        except Exception:
            return None
    s = str(value)
    # ISO 8601
    for fmt in ("%Y-%m-%dT%H:%M:%S.%fZ", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%M:%S.%f%z", "%Y-%m-%dT%H:%M:%S%z"):
        try:
            dt = _dt.datetime.strptime(s, fmt)
            if dt.tzinfo is not None:
                dt = dt.astimezone(_dt.timezone.utc).replace(tzinfo=None)
            return dt
        except Exception:
            pass
    try:
        # fromisoformat in py3.11+ handles +00:00; be lenient
        s2 = s.replace("Z", "+00:00")
        dt = _dt.datetime.fromisoformat(s2)
        if dt.tzinfo is not None:
            dt = dt.astimezone(_dt.timezone.utc).replace(tzinfo=None)
        return dt
    except Exception:
        return None

def _fmt_ts(value):
    dt = _parse_ts(value)
    if not dt:
        return str(value or "-")[:19]
    # Show UTC explicitly; server logs are UTC.
    return dt.strftime("%Y-%m-%d %H:%M:%S UTC")

def _level(record):
    lvl = str(record.get("level") or record.get("severity") or "INFO").upper()
    return lvl if lvl in LEVEL_WEIGHT else "INFO"

def _normalize_nginx(obj):
    # nginx trace log format (pishkan_trace): {"source":"nginx","time":"...","request":"...","ray":"...","group":"...","method":"...","status":200,"seconds":"...","upstream_status":"...","upstream_seconds":"..."}
    if obj.get("source") != "nginx":
        return None
    status = obj.get("status")
    try:
        status_n = int(status)
    except Exception:
        status_n = 0
    if status_n >= 500:
        level = "ERROR"
        result = "failure"
    elif status_n >= 400:
        level = "WARNING"
        result = "failure"
    else:
        level = "INFO"
        result = "success"
    msg = f"nginx {obj.get('method','-')} group={obj.get('group','-')} status={status} upstream={obj.get('upstream_status','-')}"
    details = {
        "status": status_n,
        "group": obj.get("group"),
        "method": obj.get("method"),
        "upstreamStatus": obj.get("upstream_status"),
        "upstreamSeconds": obj.get("upstream_seconds"),
        "ray": obj.get("ray"),
        "seconds": obj.get("seconds"),
    }
    dur = None
    try:
        dur = int(float(str(obj.get("seconds") or "0")) * 1000)
    except Exception:
        dur = None
    return {
        "ts": obj.get("time"),
        "tz": "UTC",
        "level": level,
        "category": "network",
        "action": "nginx.access",
        "result": result,
        "message": msg,
        "errorCode": None,
        "service": "nginx",
        "module": "nginx",
        "source": "nginx",
        "requestId": obj.get("request"),
        "correlationId": obj.get("request"),
        "actorName": None,
        "ip": None,
        "entityType": None,
        "entityId": None,
        "transactionId": None,
        "durationMs": dur,
        "details": details,
    }

def _normalize_journal_line(line):
    # Handle journalctl -o short-iso / short / cat lines; keep as plain text event.
    # Also handle JSON output from journalctl -o json.
    line = line.rstrip("\n")
    if not line:
        return None
    # Try JSON (journalctl -o json)
    if line.startswith("{"):
        try:
            obj = json.loads(line)
        except Exception:
            obj = None
        if isinstance(obj, dict) and ("__REALTIME_TIMESTAMP" in obj or "MESSAGE" in obj):
            msg = str(obj.get("MESSAGE") or "")
            ts = None
            rts = obj.get("__REALTIME_TIMESTAMP")
            if rts:
                try:
                    ts = _dt.datetime.utcfromtimestamp(int(rts) / 1_000_000).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
                except Exception:
                    ts = None
            unit = str(obj.get("_SYSTEMD_UNIT") or obj.get("SYSLOG_IDENTIFIER") or "journal")
            lvl = "INFO"
            lower = msg.lower()
            if "error" in lower or "failed" in lower or "critical" in lower:
                lvl = "ERROR"
            elif "warn" in lower:
                lvl = "WARNING"
            service = "pishkan-api" if "pishkan" in unit else ("nginx" if "nginx" in unit else unit)
            cat = "server" if service == "pishkan-api" else ("network" if service == "nginx" else "server")
            # Try to parse embedded trace JSON-ish line from our logger
            m = re.search(r"\[trace\]\s+(.*)$", msg)
            if m:
                # parse key=value pairs
                pairs = dict(re.findall(r"(\w+)=([^\s]+)", m.group(1)))
                if pairs.get("action"):
                    return {
                        "ts": ts, "tz": "UTC",
                        "level": pairs.get("level", lvl),
                        "category": pairs.get("group", cat),
                        "action": pairs.get("action"),
                        "result": pairs.get("result", "success"),
                        "message": msg,
                        "errorCode": None if pairs.get("code") in (None, "-") else pairs.get("code"),
                        "service": service,
                        "module": pairs.get("group", cat),
                        "source": "journal",
                        "requestId": None if pairs.get("request") in (None, "-") else pairs.get("request"),
                        "correlationId": None if pairs.get("request") in (None, "-") else pairs.get("request"),
                        "actorName": None,
                        "ip": None, "entityType": None,
                        "entityId": None if pairs.get("entity") in (None, "-") else pairs.get("entity"),
                        "transactionId": None,
                        "durationMs": None if pairs.get("ms") in (None, "-") else _safe_int(pairs.get("ms")),
                        "details": pairs,
                    }
            return {
                "ts": ts, "tz": "UTC", "level": lvl, "category": cat, "action": "journal.line",
                "result": "failure" if lvl in ("ERROR","CRITICAL") else "success",
                "message": msg[:2000], "errorCode": None, "service": service, "module": service,
                "source": "journal", "requestId": None, "correlationId": None, "actorName": None,
                "ip": None, "entityType": None, "entityId": None, "transactionId": None,
                "durationMs": None, "details": {"unit": unit},
            }
    # short-iso like: 2026-12-10T14:06:11+0000 host app[pid]: msg
    m = re.match(r"^(\d{4}-\d{2}-\d{2}T[^\s]+)\s+\S+\s+(\S+?)(?:\[\d+\])?:\s?(.*)$", line)
    if m:
        ts_raw, unit, msg = m.groups()
        unit_l = unit.lower()
        service = "pishkan-api" if "pishkan" in unit_l else ("nginx" if "nginx" in unit_l else unit)
        lower = msg.lower()
        lvl = "ERROR" if ("error" in lower or "failed" in lower or "critical" in lower) else ("WARNING" if "warn" in lower else "INFO")
        cat = "server" if service == "pishkan-api" else ("network" if service == "nginx" else "server")
        tm = re.search(r"\[trace\]\s+(.*)$", msg)
        if tm:
            pairs = dict(re.findall(r"(\w+)=([^\s]+)", tm.group(1)))
            if pairs.get("action"):
                return {
                    "ts": ts_raw, "tz": "UTC", "level": pairs.get("level", lvl), "category": pairs.get("group", cat),
                    "action": pairs.get("action"), "result": pairs.get("result", "success"), "message": msg,
                    "errorCode": None if pairs.get("code") in (None, "-") else pairs.get("code"),
                    "service": service, "module": pairs.get("group", cat), "source": "journal",
                    "requestId": None if pairs.get("request") in (None, "-") else pairs.get("request"),
                    "correlationId": None if pairs.get("request") in (None, "-") else pairs.get("request"),
                    "actorName": None, "ip": None, "entityType": None,
                    "entityId": None if pairs.get("entity") in (None, "-") else pairs.get("entity"),
                    "transactionId": None, "durationMs": None if pairs.get("ms") in (None, "-") else _safe_int(pairs.get("ms")),
                    "details": pairs,
                }
        return {
            "ts": ts_raw, "tz": "UTC", "level": lvl, "category": cat, "action": "journal.line",
            "result": "failure" if lvl in ("ERROR","CRITICAL") else "success",
            "message": msg[:2000], "errorCode": None, "service": service, "module": service,
            "source": "journal", "requestId": None, "correlationId": None, "actorName": None,
            "ip": None, "entityType": None, "entityId": None, "transactionId": None,
            "durationMs": None, "details": {"unit": unit},
        }
    # fallback plain line
    return {
        "ts": None, "tz": "UTC", "level": "INFO", "category": "server", "action": "log.line",
        "result": "success", "message": line[:2000], "errorCode": None, "service": "unknown",
        "module": "unknown", "source": "text", "requestId": None, "correlationId": None,
        "actorName": None, "ip": None, "entityType": None, "entityId": None,
        "transactionId": None, "durationMs": None, "details": None,
    }

def _safe_int(v):
    try:
        return int(v)
    except Exception:
        return None

def normalize_record(obj, source_hint=None):
    if not isinstance(obj, dict):
        return None
    if obj.get("source") == "nginx" and "group" in obj:
        n = _normalize_nginx(obj)
        if n:
            return n
    # Our API JSONL format
    if "ts" in obj and "action" in obj and "level" in obj:
        obj.setdefault("service", obj.get("service") or obj.get("source") or "pishkan-api")
        obj.setdefault("module", obj.get("module") or obj.get("category") or "api")
        return obj
    # journalctl -o json line
    if "__REALTIME_TIMESTAMP" in obj or ("MESSAGE" in obj and "SYSLOG_IDENTIFIER" in obj):
        return _normalize_journal_line(json.dumps(obj, ensure_ascii=False))
    return obj

def match_record(r, args):
    if args.level:
        allowed = {x.strip().upper() for x in args.level.split(',') if x.strip()}
        if _level(r) not in allowed:
            return False
    if args.service:
        needle = args.service.lower()
        hay = " ".join(str(r.get(k) or "") for k in ("service","module","category","source")).lower()
        if needle not in hay:
            return False
    if args.action:
        if args.action.lower() not in str(r.get("action") or "").lower():
            return False
    if args.request_id:
        rid = args.request_id.lower()
        if rid not in str(r.get("requestId") or "").lower():
            return False
    if args.correlation_id:
        cid = args.correlation_id.lower()
        if cid not in str(r.get("correlationId") or "").lower():
            return False
    if args.search:
        needle = args.search.lower()
        hay = " ".join(str(r.get(k) or "") for k in ("message","action","errorCode","requestId","correlationId","entityId","transactionId","service","module","category","actorName","result"))
        if needle not in hay:
            # also search details keys shallowly
            details = r.get("details")
            if isinstance(details, dict):
                hay2 = " ".join(f"{k}={v}" for k, v in list(details.items())[:30]).lower()
                if needle not in hay2:
                    return False
            else:
                return False
    return True

def format_record(r, color=True):
    lvl = _level(r)
    c = LEVEL_COLOR.get(lvl, "") if color else ""
    rs = RESET if color else ""
    dim = DIM if color else ""
    bold = BOLD if color else ""
    ts = _fmt_ts(r.get("ts"))
    svc = str(r.get("service") or r.get("source") or "api")
    mod = str(r.get("module") or r.get("category") or "-")
    action = str(r.get("action") or "-")
    result = str(r.get("result") or "-")
    rid = str(r.get("requestId") or "-")
    cid = str(r.get("correlationId") or "-")
    dur = r.get("durationMs")
    dur_s = f" {dur}ms" if isinstance(dur, (int, float)) and dur >= 0 else ""
    msg = str(r.get("message") or "")
    err = r.get("errorCode")
    err_s = f" code={err}" if err else ""
    actor = r.get("actorName")
    actor_s = f" actor={actor}" if actor else ""
    entity = r.get("entityId")
    entity_s = f" entity={entity}" if entity else ""
    # Color the whole line lightly for severe levels
    head = f"{ts} {c}{lvl:<9}{rs} {bold}{svc}{rs}/{mod} {action} result={result}{dur_s}{err_s}"
    tail = f" req={rid} corr={cid}{actor_s}{entity_s}"
    line = f"{head}{dim}{tail}{rs}"
    if msg:
        line += f"\n  {c if lvl in ('ERROR','CRITICAL','ALERT','EMERGENCY','SECURITY','WARNING') else dim}↳ {msg}{rs}"
    # Show a compact cause/location hint for failures
    if result in ("failure","denied","partial"):
        details = r.get("details")
        if isinstance(details, dict):
            hint_keys = ["stage","reason","route","routeMatch","status","error","code","host","port","signal","method","path"]
            hints = []
            for k in hint_keys:
                v = details.get(k)
                if v is None or v == "" or v == "-":
                    continue
                if k in ("error","message") and len(str(v)) > 160:
                    v = str(v)[:160] + "…"
                hints.append(f"{k}={v}")
            if hints:
                line += f"\n  {dim}# {' '.join(hints[:8])}{rs}"
    return line

class PauseController:
    def __init__(self):
        self.paused = False
        self.quit = False
        self.tty = None
        self.fd = None
        self.old_settings = None
        if sys.stdin.isatty():
            self.fd = sys.stdin.fileno()
        else:
            try:
                self.tty = open('/dev/tty', 'r')
                self.fd = self.tty.fileno()
            except Exception:
                self.fd = None
        self.enabled = self.fd is not None and os.isatty(self.fd)

    def __enter__(self):
        if self.enabled:
            try:
                import termios, tty
                self.old_settings = termios.tcgetattr(self.fd)
                tty.setcbreak(self.fd)
            except Exception:
                self.enabled = False
                self.old_settings = None
        return self

    def __exit__(self, exc_type, exc, tb):
        self.restore()

    def restore(self):
        if self.old_settings is not None:
            try:
                import termios
                termios.tcsetattr(self.fd, termios.TCSADRAIN, self.old_settings)
            except Exception:
                pass
            self.old_settings = None
        if self.tty:
            try:
                self.tty.close()
            except Exception:
                pass
            self.tty = None

    def poll(self):
        if not self.enabled or self.fd is None:
            return
        try:
            r, _, _ = select.select([self.fd], [], [], 0)
            if not r:
                return
            ch = os.read(self.fd, 1)
            if not ch:
                return
            if ch in (b'q', b'Q', b'\x03'):
                self.quit = True
            elif ch in (b' ', b'p', b'P'):
                self.paused = not self.paused
            elif ch in (b'\r', b'\n', b'r', b'R'):
                self.paused = False
        except Exception:
            return

    def wait_if_paused(self):
        while self.paused and not self.quit:
            self.poll()
            if self.quit:
                return
            time.sleep(0.1)

def iter_jsonl_file(path, follow=False, since_epoch=None):
    # Read existing lines, then optionally follow.
    try:
        f = open(path, 'r', encoding='utf-8', errors='replace')
    except Exception:
        return
    with f:
        # seek optimization for "since" by scanning from end not trivial; just read lines
        for line in f:
            line = line.rstrip('\n')
            if not line:
                continue
            yield line
        if not follow:
            return
        # follow
        while True:
            where = f.tell()
            line = f.readline()
            if not line:
                time.sleep(0.3)
                try:
                    if os.stat(path).st_ino != os.fstat(f.fileno()).st_ino:
                        # rotated/replaced; reopen
                        return
                except Exception:
                    pass
                f.seek(where)
                continue
            yield line.rstrip('\n')

def load_archive_lines(day, log_dir):
    path = os.path.join(log_dir, f"api-{day}.jsonl")
    if not os.path.exists(path):
        return []
    out = []
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as f:
            for line in f:
                line = line.rstrip('\n')
                if line:
                    out.append(line)
    except Exception:
        return out
    return out

def _line_ts(line):
    m = re.search(r'"ts":"([^"]+)"', line)
    if m:
        return _parse_ts(m.group(1))
    m = re.search(r'"time":"([^"]+)"', line)
    if m:
        return _parse_ts(m.group(1))
    return None

def collect_since_lines(log_dir, since_hours, extra_files=None):
    now = _dt.datetime.utcnow()
    since = now - _dt.timedelta(hours=since_hours)
    days = set()
    cur = since.date()
    end = now.date()
    while cur <= end:
        days.add(cur.strftime('%Y-%m-%d'))
        cur += _dt.timedelta(days=1)
    items = []
    for day in sorted(days):
        for line in load_archive_lines(day, log_dir):
            dt = _line_ts(line)
            if dt and dt < since:
                continue
            items.append((dt or _dt.datetime.min, line))
    for path in (extra_files or []):
        try:
            with open(path, 'r', encoding='utf-8', errors='replace') as f:
                for line in f:
                    line = line.rstrip('\n')
                    if not line:
                        continue
                    dt = _line_ts(line)
                    if dt and dt < since:
                        continue
                    items.append((dt or _dt.datetime.min, line))
        except Exception:
            pass
    items.sort(key=lambda x: x[0])
    return [line for _, line in items]


def parse_line(line, source_hint=None):
    line = line.strip()
    if not line:
        return None
    if line.startswith('{'):
        try:
            obj = json.loads(line)
        except Exception:
            obj = None
        if isinstance(obj, dict):
            return normalize_record(obj, source_hint)
    return _normalize_journal_line(line)

def emit(record, args, color, counters):
    if not record or not match_record(record, args):
        return False
    counters['shown'] += 1
    lvl = _level(record)
    counters['by_level'][lvl] = counters['by_level'].get(lvl, 0) + 1
    print(format_record(record, color=color))
    return True

def run_archive(args):
    log_dir = args.log_dir
    day = args.archive
    path = os.path.join(log_dir, f"api-{day}.jsonl")
    color = _use_color(args.no_color)
    counters = {'shown': 0, 'by_level': {}}
    if not os.path.exists(path):
        print(f"No archive file for {day}: {path}", file=sys.stderr)
        return 2
    print(f"{DIM if color else ''}=== Daily Log Archive: {day} ==={RESET if color else ''}")
    print(f"{DIM if color else ''}File: {path}{RESET if color else ''}")
    lines = load_archive_lines(day, log_dir)
    total = 0
    for line in lines:
        rec = parse_line(line)
        if not rec:
            continue
        total += 1
        emit(rec, args, color, counters)
        if args.max_lines and counters['shown'] >= args.max_lines:
            print(f"... truncated after {args.max_lines} matching lines")
            break
    print(f"{DIM if color else ''}--- end of archive ({counters['shown']} shown / {total} lines) ---{RESET if color else ''}")
    return 0

def _open_follow(path):
    try:
        f = open(path, 'r', encoding='utf-8', errors='replace')
        f.seek(0, os.SEEK_END)
        return f
    except Exception:
        return None

def run_live(args):
    log_dir = args.log_dir
    since_hours = args.since_hours
    color = _use_color(args.no_color)
    counters = {'shown': 0, 'by_level': {}}
    extra = []
    if args.nginx_trace:
        extra.append(args.nginx_trace)
    if args.also_file:
        extra.extend([p for p in args.also_file if p])
    print(f"{DIM if color else ''}=== Live Logs (last {since_hours}h history, then follow) ==={RESET if color else ''}")
    print(f"{DIM if color else ''}Source: {log_dir}/api-YYYY-MM-DD.jsonl (API structured) {('+ ' + args.nginx_trace + ' (nginx)') if args.nginx_trace and os.path.exists(args.nginx_trace) else ''}{RESET if color else ''}")
    print(f"{DIM if color else ''}Keys: space/p pause, r/enter resume, q/Ctrl+C quit{RESET if color else ''}")
    # history
    history = collect_since_lines(log_dir, since_hours, extra_files=extra)
    for line in history:
        rec = parse_line(line)
        if rec:
            emit(rec, args, color, counters)
    print(f"{DIM if color else ''}--- history complete ({counters['shown']} shown). following new events... ---{RESET if color else ''}")
    sys.stdout.flush()

    with PauseController() as ctl:
        current_day = None
        f_api = None
        f_nginx = _open_follow(args.nginx_trace) if args.nginx_trace else None
        while not ctl.quit:
            ctl.poll()
            if ctl.paused:
                ctl.wait_if_paused()
                if ctl.quit:
                    break
                print(f"{DIM if color else ''}--- resumed ---{RESET if color else ''}")
                sys.stdout.flush()
            day = _dt.datetime.utcnow().strftime('%Y-%m-%d')
            path = os.path.join(log_dir, f"api-{day}.jsonl")
            if day != current_day:
                if f_api:
                    try: f_api.close()
                    except Exception: pass
                current_day = day
                f_api = _open_follow(path)
            emitted = 0
            for fh_name, fh in (('api', f_api), ('nginx', f_nginx)):
                if not fh:
                    continue
                try:
                    where = fh.tell()
                    line = fh.readline()
                except Exception:
                    line = ''
                    where = None
                if not line:
                    if where is not None:
                        try: fh.seek(where)
                        except Exception: pass
                    continue
                rec = parse_line(line.rstrip('\n'))
                if rec:
                    emit(rec, args, color, counters)
                    emitted += 1
            # also try to reopen missing files occasionally
            if not f_api:
                f_api = _open_follow(os.path.join(log_dir, f"api-{_dt.datetime.utcnow().strftime('%Y-%m-%d')}.jsonl"))
            if args.nginx_trace and not f_nginx and os.path.exists(args.nginx_trace):
                f_nginx = _open_follow(args.nginx_trace)
            if emitted:
                sys.stdout.flush()
            else:
                time.sleep(0.3)
        ctl.restore()
        for fh in (f_api, f_nginx):
            if fh:
                try: fh.close()
                except Exception: pass
    print(f"{DIM if color else ''}--- live stopped ({counters['shown']} shown) ---{RESET if color else ''}")
    return 0

def run_stdin(args):
    color = _use_color(args.no_color)
    counters = {'shown': 0, 'by_level': {}}
    with PauseController() as ctl:
        for raw in sys.stdin:
            if ctl.quit:
                break
            ctl.poll()
            if ctl.paused:
                ctl.wait_if_paused()
                if ctl.quit:
                    break
            rec = parse_line(raw)
            if rec:
                emit(rec, args, color, counters)
                sys.stdout.flush()
    return 0

def main():
    p = argparse.ArgumentParser(description='Pishkan log viewer')
    p.add_argument('--archive', help='Day to show (YYYY-MM-DD)')
    p.add_argument('--live', action='store_true', help='Show history then follow current day')
    p.add_argument('--stdin', action='store_true', help='Read JSON lines from stdin')
    p.add_argument('--since-hours', type=int, default=2)
    p.add_argument('--log-dir', default=os.environ.get('PISHKAN_LOG_DIR', '/var/log/pishkan'))
    p.add_argument('--nginx-trace', default=os.environ.get('PISHKAN_NGINX_TRACE', '/var/log/nginx/pishkan.trace.log'))
    p.add_argument('--also-file', action='append', default=[])
    p.add_argument('--level', default='')
    p.add_argument('--service', default='')
    p.add_argument('--action', default='')
    p.add_argument('--search', default='')
    p.add_argument('--request-id', default='')
    p.add_argument('--correlation-id', default='')
    p.add_argument('--max-lines', type=int, default=0)
    p.add_argument('--no-color', action='store_true')
    args = p.parse_args()

    # normalize empty strings
    for k in ('level','service','action','search','request_id','correlation_id'):
        v = getattr(args, k)
        if isinstance(v, str):
            setattr(args, k, v.strip())

    if args.archive:
        return run_archive(args)
    if args.live:
        return run_live(args)
    if args.stdin:
        return run_stdin(args)
    p.error('one of --archive, --live, or --stdin is required')

if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print()
        sys.exit(130)
