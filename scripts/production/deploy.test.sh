#!/usr/bin/env bash
# Test of deploy.sh with a fake `docker` and `git`, in a private temporary directory: no
# Docker, no network, no real `.env`. The conditions deploy.sh evaluates in a container
# (`docker run --entrypoint node`) run with the host's node.
#
#   bash scripts/production/deploy.test.sh
#
# drill.sh is the proof on a real stack; this one covers the decisions, the MCP ones above all.
set -uo pipefail
src="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export ROOT="$tmp/root" FAKE="$tmp/fake"
old=aaaaaaaaaaaa new=bbbbbbbbbbbb
fails=0

# ---- The fakes ---------------------------------------------------------------------------
# State in $FAKE: `images/<name>` holds an image ID, `run/<service>` the image ID a container
# runs, `run/<service>.id` the container, `log` every call. Switches, from the caller:
#   FAKE_BUILD_FAIL=<repository>   its build fails
#   FAKE_BUILD_LOST=<repository>   its build succeeds, but leaves no image
#   FAKE_BACKUP_FAIL=1             the backup before the switch fails
#   FAKE_BAD="<name> ..."          `app` of these images crashes, `mcp` is unhealthy
#   FAKE_BAD_LATER="<name> ..."    the same, only for containers started during the run
#   FAKE_CHANGED=<n>               what `migrate` reports
#   FAKE_TERM=<app or mcp>         TERM to deploy.sh when that service is started on the new tag
mkdir -p "$tmp/bin"
cat > "$tmp/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -uo pipefail
echo "docker $*" >> "$FAKE/log"
file() { printf '%s/images/%s' "$FAKE" "${1//[\/:]/_}"; }
from_env() { sed -n "s/^$1=//p" "$ROOT/.env" | tail -n 1; }
app_ref() { echo "rfi:${IMAGE_TAG:-$(from_env IMAGE_TAG)}"; }
mcp_ref() { echo "rfi-mcp:${MCP_IMAGE_TAG:-$(from_env MCP_IMAGE_TAG)}"; }
start() { # start <service> <image>: a new container only for another image, as Compose does
  [[ -f "$(file "$2")" ]] || { echo "no such image: $2" >&2; exit 1; }
  [[ "$(cat "$FAKE/run/$1" 2>/dev/null)" == "$(cat "$(file "$2")")" ]] || echo "$1-$RANDOM$RANDOM" > "$FAKE/run/$1.id"
  cat "$(file "$2")" > "$FAKE/run/$1"
}
term() { [[ "${FAKE_TERM:-}" != "$1" || "$2" != *:bbbbbbbbbbbb ]] || kill -TERM "$(cat "$FAKE/pid")"; } # term <service> <image>
health() { # of the service whose container is $1
  local service="${1%%-*}" restarts=0 bad
  [[ ! -f "$FAKE/restarts-$1" ]] || restarts="$(cat "$FAKE/restarts-$1")"
  for bad in ${FAKE_BAD:-} $([[ "$1" == *-1 ]] || echo "${FAKE_BAD_LATER:-}"); do
    [[ "$(cat "$FAKE/run/$service")" != "sha256:$bad" ]] || { if [[ "$service" == app ]]; then echo "restarting 1 "; else echo "running $restarts unhealthy"; fi; return; }
  done
  echo "running $restarts healthy"
}
compose() {
  local mcp=0
  [[ -z "${MCP_OAUTH_ALLOW_DCR+set}" ]] || echo "leaked MCP_OAUTH_ALLOW_DCR" >> "$FAKE/log"
  while [[ "${1:-}" == -* ]]; do [[ "$2" != */compose.mcp.yaml ]] || mcp=1; shift 2; done
  case "$*" in
    "config --quiet") ;;
    "config --images") app_ref; app_ref; echo postgres:16; [[ "$mcp" == 0 ]] || mcp_ref ;;
    "config --services") printf '%s\n' db db-init migrate app; [[ "$mcp" == 0 ]] || echo mcp ;;
    "config --format json") echo '{"networks":{"default":{"name":"net","ipam":{"config":[{"subnet":"10.0.0.0/24"}]}}}}' ;;
    "ps -q --status running app" | "ps -q app") cat "$FAKE/run/app.id" 2>/dev/null ;;
    "ps -a -q migrate") cat "$FAKE/run/migrate.id" 2>/dev/null ;;
    "ps -q mcp") cat "$FAKE/run/mcp.id" 2>/dev/null ;;
    "stop app") rm -f "$FAKE/run/app" "$FAKE/run/app.id" ;;
    "rm -f -s migrate") rm -f "$FAKE/run/migrate" "$FAKE/run/migrate.id" ;;
    "up -d --pull never migrate app") start migrate "$(app_ref)"; start app "$(app_ref)"; term app "$(app_ref)" ;;
    "up -d --pull never --no-deps mcp") start mcp "$(mcp_ref)"; term mcp "$(mcp_ref)" ;;
    "exec -T app "*doctor*) echo '{"ready":true}' ;;
    "run --rm "*" backup --output /backup/"*)
      [[ -z "${FAKE_BACKUP_FAIL:-}" ]] || exit 1
      local args="$*" output
      output="${args##*--output /backup/}"
      output="${output%% *}"
      echo archive > "$(from_env BACKUP_DIR)/$output"
      echo "{\"failed\":0,\"scanned\":1,\"copied\":1,\"output\":\"/backup/$output\"}" ;;
    "start app") start app "$(app_ref)" ;;
    "stop migrate") ;;
    *) echo "fake docker compose: unexpected: $*" >&2; exit 64 ;;
  esac
}
case "$*" in
  info) ;;
  "compose "*) compose "${@:2}" ;;
  "run --rm -i --network none --entrypoint node "*) exec node "${@:9}" ;;
  "run --rm --network none -v "*) ;;
  "image inspect -f {{.Id}} "*) cat "$(file "$5")" 2>/dev/null || exit 1 ;;
  "image inspect -f "*) echo bbbbbbbbbbbb0000000000000000000000000000 ;;
  "image ls "*) for image in "$FAKE/images/$3"_*; do echo "${image##*_}"; done ;;
  "image rm "*) rm "$(file "$3")" ;;
  "tag "*) echo "$2" > "$(file "$3")" ;;
  "build "*)
    [[ "$5" != "${FAKE_BUILD_FAIL:-none}:"* ]] || exit 1
    [[ "$5" == "${FAKE_BUILD_LOST:-none}:"* ]] || echo "sha256:$5" > "$(file "$5")" ;;
  "network inspect "*) echo 10.0.0.0/24 ;;
  "inspect -f {{.Image}} "*) cat "$FAKE/run/${4%%-*}" ;;
  "inspect -f {{.RestartCount}} {{.Image}} "*) state="$(health "$4")"; echo "$(cut -d' ' -f2 <<<"$state") $(cat "$FAKE/run/${4%%-*}")" ;;
  "inspect -f {{range .Config.Env}}"*) cat "$FAKE/app.env" ;;
  "inspect -f {{.State.StartedAt}} "*) echo 2026-01-01T00:00:00Z ;;
  "inspect -f {{.State.Status}} migrate"*) echo exited ;;
  "inspect -f {{.State.Status}} {{.RestartCount}} "*) health "${!#}" ;;
  "logs "*) echo "{\"changed\":${FAKE_CHANGED:-0}}" ;;
  *) echo "fake docker: unexpected: $*" >&2; exit 64 ;;
