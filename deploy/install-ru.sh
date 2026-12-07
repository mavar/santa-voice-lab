#!/usr/bin/env bash
set -euo pipefail

release="${1:?release required}"
[[ "$release" =~ ^[a-zA-Z0-9._-]+$ && "$release" != "." && "$release" != ".." ]]
root=/opt/santa-web-v2
state=/var/lib/santa-web-v2
config=/etc/santa-web-v2
host=santa.185-28-173-84.sslip.io
site=/etc/nginx/sites-available/santa-voice
snippet=/etc/nginx/snippets/santa-web-v2.conf
old="$(readlink "$root/current" 2>/dev/null || true)"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

getent passwd santa-web-v2 >/dev/null || useradd --system --home-dir "$state" --shell /usr/sbin/nologin santa-web-v2
install -d -m 0755 "$root/releases"
install -d -o santa-web-v2 -g santa-web-v2 -m 0700 "$state"
install -d -m 0700 "$config" "$config/backups"
install -d -m 0755 "$root/releases/$release"
tar -xzf "$root/$release.tgz" -C "$root/releases/$release"
test -f "$root/releases/$release/out/index.html"
test -f "$root/releases/$release/out/ded-moroz.webp"
python3 -m venv "$root/venv"
"$root/venv/bin/pip" install --disable-pip-version-check --timeout 15 --retries 1 -r "$root/releases/$release/requirements.txt"
if [ ! -f "$config/service.env" ]; then
    umask 077
    python3 - "$config/service.env" <<'PY'
import secrets
import sys
from pathlib import Path
p = Path(sys.argv[1])
p.write_text("SANTA_ORIGIN=https://santa.185-28-173-84.sslip.io\n"
             "SANTA_PORT=18766\nSANTA_JOURNAL=/var/lib/santa-web-v2/calls.sqlite\n"
             "SANTA_KEY_PATH=/var/lib/santa-web-v2/fish-key\n"
             f"SANTA_CALL_CODE={secrets.token_urlsafe(16)}\n"
             f"SANTA_ADMIN_CODE={secrets.token_urlsafe(28)}\n")
PY
    umask 022
fi

cat > /etc/systemd/system/santa-web-v2.service <<'UNIT'
[Unit]
Description=Santa Voice Lab web v2
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=santa-web-v2
Group=santa-web-v2
WorkingDirectory=/opt/santa-web-v2/current
EnvironmentFile=/etc/santa-web-v2/service.env
Environment=PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
ExecStart=/opt/santa-web-v2/venv/bin/python app.py --no-browser
Restart=on-failure
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/santa-web-v2

[Install]
WantedBy=multi-user.target
UNIT

ln -sfn "$root/releases/$release" "$root/current"
systemctl daemon-reload
systemctl enable santa-web-v2.service
systemctl restart santa-web-v2.service
for _ in $(seq 1 24); do
    if curl -fsS --max-time 2 http://127.0.0.1:18766/status >/dev/null; then break; fi
    sleep 1
done
if ! curl -fsS --max-time 3 http://127.0.0.1:18766/status >/dev/null; then
    if [ -n "$old" ]; then
        ln -sfn "$old" "$root/current"
        systemctl restart santa-web-v2.service
    fi
    exit 1
fi

cat > "$snippet" <<'NGINX'
location = /v2 { return 308 /v2/; }
location ^~ /v2/ {
    proxy_pass http://127.0.0.1:18766/;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_read_timeout 25s;
    add_header Strict-Transport-Security "max-age=86400" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header Permissions-Policy "microphone=(self)" always;
}
NGINX
if ! grep -Fq "include $snippet;" "$site"; then
    cp -a "$site" "$config/backups/santa-voice.$stamp"
    python3 - "$site" "$snippet" <<'PY'
import sys
from pathlib import Path
p = Path(sys.argv[1])
data = p.read_bytes()
needle = b"    location = /phone/live {"
assert data.count(needle) == 1
p.write_bytes(data.replace(needle, ("    include " + sys.argv[2] + ";\n\n").encode() + needle))
PY
    if ! nginx -t; then
        cp -a "$config/backups/santa-voice.$stamp" "$site"
        exit 1
    fi
    systemctl reload nginx
fi
printf 'Old version: '
old_status="$(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' "https://$host/")"
printf '%s\n' "$old_status"
[[ "$old_status" == 200 || "$old_status" == 401 ]]
printf 'New version: '
curl -fsS --max-time 8 -o /dev/null -w '%{http_code}\n' "https://$host/v2/"
systemctl is-active santa-voice.service santa-web-v2.service
