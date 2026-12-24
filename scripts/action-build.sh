#!/usr/bin/env bash
# The build step of action.yml: builds the command from this checkout.
set -euo pipefail
cd "$(dirname "$0")/.."

node -e 'process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)' || {
  echo '::error title=onrecord::Node.js 20 or newer is needed. Add actions/setup-node before this step.'
  exit 2
}
# --include=dev: the compiler is needed even when the job sets NODE_ENV=production.
npm ci --ignore-scripts --include=dev --no-audit --no-fund -w @onrecord/core -w @onrecord/cli
npm run build -w @onrecord/core -w @onrecord/cli
echo "cli=$(node -p 'require("node:path").resolve("packages/cli/bin/onrecord.js")')" >>"$GITHUB_OUTPUT"
