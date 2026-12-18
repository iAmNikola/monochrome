#!/usr/bin/env bash
# Poll GitHub Actions for the Android APK workflow; exit 1 on failure, 0 on success.
set -euo pipefail
REPO="${1:-iAmNikola/monochrome}"
MAX_ATTEMPTS="${2:-40}"
SLEEP_SECS="${3:-20}"
API="https://api.github.com/repos/${REPO}/actions/workflows/android-release.yml/runs?per_page=1"

for ((i = 1; i <= MAX_ATTEMPTS; i++)); do
  json=$(curl -sfL "$API")
  status=$(echo "$json" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')).workflow_runs[0]; console.log(r.status)")
  conclusion=$(echo "$json" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')).workflow_runs[0]; console.log(r.conclusion||'')")
  url=$(echo "$json" | node -e "const r=JSON.parse(require('fs').readFileSync(0,'utf8')).workflow_runs[0]; console.log(r.html_url)")
  echo "[$i/$MAX_ATTEMPTS] $status ${conclusion:+(}$conclusion${conclusion:+)}"
  if [[ "$status" == "completed" ]]; then
    if [[ "$conclusion" == "success" ]]; then
      echo "OK: $url"
      exit 0
    fi
    echo "FAILED: $url"
    exit 1
  fi
  sleep "$SLEEP_SECS"
done
echo "Timed out waiting for workflow"
exit 2