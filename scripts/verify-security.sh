#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:8094}"
COMPOSE_FILE="${2:-compose.yml}"

python3 - "${BASE_URL}" <<'PY'
import concurrent.futures
import json
import sys
import time
import urllib.error
import urllib.request
import uuid

base = sys.argv[1].rstrip("/")

def build_compile_req(tex_src, engine="pdflatex", ip="198.51.100.201"):
    boundary = f"----secBoundary{uuid.uuid4().hex}"
    manifest = json.dumps({
        "engine": engine,
        "mainFile": "main.tex",
        "paths": ["main.tex"],
    })
    body = b"".join([
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n{manifest}\r\n".encode("utf-8"),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"main.tex\"\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n".encode("utf-8"),
        tex_src.encode("utf-8"),
        f"\r\n--{boundary}--\r\n".encode("utf-8"),
    ])
    return urllib.request.Request(
        f"{base}/api/compile",
        data=body,
        method="POST",
        headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "X-CV-Client-IP": ip,
        },
    )

def post_tex(tex_src, engine="pdflatex", ip="198.51.100.201"):
    req = build_compile_req(tex_src, engine=engine, ip=ip)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))

# 0. Security headers check
for ep in ["/", "/privacy", "/livez"]:
    with urllib.request.urlopen(f"{base}{ep}", timeout=15) as r:
        hdrs = {k.lower(): v for k, v in r.headers.items()}
        csp = hdrs.get("content-security-policy", "")
        if "worker-src 'self' blob:" not in csp or "frame-ancestors 'none'" not in csp:
            raise SystemExit(f"SECURITY FAIL: missing CSP on {ep}: {csp}")
        if hdrs.get("x-content-type-options") != "nosniff" or hdrs.get("referrer-policy") != "no-referrer":
            raise SystemExit(f"SECURITY FAIL: missing security headers on {ep}: {hdrs}")
print("PASS [0/8]: security headers & CSP verified")

# 1. \input{/etc/passwd} must be refused by openin_any=p
_, r1 = post_tex(r"""\documentclass{article}
\begin{document}
\input{/etc/passwd}
\end{document}
""", ip="198.51.100.201")
if r1["ok"] or "root:" in (r1.get("fullLog", "") + r1.get("logTail", "")):
    raise SystemExit(f"SECURITY FAIL: /etc/passwd input succeeded or leaked: {r1}")
print("PASS [1/8]: \\input{/etc/passwd} refused")

# 2. \openin outside job dir must be refused
_, r2 = post_tex(r"""\documentclass{article}
\begin{document}
\newread\f
\openin\f=/etc/passwd
\read\f to \line
\typeout{READLINE=\line}
\end{document}
""", ip="198.51.100.202")
if "root:" in (r2.get("fullLog", "") + r2.get("logTail", "")):
    raise SystemExit(f"SECURITY FAIL: \\openin read /etc/passwd: {r2}")
print("PASS [2/8]: \\openin outside job dir refused")

# 3. \write18 must be disabled
_, r3 = post_tex(r"""\documentclass{article}
\begin{document}
\immediate\write18{echo PWNED_BY_SHELL > pwned.txt}
\InputIfFileExists{pwned.txt}{\typeout{RESULT=PWNED}}{\typeout{RESULT=BLOCKED}}
ok
\end{document}
""", ip="198.51.100.203")
log3 = r3.get("fullLog", "") + r3.get("logTail", "")
if not r3["ok"] or "RESULT=PWNED" in log3 or "runsystem(echo PWNED_BY_SHELL > pwned.txt)...disabled" not in log3:
    raise SystemExit(f"SECURITY FAIL: \\write18 check unexpected: {r3}")
print("PASS [3/8]: \\write18 disabled")

# 4. Infinite loop (\def\x{\x}\x) must hit cpu_limit (RLIMIT_CPU)
_, r4 = post_tex(r"""\documentclass{article}
\begin{document}
\def\x{\x}\x
\end{document}
""", ip="198.51.100.204")
if r4["ok"] or r4["exitReason"] != "cpu_limit" or r4.get("rlimitType") != "cpu":
    raise SystemExit(f"SECURITY FAIL: infinite loop did not report cpu_limit/cpu: {r4}")
print(f"PASS [4/8]: infinite loop killed by cpu_limit ({r4['durationMs']}ms, cpuMs={r4.get('cpuMs')})")

# 5. Huge output loop must hit FSIZE (fsize_exceeded) without crashing worker
_, r5 = post_tex(r"""\documentclass{article}
\begin{document}
\newwrite\bigout
\immediate\openout\bigout=big.txt
\def\chunk{ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789}
\def\bigchunk{\chunk\chunk\chunk\chunk\chunk\chunk\chunk\chunk\chunk\chunk}
\newcount\n
\n=0
\loop
  \advance\n by 1
  \immediate\write\bigout{\bigchunk\bigchunk\bigchunk\bigchunk\bigchunk}
  \ifnum\n<200000
\repeat
\immediate\closeout\bigout
\end{document}
""", ip="198.51.100.205")
if r5["ok"] or r5["exitReason"] != "fsize_exceeded" or r5.get("rlimitType") != "fsize":
    raise SystemExit(f"SECURITY FAIL: huge output loop did not hit fsize_exceeded: {r5}")
