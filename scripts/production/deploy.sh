#!/usr/bin/env bash
# Production deploy from this checkout: an upgrade of a running installation (the
# first install is docs/RELEASE.md, "Install").
#
#   scripts/production/deploy.sh
#
#  1. Refuses unless docker, `.env` (read restrictively), the Compose files and the
#     required keys are there, the checkout is `main` and clean, `app` (and `mcp`, below)
#     runs the image `.env` names, and no other deploy/backup/restore holds the host lock.
#  2. Records the active version: the ID of the image `app` runs, and the commit.
#  3. `git pull --ff-only` and `docker build`, tagged ${RFI_IMAGE}:<12-hex commit> (the
#     previous image keeps its own tag for the rollback). Then the project network must
#     have the subnets the new Compose files fix: Compose does not move a running
#     network, so a mismatch would only fail at `up`, after `app` stopped. Every image
#     the new Compose files name must be on this host too: `up` runs with --pull never.
#     Production runs untouched until here; a failure stops the deploy without downtime.
#  4. Stops `app` and backs up with the active image (backup.sh). No backup, no
#     deploy: the previous `app` starts again and the exit is non-zero.
#  5. Only then writes the new IMAGE_TAG to `.env` and starts `migrate` and `app`;
#     waits for health and `doctor --json` ready.
#  6. On failure, the outcome of this run's `migrate` decides:
#     - nothing changed (it did not run, or its report says `changed: 0`): back to
#       the previous image and IMAGE_TAG, which must become ready again;
#     - schema changed, or unknown (no report; a `migrate` still running is stopped
#       first): the previous version is NOT started on that database. `app` stays
#       stopped; the previous image is pinned to its tag again and `.env` gets the
#       previous IMAGE_TAG back (written to the file: lib.sh ignores the shell's), with
#       nothing started in between. Then the restore of this deploy's backup, which
#       restore.sh makes with the image `.env` names, is printed and kept in
#       .local/production/recovery-required, with the commands for any of those
#       steps that failed; deploy/backup refuse until then.
#     Every failure exits non-zero.
#  7. On success: removes ${RFI_IMAGE}:<commit> images other than the new one and the
#     previous one (restore.sh restores any archive with the image installed).
#
# With compose.mcp.yaml in COMPOSE_FILE the MCP server goes along: ${RFI_MCP_IMAGE} is
# built from mcp/ on the same commit in step 3, MCP_IMAGE_TAG is written together with
# IMAGE_TAG (forward in step 5, back in step 6), and step 7 covers its images. Step 1 also
# requires `mcp` healthy on the image `.env` names and `app` serving the Bearer API, so the
# overlay is first started by hand. `mcp` starts last, once `app` is ready: it never touches
# the database, so when it alone fails, whatever `migrate` did, only MCP_IMAGE_TAG and `mcp`
# go back, `app` stays up on the new version and the exit is non-zero. The next deploy then
# finds `app` on the commit and only `mcp` behind, and recreates `mcp` alone: no backup, no
# downtime of `app`.
#
# `git pull` rewrites this file, lib.sh and backup.sh while they run, and bash reads
# a script as it executes it. So both libraries are sourced here, before the pull,
# and the whole body is `main`, called on the last line together with `exit`: once
# that line is read, bash never reads the file again.
set -euo pipefail
here="$(dirname "${BASH_SOURCE[0]}")"
# shellcheck source=scripts/production/lib.sh
source "$here/lib.sh"
# shellcheck source=scripts/production/backup.sh
source "$here/backup.sh"

PHASE=preflight
WITH_MCP=0

checkout_ready() {
  git -C "$RFI_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$RFI_ROOT is not a git checkout"
  local branch changes
  branch="$(git -C "$RFI_ROOT" branch --show-current)"
  [[ "$branch" == main ]] || die "the checkout is on '$branch', not main"
  changes="$(git -C "$RFI_ROOT" status --porcelain)"
  [[ -z "$changes" ]] || die "the checkout has local changes; the image would not be the commit:
$changes"
}

