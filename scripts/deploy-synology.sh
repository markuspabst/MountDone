#!/usr/bin/env bash
# Deploys MountDone to a Synology DiskStation (DSM 7.2+, Container Manager) over SSH.
#
#   Mac (this repo) --tar over ssh--> NAS:$NAS_DIR/app --docker compose up --build--> container :8787
#                                      NAS:$NAS_DIR/.env  (persistent config, created once)
#
# Usage:  scripts/deploy-synology.sh [ssh-host]
#   ssh-host  Host alias from ~/.ssh/config (default: $NAS_SSH_HOST or "diskstation")
#
# Optional environment:
#   NAS_SSH_HOST     SSH alias (default: diskstation)
#   NAS_DIR          Absolute deploy directory on the NAS (default: /volume1/docker/mountdone)
#   MOUNTDONE_PORT   Host port on the NAS, used for the first .env and the health check (default: 8787)
#
# Requirements on the NAS (one-time, see README → "Deploy to Synology"):
#   - SSH enabled; your user in the "docker" group so docker runs without sudo.
#   - Container Manager installed.
# Data lives in the Docker volume "mountdone_mountdone-data" and survives redeploys.

set -euo pipefail

readonly SSH_HOST="${1:-${NAS_SSH_HOST:-diskstation}}"
readonly NAS_DIR="${NAS_DIR:-/volume1/docker/mountdone}"
readonly PORT="${MOUNTDONE_PORT:-8787}"
readonly PROJECT=mountdone
readonly HEALTH_RETRIES=30
readonly HEALTH_INTERVAL_S=2
# Container Manager installs docker here; non-interactive SSH sessions often lack it in PATH.
readonly REMOTE_PATH='PATH=/usr/local/bin:/usr/bin:/bin:$PATH'

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

log() { printf '\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }

remote() { ssh "$SSH_HOST" "$REMOTE_PATH; $*"; }

case "$NAS_DIR" in
  /volume*/*) ;;
  *) fail "NAS_DIR must be an absolute path under /volumeN/, got '$NAS_DIR'" ;;
esac

log "Checking SSH and Docker on $SSH_HOST"
ssh -o BatchMode=yes -o ConnectTimeout=10 "$SSH_HOST" true \
  || fail "Cannot SSH to '$SSH_HOST'. Check ~/.ssh/config, key login, and DSM → Terminal & SNMP → SSH."

if ! remote 'docker info >/dev/null 2>&1'; then
  fail "Docker is not usable without sudo on $SSH_HOST. One-time setup on the NAS:
    sudo synogroup --add docker \$USER    # or add the user to group 'docker' in DSM
    sudo chown root:docker /var/run/docker.sock
  then log out and in again. See README → 'Deploy to Synology'."
fi

if remote 'docker compose version >/dev/null 2>&1'; then
  readonly COMPOSE='docker compose'
elif remote 'command -v docker-compose >/dev/null 2>&1'; then
  readonly COMPOSE='docker-compose'
else
  fail "Neither 'docker compose' nor 'docker-compose' found on $SSH_HOST. Install Container Manager."
fi

log "Uploading source to $SSH_HOST:$NAS_DIR/app"
# Upload to app.new, then swap, so a failed upload never leaves a half-written app directory.
COPYFILE_DISABLE=1 tar -C "$REPO_ROOT" -czf - \
  --exclude='./node_modules' --exclude='*/node_modules' \
  --exclude='./.git' --exclude='*/dist' --exclude='*/dev-dist' \
  --exclude='*/test-results' --exclude='*/playwright-report' \
  --exclude='*.db' --exclude='*.db-*' --exclude='./.env' --exclude='.DS_Store' \
  . \
  | remote "mkdir -p '$NAS_DIR' && rm -rf '$NAS_DIR/app.new' && mkdir '$NAS_DIR/app.new' \
      && tar -xzf - -C '$NAS_DIR/app.new' \
      && rm -rf '$NAS_DIR/app' && mv '$NAS_DIR/app.new' '$NAS_DIR/app'"

log "Ensuring $NAS_DIR/.env exists (never overwritten)"
remote "test -f '$NAS_DIR/.env' || printf '%s\n' \
  '# MountDone settings for docker compose. Edit, then redeploy.' \
  'MOUNTDONE_PORT=$PORT' \
  '# Set to false after creating your account(s).' \
  'ALLOW_REGISTRATION=true' \
  '# true because the DSM reverse proxy forwards client IPs.' \
  'TRUST_PROXY=true' > '$NAS_DIR/.env'"

log "Building and starting the container (first build takes a few minutes)"
remote "cd '$NAS_DIR/app' && $COMPOSE -p $PROJECT --env-file '$NAS_DIR/.env' up -d --build --remove-orphans"

log "Waiting for http://localhost:$PORT/api/health on the NAS"
for ((i = 1; i <= HEALTH_RETRIES; i++)); do
  if remote "curl -fsS http://localhost:$PORT/api/health >/dev/null 2>&1"; then
    log "MountDone is up on $SSH_HOST:$PORT"
    # Old image layers from previous builds; only untagged images are removed.
    remote 'docker image prune -f >/dev/null' || echo 'Warning: could not prune old images' >&2
    exit 0
  fi
  sleep "$HEALTH_INTERVAL_S"
done

remote "cd '$NAS_DIR/app' && $COMPOSE -p $PROJECT logs --tail 50" || true
fail "Health check failed after $((HEALTH_RETRIES * HEALTH_INTERVAL_S))s. Logs above."
