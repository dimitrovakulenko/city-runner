#!/usr/bin/env bash
set -euo pipefail
if [[ $# -lt 3 || ! $3 =~ ^/mnt/HC_Volume_[1-9][0-9]*$ ]]; then
  echo 'Usage: install-hetzner.sh DOMAIN GOOGLE_WEB_CLIENT_ID JOURNAL_MOUNT [RELEASE_DIRECTORY]' >&2
  exit 2
fi
exec bash "$(dirname "$0")/install-vps.sh" "$@"