esac
DOCKER
cat > "$tmp/bin/git" <<'GIT'
#!/usr/bin/env bash
echo "git $*" >> "$FAKE/log"
case "$*" in
  *"branch --show-current") echo main ;;
  *"rev-parse HEAD") echo bbbbbbbbbbbb0000000000000000000000000000 ;;
esac
GIT
chmod +x "$tmp/bin/docker" "$tmp/bin/git"

# ---- An installation ---------------------------------------------------------------------
image() { echo "sha256:$1" > "$FAKE/images/${1//[\/:]/_}"; }
runs() { echo "sha256:$2" > "$FAKE/run/$1"; echo "$1-1" > "$FAKE/run/$1.id"; }
env_tag() { sed -n "s/^$1=//p" "$ROOT/.env"; }

# setup <app tag> [<mcp tag>]: both running; without the second, no compose.mcp.yaml.
setup() {
  rm -rf "$ROOT" "$FAKE" "$tmp/backups"
  mkdir -p "$ROOT/scripts/production" "$ROOT/mcp" "$FAKE/images" "$FAKE/run" "$tmp/backups"
  cp "$src/lib.sh" "$src/deploy.sh" "$src/backup.sh" "$ROOT/scripts/production/"
  : > "$ROOT/compose.prod.yaml"; : > "$ROOT/compose.mcp.yaml"; : > "$FAKE/log"
  printf '%s\n' "COMPOSE_FILE=compose.prod.yaml${2:+:./compose.mcp.yaml}" RFI_IMAGE=rfi "IMAGE_TAG=$1" \
    ORGANIZATION_ID=org RFI_PGDATABASE=db RFI_DATA_VOLUME=vol "BACKUP_DIR=$tmp/backups" UNRELATED=do-not-print > "$ROOT/.env"
  image postgres:16; image "rfi:$1"; image rfi:111111111111
  runs app "rfi:$1"
  [[ -n "${2:-}" ]] || return 0
  printf '%s\n' RFI_MCP_IMAGE=rfi-mcp "MCP_IMAGE_TAG=$2" >> "$ROOT/.env"
  image "rfi-mcp:$2"; image rfi-mcp:222222222222
  runs mcp "rfi-mcp:$2"
  printf '%s\n' NODE_ENV=production RFI_BEARER_API=on > "$FAKE/app.env"
}

