#!/bin/sh
# Installs and runs the OpenBelt server: curl -fsSL __ORIGIN__/server | sh
# OPENBELT_SERVER_DIR picks where server files go (default ~/.local/share/openbelt/server).
# OPENBELT_INSTALL_DIR picks where the openbelt-server symlink goes (default ~/.local/bin).
# --dry-run downloads and verifies the archive without installing or starting it.
# --install-only installs openbelt-server without starting it.
set -eu
REPO="${OPENBELT_SERVER_REPO:-janedogco/openbelt}"
BASE="${OPENBELT_SERVER_BASE_URL:-https://github.com/$REPO/releases/latest/download}"

DRY=0
INSTALL_ONLY=0
for a do
  shift
  case "$a" in
    --dry-run) DRY=1 ;;
    --install-only) INSTALL_ONLY=1 ;;
    *) set -- "$@" "$a" ;;
  esac
done

OS="$(uname -s)"
ARCH="$(uname -m)"
if [ "$OS" = Darwin ] && [ "$ARCH" = x86_64 ]; then
  if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    ARCH=arm64
  fi
fi
case "$OS-$ARCH" in
  Linux-x86_64 | Linux-amd64) PLATFORM=linux-x64 ;;
  Linux-aarch64 | Linux-arm64) PLATFORM=linux-arm64 ;;
  Darwin-arm64) PLATFORM=darwin-arm64 ;;
  Darwin-x86_64) PLATFORM=darwin-x64 ;;
  *)
    echo "openbelt-server: unsupported platform $OS $ARCH. See https://github.com/$REPO/blob/main/docs/running.md" >&2
    exit 1 ;;
esac

if [ -n "${OPENBELT_INSTALL_DIR:-}" ]; then
  BIN_DIR="$OPENBELT_INSTALL_DIR"
elif [ -n "${XDG_BIN_HOME:-}" ]; then
  case "$XDG_BIN_HOME" in
    /*) BIN_DIR="$XDG_BIN_HOME" ;;
    *) BIN_DIR="$HOME/.local/bin" ;;
  esac
else
  BIN_DIR="$HOME/.local/bin"
fi

SERVER_DIR="${OPENBELT_SERVER_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/openbelt/server}"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/openbelt-server.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

SUMS="$WORK/SHA256SUMS"
if ! curl -fsSL "$BASE/SHA256SUMS" -o "$SUMS" 2>"$WORK/err"; then
  cat "$WORK/err" >&2
  echo "openbelt-server: no release found at $BASE/SHA256SUMS (see https://github.com/$REPO/releases or docs/running.md for Docker and source installs)" >&2
  exit 1
fi

LINE="$(grep -E "^[0-9a-f]{64}[[:space:]]+openbelt-server-[A-Za-z0-9._-]+-${PLATFORM}\.tar\.gz$" "$SUMS" | head -n 1 || true)"
if [ -z "$LINE" ]; then
  echo "openbelt-server: no release archive for $PLATFORM in $BASE/SHA256SUMS (use Docker or run from source: https://github.com/$REPO/blob/main/docs/running.md)" >&2
  exit 1
fi

WANT="$(printf '%s\n' "$LINE" | awk '{print $1}')"
ARCHIVE="$(printf '%s\n' "$LINE" | awk '{print $2}')"
case "$ARCHIVE" in
  */* | *..*)
    echo "openbelt-server: invalid archive name $ARCHIVE" >&2
    exit 1 ;;
esac

TAR="$WORK/$ARCHIVE"
echo "Downloading $ARCHIVE..."
if ! curl -fsSL "$BASE/$ARCHIVE" -o "$TAR" 2>"$WORK/err"; then
  cat "$WORK/err" >&2
  echo "openbelt-server: couldn't download $BASE/$ARCHIVE; nothing was installed" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  GOT="$(sha256sum "$TAR" | cut -d' ' -f1)"
else
  GOT="$(shasum -a 256 "$TAR" | cut -d' ' -f1)"
fi
if [ "$GOT" != "$WANT" ]; then
  echo "openbelt-server: download doesn't match SHA256SUMS ($GOT, not $WANT); nothing was installed" >&2
  exit 1
fi
echo "Downloaded, sha256 checked"

NAME="${ARCHIVE%.tar.gz}"
if [ "$DRY" = 1 ]; then
  echo "Dry run: would install $NAME into $SERVER_DIR and link $BIN_DIR/openbelt-server"
  exit 0
fi

mkdir -p "$SERVER_DIR" "$BIN_DIR"
STAGE="$WORK/unpack"
mkdir -p "$STAGE"
tar -xzf "$TAR" -C "$STAGE"

if [ ! -f "$STAGE/$NAME/openbelt-server" ]; then
  echo "openbelt-server: archive $ARCHIVE does not contain $NAME/openbelt-server" >&2
  exit 1
fi

DEST="$SERVER_DIR/$NAME"
if [ -e "$DEST" ]; then
  rm -rf "$DEST"
fi
mv "$STAGE/$NAME" "$DEST"
chmod 755 "$DEST/openbelt-server"
ln -sfn "$DEST" "$SERVER_DIR/current"
ln -sfn "$SERVER_DIR/current/openbelt-server" "$BIN_DIR/openbelt-server"

case "$BIN_DIR" in
  "$HOME"/*) SHOWN="~${BIN_DIR#"$HOME"}/openbelt-server" ;;
  *) SHOWN="$BIN_DIR/openbelt-server" ;;
esac
echo "Installed $SHOWN"

if [ "$INSTALL_ONLY" = 1 ]; then
  exit 0
fi

PORT="${OPENBELT_PORT:-1337}"
WORKSPACE="${OPENBELT_DEFAULT_WORKSPACE:-acme}"
URL="http://${WORKSPACE}.localhost:${PORT}"
echo "Starting OpenBelt at $URL"
echo "Connect local agents: curl -fsSL $URL/install | sh"

trap - EXIT
rm -rf "$WORK"
OPENBELT_SIGNIN="${OPENBELT_SIGNIN:-off}" exec "$BIN_DIR/openbelt-server" "$@"
