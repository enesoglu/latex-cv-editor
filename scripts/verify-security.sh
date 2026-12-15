#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:8094}"
COMPOSE_FILE="${2:-compose.yml}"

python3 - "${BASE_URL}" <<'PY'
import json
import sys
import urllib.request
import uuid

base = sys.argv[1].rstrip("/")

def post_tex(tex_src, engine="pdflatex", ip="198.51.100.201"):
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
    req = urllib.request.Request(
        f"{base}/api/compile",
        data=body,
        method="POST",
        headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "X-CV-Client-IP": ip,
        },
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))

# 1. \input{/etc/passwd} must be refused by openin_any=p
r1 = post_tex(r"""\documentclass{article}
\begin{document}
\input{/etc/passwd}
\end{document}
""", ip="198.51.100.201")
if r1["ok"] or "root:" in (r1.get("fullLog", "") + r1.get("logTail", "")):
    raise SystemExit(f"SECURITY FAIL: /etc/passwd input succeeded or leaked: {r1}")
print("PASS [1/6]: \\input{/etc/passwd} refused")

# 2. \openin outside job dir must be refused
r2 = post_tex(r"""\documentclass{article}
\begin{document}
\newread\myread
\openin\myread=/etc/hosts
\ifeof\myread BLOCKED \else LEAKED \fi
\closein\myread
\end{document}
""", ip="198.51.100.202")
if "LEAKED" in (r2.get("fullLog", "") + r2.get("logTail", "")) and r2["ok"]:
    raise SystemExit(f"SECURITY FAIL: \\openin /etc/hosts was readable: {r2}")
# Also check explicitly with a non-empty file read attempt via \read
r2b = post_tex(r"""\documentclass{article}
\begin{document}
\newread\f
\openin\f=/etc/passwd
\read\f to \line
\typeout{READLINE=\line}
\end{document}
""", ip="198.51.100.203")
if "root:" in (r2b.get("fullLog", "") + r2b.get("logTail", "")):
    raise SystemExit(f"SECURITY FAIL: \\openin read /etc/passwd: {r2b}")
print("PASS [2/6]: \\openin outside job dir refused")

# 3. \write18 must be disabled
r3 = post_tex(r"""\documentclass{article}
\begin{document}
\immediate\write18{echo PWNED_BY_SHELL > pwned.txt}
\InputIfFileExists{pwned.txt}{\typeout{RESULT=PWNED}}{\typeout{RESULT=BLOCKED}}
ok
\end{document}
""", ip="198.51.100.204")
log3 = r3.get("fullLog", "") + r3.get("logTail", "")
if not r3["ok"] or "RESULT=PWNED" in log3 or "runsystem(echo PWNED_BY_SHELL > pwned.txt)...disabled" not in log3:
    raise SystemExit(f"SECURITY FAIL: \\write18 check unexpected: {r3}")
print("PASS [3/6]: \\write18 disabled")

# 4. Infinite loop (\def\x{\x}\x) must be killed by timeout/CPU prlimit
r4 = post_tex(r"""\documentclass{article}
\begin{document}
\def\x{\x}\x
\end{document}
""", ip="198.51.100.205")
if r4["ok"] or r4["exitReason"] != "timeout":
    raise SystemExit(f"SECURITY FAIL: infinite loop did not hit timeout: {r4}")
print(f"PASS [4/6]: infinite loop terminated ({r4['exitReason']}, {r4['durationMs']}ms)")

# 5. Huge output loop must hit FSIZE (fsize_exceeded) without crashing worker
r5 = post_tex(r"""\documentclass{article}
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
""", ip="198.51.100.206")
if r5["ok"] or r5["exitReason"] != "fsize_exceeded":
    raise SystemExit(f"SECURITY FAIL: huge output loop did not hit fsize_exceeded: {r5}")
print(f"PASS [5/6]: huge output loop stopped ({r5['exitReason']}, {r5['durationMs']}ms)")
PY

# 6. Worker must have no internet egress (internal: true network)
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
echo "PASS [6/6]: worker has no internet egress (${EGRESS_OUT})"

# Verify /work is clean after jobs
LEFTOVER="$(docker compose -f "${COMPOSE_FILE}" exec -T worker ls -A /work || true)"
if [ -n "${LEFTOVER}" ]; then
  echo "WARNING: leftover files in /work: ${LEFTOVER}" >&2
  exit 1
fi
echo "PASS: /work tmpfs is completely clean"
