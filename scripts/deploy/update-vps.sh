#!/usr/bin/env bash
set -euo pipefail
fail() { echo "$*" >&2; exit 2; }
[[ $EUID == 0 && $# == 1 ]] || fail 'Usage: sudo bash update-vps.sh RELEASE_DIRECTORY'
release=$(realpath "$1")
app=/opt/city-runner
config=/etc/city-runner/backend.env
[[ -f $app/RELEASE_COMMIT && -f $config && -x $app/.venv/bin/python ]] || fail 'Install City Runner first.'
[[ -f $release/backend/requirements.txt && -f $release/services/analytics/identity.py && -f $release/apps/web/dist/index.html && -f $release/RELEASE_COMMIT ]] || fail 'Release archive is incomplete.'
grep -qE '^[0-9a-f]{40}$' "$release/RELEASE_COMMIT" || fail 'Release commit is invalid.'
google_id=$(sed -n 's/^GOOGLE_CLIENT_IDS="\([A-Za-z0-9-]*\.apps\.googleusercontent\.com\)"$/\1/p' "$config")
if [[ -z $google_id ]] || ! grep -RFq -- "$google_id" "$release/apps/web/dist/assets"; then
  fail 'Build the browser with the installed Google client ID.'
fi
exec 9>/run/lock/city-runner-deploy.lock
flock -n 9 || fail 'Another deployment is in progress.'

# Keep private storage and the current deletion journal outside the release directories.
systemctl stop caddy city-runner-api city-runner-worker
rsync -a --delete --chown=root:root --chmod=a+rX "$release/backend/" "$app/backend/"
rsync -a --delete --chown=root:root --chmod=a+rX "$release/services/" "$app/services/"
rsync -a --delete --chown=root:root --chmod=a+rX "$release/apps/web/dist/" "$app/apps/web/dist/"
"$app/.venv/bin/pip" install -r "$app/backend/requirements.txt"
systemd-run --wait --pipe --collect --uid=cityrunner --gid=cityrunner \
  --property="EnvironmentFile=$config" --working-directory="$app" \
  "$app/.venv/bin/python" -m alembic -c backend/alembic.ini upgrade head
systemctl start city-runner-api city-runner-worker
for attempt in {1..60}; do
  if [[ $(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:8000/api/me) == 401 ]]; then
    break
  fi
  [[ $attempt != 60 ]] || fail 'API did not become ready; inspect the service journal.'
  sleep 2
done
systemctl is-active --quiet city-runner-api
systemctl is-active --quiet city-runner-worker
systemctl start caddy
cp "$release/RELEASE_COMMIT" "$app/RELEASE_COMMIT"
echo "Deployed $(cat "$app/RELEASE_COMMIT")"
