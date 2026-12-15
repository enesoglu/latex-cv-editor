#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:8094}"

echo "Checking /livez and /healthz on ${BASE_URL}..."
curl -fsS "${BASE_URL}/livez" | grep -q '"status":"ok"'
curl -fsS "${BASE_URL}/healthz" | grep -q '"status":"ok"'

python3 - "${BASE_URL}" <<'PY'
import json
import sys
import urllib.request
import uuid

base = sys.argv[1].rstrip("/")

with urllib.request.urlopen(f"{base}/api/templates", timeout=15) as r:
    templates = json.loads(r.read().decode("utf-8"))

if not templates:
    raise SystemExit("No templates returned by /api/templates")

def compile_template(tpl, engine, ip_suffix):
    boundary = f"----cvBoundary{uuid.uuid4().hex}"
    manifest = json.dumps({
        "engine": engine,
        "mainFile": tpl["mainFile"],
        "paths": [f["path"] for f in tpl["files"]],
    })
    parts = []
    parts.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="manifest"\r\n\r\n'
        f"{manifest}\r\n".encode("utf-8")
    )
    for f in tpl["files"]:
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="files"; filename="{f["path"]}"\r\n'
            f"Content-Type: text/plain; charset=utf-8\r\n\r\n".encode("utf-8")
            + f["content"].encode("utf-8")
            + b"\r\n"
        )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)

    req = urllib.request.Request(
        f"{base}/api/compile",
        data=body,
        method="POST",
        headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "X-CV-Client-IP": f"198.51.100.{ip_suffix}",
        },
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))

ip_idx = 10
for tpl in templates:
    engines = [tpl["defaultEngine"]]
    if tpl["id"] != "unicode-xelatex" and "xelatex" not in engines:
        engines.append("xelatex")

    for eng in engines:
        ip_idx += 1
        res = compile_template(tpl, eng, ip_idx)
        print(
            f"template={tpl['id']} engine={eng} ok={res['ok']} "
            f"durationMs={res['durationMs']} pages={res['pages']} "
            f"passes={res.get('passes')} peakRssKb={res.get('peakRssKb')} "
            f"pdfBytes={res.get('pdfBytes', 0)} exitReason={res.get('exitReason')}"
        )
        if not res["ok"]:
            print(res.get("fullLog", res.get("logTail", "")))
            raise SystemExit(f"Template {tpl['id']} failed on {eng}")
PY