# MCP_BEFORE is the `mcp` container before this run, with its restart count: one that is
# not recreated keeps the restarts it had, which are not a crash of this deploy.
load_mcp() {
  compose_has_file compose.mcp.yaml || return 0
  WITH_MCP=1
  RFI_MCP_IMAGE="$(env_get RFI_MCP_IMAGE)"
  RFI_MCP_IMAGE="${RFI_MCP_IMAGE:-ghcr.io/bogdanignat/ro-free-invoice-mcp}"
  [[ "$RFI_MCP_IMAGE" =~ ^[a-z0-9][a-z0-9._/-]*$ ]] || die "RFI_MCP_IMAGE in $ENV_FILE is not valid: $RFI_MCP_IMAGE"
  [[ "$RFI_MCP_IMAGE" != "$RFI_IMAGE" ]] || die "RFI_MCP_IMAGE and RFI_IMAGE in $ENV_FILE are the same: one build would replace the other"
  OLD_MCP_TAG="$(env_require MCP_IMAGE_TAG '^[A-Za-z0-9_.@:-]+$')"
  OLD_MCP_ID="$(image_id "$RFI_MCP_IMAGE:$OLD_MCP_TAG" || true)"
  mcp_ready_before
}

# What `mcp` goes back to must work now, or a fault of its own would only show after `app` moved.
mcp_ready_before() {
  local state app_env fix="(first install or fix it first: docker compose up -d); production is untouched"
  MCP_BEFORE="$(compose ps -q mcp 2>/dev/null || true)"
  [[ -n "$MCP_BEFORE" ]] || die "mcp is not running $fix"
  state="$(docker inspect -f '{{.RestartCount}} {{.Image}}' "$MCP_BEFORE")" || die "could not inspect mcp; production is untouched"
  MCP_RESTARTS="${state%% *}"
  [[ "${state#* }" == "$OLD_MCP_ID" ]] || die "mcp runs another image than $RFI_MCP_IMAGE:$OLD_MCP_TAG, which .env names $fix"
  mcp_healthy || die "mcp is not healthy on $RFI_MCP_IMAGE:$OLD_MCP_TAG $fix"
  app_env="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$(compose ps -q --status running app)")" \
    || die "could not inspect app; production is untouched"
  grep -qx 'RFI_BEARER_API=on' <<<"$app_env" \
    || die "app is running without RFI_BEARER_API=on (recreate the stack first: docker compose up -d); production is untouched"
}

# As wait_app_healthy, for `mcp`.
mcp_healthy() {
  local deadline=$((SECONDS + 120)) container state restarts
  while ((SECONDS < deadline)); do
    container="$(compose ps -q mcp 2>/dev/null)"
    [[ -n "$container" ]] || break
    state="$(docker inspect -f '{{.State.Status}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$container")" || break
    restarts=0
    [[ "$container" != "$MCP_BEFORE" ]] || restarts="$MCP_RESTARTS"
    case "$state" in
      "running $restarts healthy") return 0 ;;
      "running $restarts unhealthy") break ;;
      "running $restarts "*) sleep 3 ;;
      *) break ;;
    esac
  done
  warn "mcp is not healthy: ${COMPOSE[*]} logs mcp"
  return 1
}

# `mcp` alone, on the tag `.env` names; without compose.mcp.yaml there is nothing to start.
start_mcp() {
  [[ "$WITH_MCP" == 1 ]] || return 0
  timeout 300 "${COMPOSE[@]}" up -d --pull never --no-deps mcp && mcp_healthy
}

# What a failed deploy goes back to: the tags in `.env`, and each previous image as
# "<ID> <name>", to pin it under its own tag again (a digest needs no pin).
record_previous() {
  OLD_TAGS=("IMAGE_TAG=$OLD_TAG")
  PINS=()
  [[ "$OLD_TAG" == *@* ]] || PINS+=("$ACTIVE_ID $RFI_IMAGE:$OLD_TAG")
  [[ "$WITH_MCP" == 1 ]] || return 0
  OLD_TAGS+=("MCP_IMAGE_TAG=$OLD_MCP_TAG")
  [[ "$OLD_MCP_TAG" == *@* ]] || PINS+=("$OLD_MCP_ID $RFI_MCP_IMAGE:$OLD_MCP_TAG")
}