# The pid in $FAKE/pid is deploy.sh's own: `exec` keeps it.
run() {
  before="$(cksum < "$ROOT/.env")"
  # shellcheck disable=SC2016  # expanded by the inner shell
  PATH="$tmp/bin:$PATH" bash -c 'echo $$ > "$FAKE/pid"; exec bash "$ROOT/scripts/production/deploy.sh"' > "$tmp/out" 2>&1
  status=$?
}

scenario() { echo "# $1"; }
check() { # check <description> <command...>
  local description="$1"
  shift
  if "$@"; then echo "ok   $description"; return; fi
  echo "FAIL $description"
  fails=$((fails + 1))
  sed 's/^/     | /' "$tmp/out"
}
not() { ! "$@"; }
exits() { [[ "$status" == "$1" ]]; }
prints() { grep -qE -- "$1" "$tmp/out"; }
called() { grep -qE -- "$1" "$FAKE/log"; }
env_unchanged() { [[ "$(cksum < "$ROOT/.env")" == "$before" ]]; }
tags() { [[ "$(env_tag IMAGE_TAG) $(env_tag MCP_IMAGE_TAG)" == "$1 $2" ]]; }
running() { [[ "$(cat "$FAKE/run/$1" 2>/dev/null)" == "${2:+sha256:$2}" ]]; }
marker() { [[ -e "$ROOT/.local/production/$1" ]]; }
untouched() { exits 1 && env_unchanged && not called 'stop app| up -d ' && prints 'production is untouched'; }
refused_early() { exits 1 && env_unchanged && not called 'git .* pull|docker build|stop app'; }
preflight_refused() { refused_early && untouched && prints "$1"; }

