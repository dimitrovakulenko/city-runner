# OVHcloud beta deployment

Start with VPS-1 (2 vCPU, 4 GB RAM, 40 GB SSD) in Belgium or France, with Ubuntu 24.04. A single VM runs Caddy (HTTPS and web UI), FastAPI, one indexing worker and PostgreSQL 16/PostGIS. GitHub Actions builds the browser bundle so the VPS only installs backend dependencies and runs migrations. [OVHcloud VPS plans](https://www.ovhcloud.com/nl/vps/vps-belgium/)

## First installation

1. Order the VPS in the OVHcloud dashboard, select Ubuntu 24.04 and add your SSH public key. Allow HTTP/HTTPS publicly and restrict SSH to trusted administration access. GitHub-hosted runners also need SSH access if using the deployment workflow. PostgreSQL uses a local Unix socket.
2. Point a DNS hostname at the VPS IP and register its exact HTTPS origin with the Google web OAuth client. Record the server's SSH host key through a trusted channel.
3. From a clean committed checkout, build and upload a release to the Ubuntu SSH user (replace the hostname, IP and Google client ID below).

```sh
npm ci --prefix apps/web
bash scripts/deploy/build-release.sh GOOGLE_WEB_CLIENT_ID /tmp/city-runner-release.tar.gz
scp /tmp/city-runner-release.tar.gz ubuntu@SERVER_IP:~/
ssh ubuntu@SERVER_IP
```

On the VPS:

```sh
mkdir ~/city-runner-release
tar -xzf ~/city-runner-release.tar.gz -C ~/city-runner-release
sudo bash ~/city-runner-release/scripts/deploy/install-vps.sh HOSTNAME GOOGLE_WEB_CLIENT_ID local ~/city-runner-release
```

The installer initializes an empty database, applies migrations and installs the services. It refuses to overwrite an existing installation. Visit `https://HOSTNAME` and test Google login. The development Overpass adapter is enabled; public geography service approval and hosted login verification remain separate release requirements. The routing provider is disabled until configured. No local activity archive is copied to the host.

## Deploy updates

Create a GitHub Actions environment named `beta` and restrict deployments to `main`. Configure these environment variables and secret:

| Kind | Name | Value |
|---|---|---|
| Variable | `GOOGLE_WEB_CLIENT_ID` | Registered web client ID used by the installer |
| Variable | `VPS_SSH_TARGET` | `ubuntu@SERVER_IP` |
| Variable | `VPS_KNOWN_HOSTS` | Verified SSH known_hosts entry for `SERVER_IP` |
| Secret | `VPS_SSH_KEY` | Dedicated deployment SSH private key |

Authorize its public key for the VPS administration user, which needs noninteractive sudo. The deployment key has administrator privileges on this VM, so keep it in the restricted environment. In GitHub, open **Actions → Deploy City Runner beta → Run workflow** on `main` after CI has passed for that commit. The workflow builds a release and transfers it over SSH. It stops services briefly, updates backend dependencies and code, applies migrations, checks the API, and restarts the public site. If an update fails, inspect the services and rerun a corrected release. Before schema-changing deployments, take a coordinated database/source backup.

Manual updates use the same release upload/extraction procedure and `sudo bash /PATH/TO/RELEASE/scripts/deploy/update-vps.sh /PATH/TO/RELEASE`.

## Storage and recovery

- PostgreSQL data: `/var/lib/postgresql/16/main`
- Original activity files: `/var/lib/city-runner/sources`
- Shared map imports: `/var/lib/city-runner/map-imports`
- Private deletion journal: `/var/lib/city-runner/privacy/deletions.jsonl`
- Shared API and worker configuration: `/etc/city-runner/backend.env`

Use `df -h` to monitor free disk space and `free -h` for memory. Updates preserve these paths and the installed configuration. The local journal is outside database/source backups but shares the VPS disk. Before accepting external testers, arrange independent off-server retention of the latest journal and coordinated database/source backups. A weekly VPS image alone cannot recover deletions made after the snapshot. Follow the [account recovery contract](../../docs/account-data.md) before restoring. Never roll back the current journal to an older VM image. If the latest journal is unavailable, keep the service offline until it is recovered.

## Map download capacity

The API and worker share a daily budget across all accounts. Adjust `CITY_PUBLIC_TASK_LIMIT` (requests, default 100) and `CITY_PUBLIC_DAILY_BYTES` (bytes, default 268435456) in `/etc/city-runner/backend.env`, then restart `city-runner-api` and `city-runner-worker`. Increasing these settings preserves the current usage counts and allows queued jobs to continue. For a provider that permits higher volumes, a beta configuration could use 500 requests and 1073741824 bytes (1 GiB) per UTC day. Keep one concurrent download and the existing per-extract size limits. The VPS installer configures the Dresel Overpass service, which is routed automatically to the appropriate continent by public country code. For a different approved worldwide provider, change `CITY_OVERPASS_URL` to its interpreter endpoint. Existing city maps remain shared and only missing cities are downloaded. See the [provider's geographic coverage and usage policy](https://ovp.dresel.systems/en/faq.html). Check disk space independently of download usage, since imported map data is retained.
