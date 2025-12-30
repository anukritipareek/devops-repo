#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage:
  sf-delta-and-tests.sh --app-repo-dir <path> --from <gitref> --to <gitref> [--source-dir force-app] [--delta-dir delta] [--mapping-file <path>]

What it does:
  1) Generates a delta using sfdx-git-delta (SGD)
  2) Detects changed Apex Classes (.cls) and Triggers (.trigger) from the delta
  3) Resolves test classes from apex-test-mapping.yml/json
  4) Outputs:
     - has_delta=true|false
     - test_level=RunSpecifiedTests|NoTestRun
     - tests=CommaSeparatedTestClassNames (or empty)
     - apex_components=CommaSeparatedChangedApexComponentNames
     - manifest_path=path/to/package.xml
     - pre_destructive_path / post_destructive_path (optional)

Notes:
  - If Apex exists and mapping is missing for any changed Apex component => FAILS.
  - If no Apex exists => NoTestRun (ALL environments, including prod).
  - Handles empty delta gracefully (no deploy/validate is needed).
USAGE
}

APP_REPO_DIR=""
FROM_REF=""
TO_REF=""
SOURCE_DIR="force-app"
DELTA_DIR="delta"
MAPPING_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-repo-dir) APP_REPO_DIR="${2:-}"; shift 2 ;;
    --from) FROM_REF="${2:-}"; shift 2 ;;
    --to) TO_REF="${2:-}"; shift 2 ;;
    --source-dir) SOURCE_DIR="${2:-}"; shift 2 ;;
    --delta-dir) DELTA_DIR="${2:-}"; shift 2 ;;
    --mapping-file) MAPPING_FILE="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 2 ;;
  esac
done

if [[ -z "$APP_REPO_DIR" || -z "$FROM_REF" || -z "$TO_REF" ]]; then
  echo "Missing required args." >&2
  usage
  exit 2
fi

if [[ ! -d "$APP_REPO_DIR" ]]; then
  echo "--app-repo-dir does not exist: $APP_REPO_DIR" >&2
  exit 2
fi

GHO="${GITHUB_OUTPUT:-}"

write_output() {
  local key="$1"
  local val="$2"
  if [[ -n "$GHO" ]]; then
    echo "${key}=${val}" >> "$GHO"
  fi
}

echo "=== Delta/Test Planning ==="
echo "App repo dir: $APP_REPO_DIR"
echo "From: $FROM_REF"
echo "To:   $TO_REF"
echo "Source dir: $SOURCE_DIR"
echo "Delta dir:  $DELTA_DIR"
echo "Mapping override: ${MAPPING_FILE:-<auto-detect>}"

pushd "$APP_REPO_DIR" >/dev/null

git rev-parse --verify "$FROM_REF^{commit}" >/dev/null
git rev-parse --verify "$TO_REF^{commit}" >/dev/null

rm -rf "$DELTA_DIR"
mkdir -p "$DELTA_DIR"

SGD_IGNORE_ARGS=()
if [[ -f ".sgdignore" ]]; then
  echo "Found .sgdignore in Application repo; SGD will use it automatically."
fi

echo "Generating delta with sfdx-git-delta..."
sfdx-git-delta \
  --from "$FROM_REF" \
  --to "$TO_REF" \
  --output "$DELTA_DIR" \
  --source "$SOURCE_DIR" \
  --generate-delta

MANIFEST_PATH="${DELTA_DIR}/package/package.xml"
PRE_DESTRUCTIVE=""
POST_DESTRUCTIVE=""

if [[ -f "${DELTA_DIR}/destructiveChanges/destructiveChangesPre.xml" ]]; then
  PRE_DESTRUCTIVE="${DELTA_DIR}/destructiveChanges/destructiveChangesPre.xml"
elif [[ -f "${DELTA_DIR}/destructiveChanges/destructiveChanges.xml" ]]; then
  # Some SGD versions only output destructiveChanges.xml (treated as post destructive by sf).
  POST_DESTRUCTIVE="${DELTA_DIR}/destructiveChanges/destructiveChanges.xml"
elif [[ -f "${DELTA_DIR}/destructiveChanges/destructiveChangesPost.xml" ]]; then
  POST_DESTRUCTIVE="${DELTA_DIR}/destructiveChanges/destructiveChangesPost.xml"
fi

if [[ ! -f "$MANIFEST_PATH" ]]; then
  echo "SGD did not produce a manifest at $MANIFEST_PATH. Treating as empty delta."
  write_output "has_delta" "false"
  write_output "test_level" "NoTestRun"
  write_output "tests" ""
  write_output "apex_components" ""
  write_output "manifest_path" ""
  write_output "pre_destructive_path" ""
  write_output "post_destructive_path" ""
  popd >/dev/null
  exit 0
fi

echo "--- Changed metadata (delta folder) ---"
if [[ -d "${DELTA_DIR}/${SOURCE_DIR}" ]]; then
  (cd "$DELTA_DIR" && find "${SOURCE_DIR}" -type f -print | sed 's|^| - |') || true
else
  echo " - <none under ${SOURCE_DIR}>"
fi

HAS_MEMBERS="false"
if grep -q "<members>" "$MANIFEST_PATH"; then
  HAS_MEMBERS="true"
fi
if [[ -n "$PRE_DESTRUCTIVE" ]] || [[ -n "$POST_DESTRUCTIVE" ]]; then
  HAS_MEMBERS="true"
fi

if [[ "$HAS_MEMBERS" != "true" ]]; then
  echo "Empty delta (no <members> in package.xml and no destructive changes)."
  write_output "has_delta" "false"
  write_output "test_level" "NoTestRun"
  write_output "tests" ""
  write_output "apex_components" ""
  write_output "manifest_path" "$MANIFEST_PATH"
  write_output "pre_destructive_path" "$PRE_DESTRUCTIVE"
  write_output "post_destructive_path" "$POST_DESTRUCTIVE"
  popd >/dev/null
  exit 0
fi

DEVOPS_REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_SCRIPT="${DEVOPS_REPO_DIR}/scripts/sf-resolve-tests.mjs"

if [[ ! -f "$NODE_SCRIPT" ]]; then
  echo "Missing resolver script: $NODE_SCRIPT" >&2
  exit 1
fi

node "$NODE_SCRIPT" \
  --app-repo-dir "$APP_REPO_DIR" \
  --delta-dir "${APP_REPO_DIR}/${DELTA_DIR}" \
  --source-dir "$SOURCE_DIR" \
  --mapping-file "$MAPPING_FILE" \
  --manifest-path "${APP_REPO_DIR}/${MANIFEST_PATH}" \
  --pre-destructive-path "${PRE_DESTRUCTIVE:+${APP_REPO_DIR}/${PRE_DESTRUCTIVE}}" \
  --post-destructive-path "${POST_DESTRUCTIVE:+${APP_REPO_DIR}/${POST_DESTRUCTIVE}}"

popd >/dev/null