# ---- 1. Without compose.mcp.yaml -----------------------------------------------------------
scenario "without compose.mcp.yaml"
setup "$old"; run
check "deployed, app on the new image" eval 'exits 0 && running app "rfi:$new"'
check "mcp neither built, started nor written to .env" eval 'not called "rfi-mcp|no-deps mcp" && tags "$new" ""'
check "old commit images removed, the previous one kept" eval 'called "image rm rfi:111111111111" && not called "image rm rfi:$old"'
check "nothing else of .env is printed" not prints do-not-print

setup "$old"; rm "$FAKE/images/postgres_16"; run
check "an image missing on this host: refused before app stops" eval 'untouched && prints "image postgres:16 is not on this host"'

setup "$new"; run
check "already on the commit: nothing to deploy" eval 'exits 0 && prints "nothing to deploy" && env_unchanged && not called "docker build"'

setup "$old"; FAKE_BAD="rfi:$new" run
check "app crashes, schema unchanged: rolled back" eval 'exits 1 && prints "rolled back to $old and ready" && tags "$old" "" && running app "rfi:$old"'

setup "$old"; FAKE_BAD="rfi:$new" FAKE_CHANGED=1 run
check "app crashes, schema changed: the printed step 1 does not mention mcp" \
  eval 'exits 1 && grep -q "^image: docker tag sha256:rfi:$old rfi:$old && sed -i .* (done by this deploy)\$" "$ROOT/.local/production/recovery-required" && not prints MCP_IMAGE_TAG'

# ---- 2. With compose.mcp.yaml: a deploy that works ------------------------------------------
scenario "with compose.mcp.yaml"
setup "$old" "$old"; MCP_IMAGE_TAG=stray RFI_MCP_IMAGE=stray run
check "deployed: both tags written, both on the new image" \
  eval 'exits 0 && tags "$new" "$new" && running app "rfi:$new" && running mcp "rfi-mcp:$new"'
check "mcp built from mcp/ with the commit's label" called "build --label org.opencontainers.image.revision=${new}0{28} -t rfi-mcp:$new $ROOT/mcp\$"
check "both built before app stops" eval '[[ "$(grep -nE "docker build|stop app" "$FAKE/log" | tail -n 1)" == *"stop app" ]]'
check "both pruned, the previous ones kept" \
  eval 'called "image rm rfi:111111111111" && called "image rm rfi-mcp:222222222222" && not called "image rm .*:$old"'
check "no marker left, nothing else of .env printed" eval 'not marker app-stopped && not marker recovery-required && not prints do-not-print'
setup "$old" "$old"; MCP_OAUTH_ALLOW_DCR=false run
check "an MCP_* exported in the caller's shell does not reach docker compose" eval 'exits 0 && not called "^leaked"'

# ---- 3. A build that fails -----------------------------------------------------------------
setup "$old" "$old"; FAKE_BUILD_FAIL=rfi-mcp run
check "mcp build failed: refused before app stops, .env untouched" untouched
setup "$old" "$old"; FAKE_BUILD_FAIL=rfi run
check "app build failed: refused before app stops, mcp not built" eval 'untouched && not called "-t rfi-mcp"'

setup "$old" "$old"; FAKE_BUILD_LOST=rfi-mcp run
check "the mcp image is not on this host: refused before app stops" eval 'untouched && prints "image rfi-mcp:$new is not on this host"'

setup "$old" "$old"; FAKE_BACKUP_FAIL=1 run
check "backup failed: .env untouched, app running again, mcp never touched" \
  eval 'exits 1 && env_unchanged && running app "rfi:$old" && running mcp "rfi-mcp:$old" && not called " up -d "'

