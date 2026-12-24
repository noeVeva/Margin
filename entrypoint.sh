#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

if ! command -v node >/dev/null || ! command -v npm >/dev/null || ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 13) ? 0 : 1)'; then
  printf '%s\n' 'Margin requires Node.js 22.13+ and npm. Install a current Node.js LTS release, then retry.' >&2
  exit 1
fi

case "${1:-start}" in
  start)
    npm ci --omit=dev --no-audit --no-fund
    exec node server.mjs
    ;;
  test)
    npm ci --no-audit --no-fund
    exec npm test
    ;;
  browser)
    npm ci --no-audit --no-fund
    if [[ -z "${CHROMIUM_EXECUTABLE:-}" && -z "${MARGIN_CHROMIUM_MODULE:-}" ]]; then
      npm exec -- playwright install chromium
    fi
    exec npm run test:browser
    ;;
  *) printf '%s\n' 'Usage: bash entrypoint.sh [start|test|browser]' >&2; exit 2 ;;
esac