record_active() {
  ACTIVE_ID="$(running_app_image || true)"
  [[ -n "$ACTIVE_ID" ]] || die "app is not running: deploy upgrades a running installation"
  OLD_TAG="$IMAGE_TAG"
  [[ "$(image_id "$RFI_IMAGE:$OLD_TAG" || true)" == "$ACTIVE_ID" ]] \
    || die "app runs image $ACTIVE_ID, but .env names $RFI_IMAGE:$OLD_TAG; make .env name the running version first"
  OLD_COMMIT="$(git -C "$RFI_ROOT" rev-parse HEAD)"
  say "active: $RFI_IMAGE:$OLD_TAG ($ACTIVE_ID), checkout $OLD_COMMIT"
}

# The new Compose files with the new tags, for one command only.
compose_new() {
  if [[ "$WITH_MCP" == 1 ]]; then MCP_IMAGE_TAG="$NEW_TAG" compose_tag "$NEW_TAG" "$@"; else compose_tag "$NEW_TAG" "$@"; fi
}

# build_image <repository> <context> <commit>
build_image() {
  say "building $1:$NEW_TAG"
  docker build --label "org.opencontainers.image.revision=$3" -t "$1:$NEW_TAG" "$2" || die "build of $1 failed; production is untouched"
}

pull_and_build() {
  say "git pull --ff-only"
  git -C "$RFI_ROOT" pull --ff-only || die "git pull failed; production is untouched"
  local commit
  commit="$(git -C "$RFI_ROOT" rev-parse HEAD)"
  NEW_TAG="${commit:0:12}"
  if [[ "$NEW_TAG" == "$OLD_TAG" && ( "$WITH_MCP" == 0 || "$NEW_TAG" == "$OLD_MCP_TAG" ) ]]; then
    say "already running $NEW_TAG; nothing to deploy"
    exit 0
  fi
  [[ "$NEW_TAG" == "$OLD_TAG" ]] || build_image "$RFI_IMAGE" "$RFI_ROOT" "$commit"
  [[ "$WITH_MCP" == 0 ]] || build_image "$RFI_MCP_IMAGE" "$RFI_ROOT/mcp" "$commit"
  compose_new config --quiet || die "the new Compose files do not accept this .env; production is untouched"
}