# ---- 4. Only mcp fails after the switch: app stays, whatever migrate did ---------------------
only_mcp_back() {
  tags "$new" "$old" && running app "rfi:$new" && running mcp "rfi-mcp:$old" \
    && prints "app stays up on rfi:$new" && prints "mcp is back on rfi-mcp:$old" && not marker recovery-required && not marker app-stopped \
    && [[ "$(grep -c "stop app" "$FAKE/log")$(grep -c "up -d --pull never migrate app" "$FAKE/log")" == 11 ]]
}
setup "$old" "$old"; FAKE_BAD="rfi-mcp:$new" run
check "mcp unhealthy, migrate changed 0: only mcp goes back, non-zero" eval 'exits 1 && only_mcp_back'
setup "$old" "$old"; FAKE_BAD="rfi-mcp:$new" FAKE_CHANGED=1 run
check "mcp unhealthy, migrate changed 1: only mcp goes back, no restore, non-zero" eval 'exits 1 && only_mcp_back'
: > "$FAKE/log"; run
check "the next deploy moves mcp alone" eval 'exits 0 && tags "$new" "$new" && running mcp "rfi-mcp:$new" && not called "stop app|never migrate app"'
setup "$old" "$old"; FAKE_TERM=mcp FAKE_CHANGED=1 run
check "TERM while mcp starts: 143, only mcp goes back" eval 'exits 143 && only_mcp_back'
setup "$old" "$old"; FAKE_BAD="rfi-mcp:$new" FAKE_BAD_LATER="rfi-mcp:$old" FAKE_CHANGED=1 run
check "the old mcp does not come back either: reported, app stays up" \
  eval 'exits 1 && tags "$new" "$old" && running app "rfi:$new" && prints "mcp could not go back either" && not marker recovery-required'

# ---- 5. app fails after the switch, with mcp ------------------------------------------------
setup "$old" "$old"; FAKE_BAD="rfi:$new" run
check "app crashes, schema unchanged: both tags back, both on the old image" \
  eval 'exits 1 && prints "rolled back to $old and ready" && tags "$old" "$old" && running app "rfi:$old" && running mcp "rfi-mcp:$old" && not marker recovery-required'
setup "$old" "$old"; FAKE_TERM=app run
check "TERM while app starts: 143, both tags back, both on the old image" \
  eval 'exits 143 && prints "rolled back to $old and ready" && tags "$old" "$old" && running app "rfi:$old" && running mcp "rfi-mcp:$old" && not marker app-stopped'
setup "$old" "$old"; FAKE_BAD="rfi:$new" FAKE_CHANGED=1 run
check "app crashes, schema changed: restore required, both tags back" \
  eval 'exits 1 && marker recovery-required && prints "schema may have changed" && tags "$old" "$old"'
check "app not started on the old version, mcp never moved" \
  eval 'running app "" && running mcp "rfi-mcp:$old" && not called "no-deps mcp" && [[ "$(grep -c "up -d --pull never migrate app" "$FAKE/log")" == 1 ]]'
check "step 1 in the marker names both images" eval 'grep -q "^image: .*docker tag sha256:rfi-mcp:$old rfi-mcp:$old && sed -i .*|IMAGE_TAG=$old|; .*|MCP_IMAGE_TAG=$old|. .* (done by this deploy)\$" "$ROOT/.local/production/recovery-required"'
step="$(sed -n 's/^image: .* && \(sed .*\) ([^()]*)$/\1/p' "$ROOT/.local/production/recovery-required")"
sed -i 's/^\(MCP_\)\{0,1\}IMAGE_TAG=.*/\1IMAGE_TAG=x/' "$ROOT/.env"
check "the printed sed, run by hand, writes both tags" eval 'eval "$step" && tags "$old" "$old"'
: > "$FAKE/log"; run
check "the next deploy waits for the restore" refused_early

# ---- 6. Only mcp is behind -----------------------------------------------------------------
scenario "app already on the commit, mcp behind"
setup "$new" "$old"; run
check "only mcp updated, app neither built, stopped nor started" \
  eval 'exits 0 && tags "$new" "$new" && running mcp "rfi-mcp:$new" && not called "-t rfi:|stop app|never migrate app| backup "'
