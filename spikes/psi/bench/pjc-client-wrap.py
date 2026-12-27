"""Run the private-join-and-compute client, timestamp its phase markers and
emit one JSON result line. stunnel's closing log gives the bytes on the wire."""
import json, os, re, subprocess, sys, time

n, overlap, expected = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
modulus = sys.argv[4]
cmd = [
    "client", "--client_data_file=/data/pjc-client.csv",
    "--port=127.0.0.1:10501", f"--paillier_modulus_size={modulus}",
]
t0 = time.monotonic()
marks, lines = {}, []
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
for line in proc.stdout:
    lines.append(line.rstrip())
    t = round((time.monotonic() - t0) * 1000, 1)
    for key, needle in (
        ("keygen_start", "Generating keys"),
        ("protocol_start", "Starting the protocol"),
        ("got_server_set", "Received encrypted set from the server"),
        ("got_sum", "Received response from the server"),
    ):
        if needle in line and key not in marks:
            marks[key] = t
rc = proc.wait()
total_ms = round((time.monotonic() - t0) * 1000, 1)
out = "\n".join(lines)

def num(pat, cast=int):
    m = re.search(pat, out, re.I)
    return cast(m.group(1).replace(",", "")) if m else None

tunnel = os.environ.get("STUNNEL_LOG", "")
tls_bytes = sock_bytes = None
if tunnel and os.path.exists(tunnel):
    m = re.search(r"Connection closed: (\d+) byte\(s\) sent to TLS, (\d+) byte\(s\) sent to socket",
                  open(tunnel, errors="replace").read())
    if m:
        tls_bytes, sock_bytes = int(m.group(1)), int(m.group(2))

print(json.dumps({
    "library": "private-join-and-compute@1727ca6",
    "n": n,
    "overlap": overlap,
    "expected_intersection": expected,
    "paillier_modulus_bits": int(modulus),
    "exit_code": rc,
    # "Client: The intersection size is N and the intersection-sum is M"
    "intersection_size": num(r"intersection size is\s+(\d[\d,]*)"),
    "intersection_sum": num(r"intersection-sum is\s+(\d[\d,]*)"),
    "keygen_ms": None if "keygen_start" not in marks or "protocol_start" not in marks
                 else round(marks["protocol_start"] - marks["keygen_start"], 1),
    "server_round_one_ms": None if "protocol_start" not in marks or "got_server_set" not in marks
                 else round(marks["got_server_set"] - marks["protocol_start"], 1),
    "rounds_two_three_ms": None if "got_server_set" not in marks or "got_sum" not in marks
                 else round(marks["got_sum"] - marks["got_server_set"], 1),
    "total_ms": total_ms,
    "bytes_client_to_server": tls_bytes,
    "bytes_server_to_client": sock_bytes,
    "host_loadavg_1m": float(open("/proc/loadavg").read().split()[0]),
    "error": None if rc == 0 else out[-600:],
}))