# The subnets of the default network as the new Compose files define it, against the
# network Docker has, exactly: compose.prod.yaml declares IPv6 only together with
# enable_ipv6, and compose.ipv4-only.yaml drops both.
network_ready() {
  local name wanted actual
  local -a network
  mapfile -t network < <(compose_new config --format json \
    | docker run --rm -i --network none --entrypoint node "$RFI_IMAGE:$NEW_TAG" -e '
      const n = JSON.parse(require("node:fs").readFileSync(0, "utf8")).networks.default
      console.log([n.name, ...(n.ipam?.config ?? []).map((c) => c.subnet)].join("\n"))')
  name="${network[0]:-}"
  [[ -n "$name" ]] || die "could not read the network of the new Compose files; production is untouched"
  wanted="$(printf '%s\n' "${network[@]:1}" | LC_ALL=C sort)"
  actual="$(docker network inspect -f '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' "$name" | sed '/^$/d' | LC_ALL=C sort)" \
    || die "network $name not found; production is untouched"
  [[ "$actual" == "$wanted" ]] || die "network $name has the subnets [${actual//$'\n'/ }], the new Compose files fix [${wanted//$'\n'/ }].
Compose does not change a running network. In a maintenance window, recreate it with the
running version (volumes are kept): ${COMPOSE[*]} down && ${COMPOSE[*]} up -d
then run the deploy again. Production is untouched."
}

# Every image the new Compose files name (a new `db` digest included) is on this host:
# `up --pull never` would only miss it after `app` stopped.
images_ready() {
  local images image
  images="$(compose_new config --images)" || die "could not list the images of the new Compose files; production is untouched"
  [[ -n "$images" ]] || die "the new Compose files name no image; production is untouched"
  while read -r image; do
    image_id "$image" >/dev/null || die "image $image is not on this host (docker pull $image); production is untouched"
  done <<<"$images"
}

# `app` is ready on $NEW_TAG: from here on a failure takes back `mcp` alone (revert_mcp).
move_mcp() {
  PHASE=mcp
  start_mcp || die "mcp did not become healthy on $RFI_MCP_IMAGE:$NEW_TAG"
}

# `app` already runs $NEW_TAG: only `mcp` moves to it.
update_mcp() {
  ENV_BEFORE="$(env_keep deploy)" || die "could not keep a copy of .env"
  PHASE=mcp
  env_set "MCP_IMAGE_TAG=$NEW_TAG" || die "could not write MCP_IMAGE_TAG to .env"
  say "app already runs $NEW_TAG: starting only $RFI_MCP_IMAGE:$NEW_TAG (previous .env kept at $ENV_BEFORE)"
  move_mcp
}

# shellcheck disable=SC2329  # the EXIT trap
revert_mcp() {
  PHASE=recovering
  warn "the deploy of mcp to $NEW_TAG FAILED; app stays up on $RFI_IMAGE:$NEW_TAG and needs no restore"
  if pin_previous && env_set "MCP_IMAGE_TAG=$OLD_MCP_TAG" && start_mcp; then
    say "mcp is back on $RFI_MCP_IMAGE:$OLD_MCP_TAG; the next deploy tries mcp again"
  else
    warn "mcp could not go back either: check that .env has MCP_IMAGE_TAG=$OLD_MCP_TAG, then ${COMPOSE[*]} up -d --pull never --no-deps mcp"
  fi
}

stop_and_backup() {
  backup_dir_ready "$RFI_IMAGE:$OLD_TAG" || die "production is untouched"
  PHASE=stopped
  APP_STOPPED=1
  say "stopping app ($RFI_IMAGE:$OLD_TAG)"
  stop_app "deploy.sh ($RFI_IMAGE:$OLD_TAG, deploying $NEW_TAG)" || die "could not stop app"
  backup_archive "$OLD_TAG" || die "no backup, no deploy: $NEW_TAG is not started"
  DEPLOY_BACKUP="$BACKUP_FILE"
}

switch_to_new() {
  ENV_BEFORE="$(env_keep deploy)" || die "could not keep a copy of .env"
  local -a tags=("IMAGE_TAG=$NEW_TAG")
  [[ "$WITH_MCP" == 0 ]] || tags+=("MCP_IMAGE_TAG=$NEW_TAG")
  env_set "${tags[@]}" || die "could not write ${tags[*]} to .env"
  PHASE=switched
  say "starting $RFI_IMAGE:$NEW_TAG: migrate, then app (previous .env kept at $ENV_BEFORE)"
  start_stack "$NEW_TAG" true mcp
}

# none: this run's migrate did not run or reported `changed: 0`; changed; unknown.
migrate_outcome() {
  local container report image="$RFI_IMAGE:$NEW_TAG"
  container="$(compose ps -a -q migrate 2>/dev/null || true)"
  [[ -n "$container" ]] || { echo none; return; }
  [[ "$(docker inspect -f '{{.State.StartedAt}}' "$container")" != 0001-01-01T00:00:00Z ]] || { echo none; return; }
  [[ "$(docker inspect -f '{{.State.Status}}' "$container")" == exited ]] || { echo unknown; return; }
  report="$(docker logs "$container" 2>/dev/null | tail -n 1)"
  if json_ok "$image" 'Number.isInteger(r.changed) && r.changed === 0' <<<"$report"; then echo none
  elif json_ok "$image" 'Number.isInteger(r.changed) && r.changed > 0' <<<"$report"; then echo changed
  else echo unknown; fi
}

# The previous images, under their own tags, are pinned again to the IDs recorded at step 2.
pin_previous() {
  local pin
  for pin in "${PINS[@]}"; do docker tag "${pin% *}" "${pin#* }" || return 1; done
}

roll_back() {
  say "rolling back to $RFI_IMAGE:$OLD_TAG: the schema is unchanged; writes $NEW_TAG made while it ran are kept"
  if pin_previous && env_set "${OLD_TAGS[@]}" && start_stack "$OLD_TAG" true mcp && start_mcp; then
    say "rolled back to $OLD_TAG and ready; the deploy of $NEW_TAG FAILED"
  else
    local state="app is down"
    [[ -e "$APP_STOPPED_MARKER" ]] || state="app runs $OLD_TAG, but the stack is not ready (above)"
    warn "the rollback failed too; $state. .env before the deploy: $ENV_BEFORE; logs: docker compose logs migrate app"
  fi
}

# The restore of this deploy's backup runs with the image .env names, so the previous
# image is pinned and written back to .env first, with nothing started in between. Both
# commands are printed and kept in the marker; a step that failed here says so.
require_restore() {
  local restore="scripts/production/restore.sh $DEPLOY_BACKUP --apply" image state="done by this deploy"
  image="s|^[[:space:]]*IMAGE_TAG=.*|IMAGE_TAG=$OLD_TAG|"
  [[ "$WITH_MCP" == 0 ]] || image+="; s|^[[:space:]]*MCP_IMAGE_TAG=.*|MCP_IMAGE_TAG=$OLD_MCP_TAG|"
  image="sed -i '$image' $ENV_FILE"
  ((${#PINS[@]} == 0)) || image="$(printf 'docker tag %s && ' "${PINS[@]}")$image"
  pin_previous || state="FAILED here: run it first"
  env_set "${OLD_TAGS[@]}" || state="FAILED here: run it first"
  printf '%s\n' "deploy of $NEW_TAG failed $(date -u +%FT%TZ), migrate outcome: $1" \
    "backup before it: $DEPLOY_BACKUP (made by $RFI_IMAGE:$OLD_TAG, $ACTIVE_ID)" \
    "image: $image ($state)" "restore: $restore" > "$RECOVERY_MARKER"
  warn "the deploy of $NEW_TAG FAILED and the schema may have changed (migrate: $1).
The previous version is not started on this database, and app stays stopped.
Restore the backup taken before this deploy with the previous image, $RFI_IMAGE:$OLD_TAG:
  1. .env names it ($state): $image
  2. $restore"
}

recover() {
  PHASE=recovering
  local outcome
  # Anything but a clear `none` or `changed` (the check itself failing too) is unknown:
  # the safe path, a restore.
  outcome="$(migrate_outcome || echo unknown)"
  [[ "$outcome" == none || "$outcome" == changed ]] || outcome=unknown
  warn "$RFI_IMAGE:$NEW_TAG did not become ready; migrate outcome: $outcome"
  # A `migrate` still running would go on changing the schema after the decision.
  compose stop migrate || warn "could not stop migrate: check docker compose ps"
  stop_app "deploy.sh (recovering from $RFI_IMAGE:$NEW_TAG)" || warn "could not stop app: check docker compose ps"
  if [[ "$outcome" == none ]]; then roll_back; else require_restore "$outcome"; fi
}

# shellcheck disable=SC2329  # the EXIT trap
on_exit() {
  remove_partial
  case "$PHASE" in
    stopped) start_stopped_app || true ;;
    switched) recover ;;
    mcp) revert_mcp ;;
  esac
}

# prune_images <repository> <previous tag>
prune_images() {
  local tag
  for tag in $(docker image ls "$1" --format '{{.Tag}}' | grep -E '^[0-9a-f]{12}$' || true); do
    [[ "$tag" == "$NEW_TAG" || "$tag" == "$2" ]] && continue
    if docker image rm "$1:$tag" >/dev/null; then say "removed image $1:$tag"; else warn "kept image $1:$tag (in use)"; fi
  done
}

main() {
  [[ $# -eq 0 ]] || die "usage: scripts/production/deploy.sh"
  preflight
  refuse_pending
  checkout_ready
  record_active
  load_mcp
  record_previous
  pull_and_build
  network_ready
  images_ready
  trap on_exit EXIT
  trap 'exit 143' TERM
  trap 'exit 130' INT
  if [[ "$NEW_TAG" == "$OLD_TAG" ]]; then
    update_mcp
    PHASE=finished
    prune_images "$RFI_MCP_IMAGE" "$OLD_MCP_TAG"
    say "deployed $RFI_MCP_IMAGE:$NEW_TAG; app was not touched"
    return 0
  fi
  stop_and_backup
  if ! switch_to_new; then recover; exit 1; fi
  [[ "$WITH_MCP" == 0 ]] || move_mcp
  PHASE=finished
  prune_images "$RFI_IMAGE" "$OLD_TAG"
  [[ "$WITH_MCP" == 0 ]] || prune_images "$RFI_MCP_IMAGE" "$OLD_MCP_TAG"
  say "deployed $RFI_IMAGE:$NEW_TAG; backup before it: $DEPLOY_BACKUP"
}

main "$@"; exit $?
