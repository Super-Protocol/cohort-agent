"""Turn one APSI receiver_cli log into a JSON result line."""
import json, re, sys

label, sn, rn, params, rep, expected, log_path, sender_log_path = sys.argv[1:9]
text = open(log_path, errors="replace").read()
sender_text = open(sender_log_path, errors="replace").read() if sender_log_path != "-" else ""

TS = re.compile(r"^INFO\s+(\d\d):(\d\d):(\d\d):(\d\d\d):", re.M)

def stamp(marker):
    for line in text.splitlines():
        if marker in line:
            m = TS.match(line)
            if m:
                h, mi, s, ms = (int(x) for x in m.groups())
                return ((h * 60 + mi) * 60 + s) * 1000 + ms
    return None

def span(a, b):
    ta, tb = stamp(a), stamp(b)
    return None if ta is None or tb is None else tb - ta

def kb(direction):
    m = re.search(rf"Communication {re.escape(direction)}: ([\d.]+) (KB|MB)", text)
    if not m:
        return None
    v = float(m.group(1))
    return round(v * (1024 if m.group(2) == "MB" else 1), 1)

def dur(name, src):
    m = re.search(rf"{re.escape(name)}\s*:\s*\d+ instances\. Duration:\s*(\d+)ms", src)
    return int(m.group(1)) if m else None

matches = re.search(r"Found (\d+) matches", text)
matches = int(matches.group(1)) if matches else None
expected = int(expected)

print(json.dumps({
    "library": "apsi-2.0.0",
    "label": label,
    "sender_set": int(sn),
    "receiver_set": int(rn),
    "params": params,
    "rep": int(rep),
    "matches": matches,
    "expected_intersection": expected,
    "correct": None if matches is None else matches == expected,
    # Online query only: parameter request through writing the result.
    "online_ms": span("Sending parameter request", "Wrote output to"),
    "oprf_ms": span("Sending OPRF request", "Received OPRF response"),
    "query_ms": span("Sending APSI query", "Received APSI query response"),
    "receiver_create_query_ms": dur("Receiver::create_query ", text),
    "sender_run_query_ms": dur("Sender::RunQuery", sender_text),
    "kb_receiver_to_sender": kb("R->S"),
    "kb_sender_to_receiver": kb("S->R"),
    "kb_total": kb("total"),
    "host_loadavg_1m": float(open("/proc/loadavg").read().split()[0]),
}))
