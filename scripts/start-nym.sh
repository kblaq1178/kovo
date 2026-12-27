#!/usr/bin/env bash
# Starts the official Nym SOCKS5 client for Kovo on 127.0.0.1:1080.
#   bash scripts/start-nym.sh [--provider <address>] [--id kovo] [--port 1080] [--reinit] [--skip-provider-check]
# Run from the repository root. Stop with Ctrl+C.
# On Windows, use scripts/start-nym-wsl.ps1 instead: it picks/checks the provider on the Windows
# side (where Kovo's node_modules were installed) and runs this script inside WSL2.
set -euo pipefail

PROVIDER=""; ID="kovo"; PORT=1080; REINIT=0; SKIP_CHECK=0
EXPECTED_VERSION="1.1.91"
RELEASE_URL="https://github.com/nymtech/nym/releases/tag/nym-binaries-v2026.24-kyoto"
while [ $# -gt 0 ]; do
  case "$1" in
    --provider) PROVIDER="$2"; shift 2 ;;
    --id) ID="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --reinit) REINIT=1; shift ;;
    --skip-provider-check) SKIP_CHECK=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 64 ;;
  esac
done

CLIENT="${NYM_SOCKS5_CLIENT:-$(command -v nym-socks5-client || true)}"
if [ -z "$CLIENT" ] || [ ! -x "$CLIENT" ]; then
  echo "nym-socks5-client was not found. Install version $EXPECTED_VERSION from $RELEASE_URL" >&2
  echo "and put it on PATH, or set NYM_SOCKS5_CLIENT to its full path." >&2
  exit 1
fi
if ! "$CLIENT" --no-banner --version | grep -q "$EXPECTED_VERSION"; then
  echo "Warning: expected nym-socks5-client $EXPECTED_VERSION; found:" >&2
  "$CLIENT" --no-banner --version >&2 || true
fi

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLIENT_DIR="${NYM_HOME_DIR:-$HOME}/.nym/socks5-clients/$ID"
CONFIG_FILE="$CLIENT_DIR/config/config.toml"

if [ "$REINIT" = 1 ] || [ ! -f "$CONFIG_FILE" ]; then
  if [ -z "$PROVIDER" ] && [ "$SKIP_CHECK" = 1 ]; then
    echo "No provider given. Pass --provider <address> (start-nym-wsl.ps1 does this for you)." >&2
    exit 1
  fi
  if [ -z "$PROVIDER" ]; then
    echo "Finding a current Network Requester provider through Harbourmaster..."
    PROVIDER="$(cd "$REPO_ROOT" && npx --yes tsx scripts/nym-provider.ts | tail -n 1)"
  fi
  if [ "$REINIT" = 1 ] && [ -d "$CLIENT_DIR" ]; then
    echo "Re-initializing client '$ID' with a new provider."
    rm -rf "$CLIENT_DIR"
  fi
  "$CLIENT" --no-banner init --id "$ID" --provider "$PROVIDER" --host 127.0.0.1 --port "$PORT"
else
  SAVED="$(sed -n "s/^[[:space:]]*provider_mix_address[[:space:]]*=[[:space:]]*'\([^']*\)'.*/\1/p" "$CONFIG_FILE" | head -n 1)"
  if [ -n "$SAVED" ] && [ "$SKIP_CHECK" = 0 ]; then
    set +e
    (cd "$REPO_ROOT" && npx --yes tsx scripts/nym-provider.ts --check "$SAVED")
    rc=$?
    set -e
    if [ "$rc" = 2 ]; then
      echo "The saved provider is no longer current. Run again with --reinit to pick a new one." >&2
    fi
  fi
fi

echo
echo "Starting nym-socks5-client on socks5h://127.0.0.1:$PORT (Ctrl+C to stop)."
echo "In another terminal, confirm live Nym (the two IPs must differ):"
echo "  curl https://api.ipify.org?format=json"
echo "  curl --socks5-hostname 127.0.0.1:$PORT https://api.ipify.org?format=json"
echo
exec "$CLIENT" --no-banner run --id "$ID" --host 127.0.0.1 --port "$PORT"
