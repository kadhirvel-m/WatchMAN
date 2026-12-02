#!/usr/bin/env bash
# Generate infra/compose/.env for local development with fresh random secrets.
# Never commit the generated file (it is git-ignored). Re-run with --force to rotate.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=.env
if [[ -f "$OUT" && "${1:-}" != "--force" ]]; then
  echo "$OUT exists (use --force to regenerate)"; exit 0
fi
umask 077
python3 - "$OUT" <<'PY'
import base64, hashlib, hmac, json, secrets, sys, time

def rnd(n=32):
    return secrets.token_urlsafe(n)[:n]

def jwt(secret, role):
    b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()
    now = int(time.time())
    header = b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = b64(json.dumps({"role": role, "iss": "supabase-local", "iat": now, "exp": now + 5 * 365 * 86400}).encode())
    sig = b64(hmac.new(secret.encode(), f"{header}.{payload}".encode(), hashlib.sha256).digest())
    return f"{header}.{payload}.{sig}"

jwt_secret = rnd(48)
template = open(".env.example").read()
values = {
    "POSTGRES_PASSWORD": rnd(),
    "JWT_SECRET": jwt_secret,
    "ANON_KEY": jwt(jwt_secret, "anon"),
    "SERVICE_ROLE_KEY": jwt(jwt_secret, "service_role"),
    "SECRET_KEY_BASE": rnd(64),
    "REALTIME_DB_ENC_KEY": rnd(16),
    "DASHBOARD_PASSWORD": rnd(20),
    "GRAFANA_ADMIN_PASSWORD": rnd(20),
    "MINIO_ROOT_PASSWORD": rnd(),
    "NATS_SYS_PASSWORD": rnd(),
    "NATS_ADMIN_PASSWORD": rnd(),
    "NATS_GATEWAY_PASSWORD": rnd(),
    "NATS_NOTIFIER_PASSWORD": rnd(),
    "NATS_STREAM_GATEWAY_PASSWORD": rnd(),
    "NATS_VISION_WORKER_PASSWORD": rnd(),
    "NATS_AI_BRAIN_PASSWORD": rnd(),
    "NATS_OPS_PASSWORD": rnd(),
    "WM_INTERNAL_API_TOKEN": rnd(48),
    "WM_MEDIA_FETCH_TOKEN": rnd(48),
    "WM_ADMIN_API_TOKEN": rnd(48),
    "WM_API_KEY_PEPPER": rnd(48),
    "WM_EVIDENCE_SIGNING_KEY": rnd(48),
    "WM_SECRETS_KEK": rnd(48),
    "WM_FACE_TEMPLATE_KEYS": json.dumps({"dev1": base64.b64encode(secrets.token_bytes(32)).decode()}, separators=(",", ":")),
    "WM_METRICS_PASSWORD": rnd(),
    "DVR_PASSWORD": rnd(12),
}
lines = []
for line in template.splitlines():
    key = line.split("=", 1)[0]
    if key in values and line.startswith(key + "="):
        line = f"{key}={values[key]}"
    lines.append(line)
open(sys.argv[1], "w").write("\n".join(lines) + "\n")
PY
echo "wrote $(pwd)/$OUT (mode 600)"