check "mcp images pruned, the previous one kept" eval 'called "image rm rfi-mcp:222222222222" && not called "image rm rfi-mcp:$old|image rm rfi:"'
setup "$new" "$old"; FAKE_BAD="rfi-mcp:$new" run
check "mcp unhealthy: MCP_IMAGE_TAG and mcp back, app not touched" \
  eval 'exits 1 && env_unchanged && running mcp "rfi-mcp:$old" && prints "mcp is back on rfi-mcp:$old" && not called "stop app|never migrate app"'
setup "$new" "$old"; FAKE_BUILD_FAIL=rfi-mcp run
check "mcp build failed: untouched" untouched
setup "$new" "$old"; FAKE_TERM=mcp run
check "TERM while mcp starts: 143, MCP_IMAGE_TAG and mcp back" eval 'exits 143 && env_unchanged && running mcp "rfi-mcp:$old"'

# ---- 7. Both on the commit -----------------------------------------------------------------
scenario "both already on the commit"
setup "$new" "$new"; echo 2 > "$FAKE/restarts-mcp-1"; run
check "nothing to deploy, earlier restarts of mcp are not a crash" eval 'exits 0 && prints "nothing to deploy"'
check ".env untouched, nothing built, started or removed" eval 'env_unchanged && not called "docker build| up |image rm|stop app"'

# ---- 8. mcp or app not fit before the deploy ------------------------------------------------
scenario "the running stack is not what .env names for mcp"
for app in "$old" "$new"; do # a full deploy, then only mcp behind
  setup "$app" "$old"; rm "$FAKE/run/mcp" "$FAKE/run/mcp.id"; run
  check "app $app: mcp not running" preflight_refused "mcp is not running"
  setup "$app" "$old"; FAKE_BAD="rfi-mcp:$old" run
  check "app $app: mcp unhealthy" preflight_refused "mcp is not healthy on rfi-mcp:$old"
  setup "$app" "$old"; runs mcp rfi-mcp:222222222222; run
  check "app $app: mcp runs another image" preflight_refused "mcp runs another image than rfi-mcp:$old"
  setup "$app" "$old"; rm "$FAKE/images/rfi-mcp_$old"; run
  check "app $app: the image .env names for mcp is not on this host" preflight_refused "mcp runs another image than rfi-mcp:$old"
  setup "$app" "$old"; echo RFI_BEARER_API=off > "$FAKE/app.env"; run
  check "app $app: app without the Bearer API" preflight_refused "app is running without RFI_BEARER_API=on"
done

# ---- Refusals before anything runs ---------------------------------------------------------
scenario "an .env that is not valid for mcp"
setup "$old" "$old"; sed -i '/^MCP_IMAGE_TAG=/d' "$ROOT/.env"; run
check "MCP_IMAGE_TAG missing" eval 'refused_early && prints "MCP_IMAGE_TAG is not set"'
setup "$old" "$old"; sed -i 's|^MCP_IMAGE_TAG=.*|MCP_IMAGE_TAG=a/b|' "$ROOT/.env"; run
check "MCP_IMAGE_TAG not valid" eval 'refused_early && prints "MCP_IMAGE_TAG in .* is not valid"'
setup "$old" "$old"; sed -i 's|^RFI_MCP_IMAGE=.*|RFI_MCP_IMAGE=Rfi-Mcp|' "$ROOT/.env"; run
check "RFI_MCP_IMAGE not valid" eval 'refused_early && prints "RFI_MCP_IMAGE in .* is not valid"'
setup "$old" "$old"; sed -i 's|^RFI_MCP_IMAGE=.*|RFI_MCP_IMAGE=rfi|' "$ROOT/.env"; run
check "RFI_MCP_IMAGE the same as RFI_IMAGE" eval 'refused_early && prints "are the same"'

if ((fails > 0)); then echo "$fails failed"; exit 1; fi
echo "all ok"