print(f"PASS [5/8]: huge output loop stopped ({r5['exitReason']}, {r5['durationMs']}ms)")

# 6. Slot-exhaustion DoS test:
#    Same IP fires 3 infinite loops concurrently -> only 1 runs (200 cpu_limit), 2 get 429;
#    meanwhile a second IP fires a valid compile and gets the second global slot (200 ok).
loop_tex = r"""\documentclass{article}
\begin{document}
\def\x{\x}\x
\end{document}
"""
ok_tex = r"""\documentclass{article}
\begin{document}
hello
\end{document}
"""
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    f_ip1 = [pool.submit(post_tex, loop_tex, "pdflatex", "198.51.100.210") for _ in range(3)]
    time.sleep(0.35)
    f_ip2 = pool.submit(post_tex, ok_tex, "pdflatex", "198.51.100.211")
    res_ip2_status, res_ip2_body = f_ip2.result(timeout=20)
    res_ip1 = [f.result(timeout=40) for f in f_ip1]

statuses_ip1 = sorted(code for code, _ in res_ip1)
if statuses_ip1 != [200, 429, 429]:
    raise SystemExit(f"SECURITY FAIL [6/8]: expected [200, 429, 429] for concurrent IP1, got {statuses_ip1}")
if res_ip2_status != 200 or not res_ip2_body.get("ok"):
    raise SystemExit(f"SECURITY FAIL [6/8]: second IP starved during IP1 infinite loop: {res_ip2_status} {res_ip2_body}")
print("PASS [6/8]: per-IP concurrency=1 blocked 2 concurrent DoS requests (429) while second IP succeeded (200)")
PY

# 7. Worker must have no internet egress (internal: true network)
EGRESS_OUT="$(docker compose -f "${COMPOSE_FILE}" exec -T worker perl <<'PERL' || true
use IO::Socket::INET;
my $s = IO::Socket::INET->new(PeerAddr => '1.1.1.1', PeerPort => 80, Proto => 'tcp', Timeout => 3);
if ($s) {
    print "CONNECTED\n";
    exit 0;
}
print "BLOCKED: $!\n";
exit 0;
PERL
)"
if ! printf '%s' "${EGRESS_OUT}" | grep -q '^BLOCKED:'; then
  echo "SECURITY FAIL: worker internet egress test did not report BLOCKED (${EGRESS_OUT})" >&2
  exit 1
fi
echo "PASS [7/8]: worker has no internet egress (${EGRESS_OUT})"

# 8. Request from worker on `jobs` subnet with forged X-CV-Client-IP must be rate-limited as worker's own IP
SPOOF_CODES="$(docker compose -f "${COMPOSE_FILE}" exec -T worker perl <<'PERL'
use IO::Socket::INET;
for my $i (1..4) {
    my $sock = IO::Socket::INET->new(PeerAddr => 'api', PeerPort => 8080, Proto => 'tcp', Timeout => 15)
        or die "connect api: $!";
    my $b = "----jobsSpoof$i";
    my $manifest = '{"engine":"pdflatex","mainFile":"main.tex","paths":["main.tex"]}';
    my $tex = "\\documentclass{article}\n\\begin{document}ok\\end{document}\n";
    my $body = "--$b\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n$manifest\r\n"
             . "--$b\r\nContent-Disposition: form-data; name=\"files\"; filename=\"main.tex\"\r\n\r\n$tex\r\n"
             . "--$b--\r\n";
    my $len = length($body);
    my $forged = "203.0.113." . (100 + $i);
    print $sock "POST /api/compile HTTP/1.1\r\n"
              . "Host: api:8080\r\n"
              . "Content-Type: multipart/form-data; boundary=$b\r\n"
              . "Content-Length: $len\r\n"
              . "X-CV-Client-IP: $forged\r\n"
              . "Connection: close\r\n\r\n"
              . $body;
    my $line = <$sock>;
    $line =~ m{HTTP/1\.[01]\s+(\d+)} or die "bad status line: $line";
    print "$1 ";
    close $sock;
}
print "\n";
PERL
)"
if [ "$(printf '%s' "${SPOOF_CODES}" | xargs)" != "200 200 200 429" ]; then
  echo "SECURITY FAIL [8/8]: forged X-CV-Client-IP from jobs peer returned: ${SPOOF_CODES}" >&2
  exit 1
fi
echo "PASS [8/8]: forged X-CV-Client-IP from jobs subnet ignored; rate-limited as worker IP (${SPOOF_CODES})"

# Verify /work is clean after jobs
LEFTOVER="$(docker compose -f "${COMPOSE_FILE}" exec -T worker ls -A /work || true)"
if [ -n "${LEFTOVER}" ]; then
  echo "WARNING: leftover files in /work: ${LEFTOVER}" >&2
  exit 1
fi
echo "PASS: /work tmpfs is completely clean"
