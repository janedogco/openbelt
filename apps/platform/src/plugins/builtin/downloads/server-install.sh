#!/bin/sh
# Installs and starts the OpenBelt server: curl -fsSL __ORIGIN__/server | sh
# OPENBELT_SERVER_DIR picks where server files go (default ~/.local/share/openbelt/server).
# OPENBELT_INSTALL_DIR picks where openbelt-server (and openbelt) symlinks go (default ~/.local/bin).
# --dry-run downloads and verifies the archive without installing or starting it.
# --install-only installs openbelt-server without starting it.
# --foreground runs the server in the foreground instead of as a background daemon.
# --no-agents skips connecting local AI agents after starting the server.
set -eu
REPO="${OPENBELT_SERVER_REPO:-janedogco/openbelt}"
BASE="${OPENBELT_SERVER_BASE_URL:-https://github.com/$REPO/releases/latest/download}"

DRY=0
INSTALL_ONLY=0
FOREGROUND=0
NO_AGENTS=0
for a do
  shift
  case "$a" in
    --dry-run) DRY=1 ;;
    --install-only) INSTALL_ONLY=1 ;;
    --foreground) FOREGROUND=1 ;;
    --no-agents) NO_AGENTS=1 ;;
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
  Linux-x86_64 | Linux-amd64) PLATFORM=linux-x64; CLI_TARGET=x86_64-unknown-linux-musl ;;
  Linux-aarch64 | Linux-arm64) PLATFORM=linux-arm64; CLI_TARGET=aarch64-unknown-linux-musl ;;
  Darwin-arm64) PLATFORM=darwin-arm64; CLI_TARGET=aarch64-apple-darwin ;;
  Darwin-x86_64) PLATFORM=darwin-x64; CLI_TARGET=x86_64-apple-darwin ;;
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
E=$(printf '\033')

# The animation: only on a terminal that can draw it.
FANCY=0
if [ -t 1 ] && [ "${TERM:-dumb}" != dumb ] && [ -z "${NO_COLOR:-}" ]; then
  size=$(stty size </dev/tty 2>/dev/null || echo "24 80")
  ROWS=${size% *}
  COLS=${size#* }
  [ "$ROWS" -ge 12 ] && [ "$COLS" -ge 24 ] && FANCY=1
fi

DL=
SCREEN=0
leave() {
  if [ "$SCREEN" = 1 ]; then printf '%s[0m%s[?25h%s[?1049l' "$E" "$E" "$E"; SCREEN=0; fi
}
trap 'leave; rm -rf "$WORK"' EXIT
trap '[ -n "$DL" ] && kill "$DL" 2>/dev/null; exit 130' INT TERM

SUMS="$WORK/SHA256SUMS"
META="$WORK/meta"

download_release() {
  if ! curl -fsSL "$BASE/SHA256SUMS" -o "$SUMS" 2>"$WORK/err"; then
    printf 'sums\n' >"$WORK/fail"
    return 1
  fi

  LINE="$(grep -E "^[0-9a-f]{64}[[:space:]]+openbelt-server-[A-Za-z0-9._-]+-${PLATFORM}\.tar\.gz$" "$SUMS" | head -n 1 || true)"
  if [ -z "$LINE" ]; then
    printf 'platform\n' >"$WORK/fail"
    return 1
  fi

  WANT="$(printf '%s\n' "$LINE" | awk '{print $1}')"
  ARCHIVE="$(printf '%s\n' "$LINE" | awk '{print $2}')"
  case "$ARCHIVE" in
    */* | *..*)
      printf 'invalid:%s\n' "$ARCHIVE" >"$WORK/fail"
      return 1 ;;
  esac

  printf '%s\n%s\n' "$WANT" "$ARCHIVE" >"$META"
  if ! curl -fsSL "$BASE/$ARCHIVE" -o "$WORK/$ARCHIVE" 2>"$WORK/err"; then
    printf 'archive:%s\n' "$ARCHIVE" >"$WORK/fail"
    return 1
  fi
}

download_release &
DL=$!

# The mark (brand/logo/slot.svg) as a 6x6 grid of tiles, row,column; its slot is the empty middle left.
MARK="5,0 5,1 5,2 5,3 5,4 5,5 4,0 4,1 4,2 4,3 4,4 4,5 3,4 3,5 2,4 2,5 1,0 1,1 1,2 1,3 1,4 1,5 0,0 0,1 0,2 0,3 0,4 0,5"
FALL=6

animate() {
  S=1; TILE=██; BLANK='  '
  if [ "$ROWS" -ge 24 ] && [ "$COLS" -ge 48 ]; then S=2; TILE=████; BLANK='    '; fi
  W=$((2 * S))
  TOP=$(( (ROWS - 6 * S - 4) / 2 + 1 ))
  LEFT=$(( (COLS - 6 * W) / 2 + 1 ))

  printf '%s[?1049h%s[?25l%s[2J' "$E" "$E" "$E"
  SCREEN=1

  # Tiles fall into place, a column at a time, the bottom of each first.
  f=0
  while [ "$f" -le $((5 + 10 + FALL)) ]; do
    out=
    for p in $MARK; do
      r=${p%,*}; c=${p#*,}
      k=$(( f - c - (5 - r) * 2 ))
      [ "$k" -lt 0 ] || [ "$k" -gt "$FALL" ] && continue
      x=$(( LEFT + c * W ))
      y=$(( TOP + (r - FALL + k) * S ))
      if [ "$k" -gt 0 ]; then
        o=$(( y - S )); j=0
        while [ "$j" -lt "$S" ]; do
          [ $((o + j)) -ge 1 ] && out="$out$E[$((o + j));${x}H$BLANK"
          j=$((j + 1))
        done
      fi
      out="$out$E[38;5;244m"
      j=0
      while [ "$j" -lt "$S" ]; do
        [ $((y + j)) -ge 1 ] && out="$out$E[$((y + j));${x}H$TILE"
        j=$((j + 1))
      done
    done
    printf '%s' "$out"
    sleep 0.03
    f=$((f + 1))
  done
  sleep 0.15

  # They become the mark.
  out="$E[39m"
  for p in $MARK; do
    r=${p%,*}; c=${p#*,}; j=0
    while [ "$j" -lt "$S" ]; do
      out="$out$E[$((TOP + r * S + j));$((LEFT + c * W))H$TILE"
      j=$((j + 1))
    done
  done
  printf '%s' "$out"
  sleep 0.12

  word=OpenBelt; typed=
  printf '%s[1m' "$E"
  while [ -n "$word" ]; do
    rest=${word#?}; typed="$typed${word%"$rest"}"; word=$rest
    printf '%s[%s;%sH%s' "$E" $((TOP + 6 * S + 1)) $(( (COLS - 8) / 2 + 1 )) "$typed"
    sleep 0.04
  done
  printf '%s[0m' "$E"
  sleep 0.25

  i=0
  while kill -0 "$DL" 2>/dev/null; do
    set -- ⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏
    shift $((i % 10))
    printf '%s[%s;%sH%s[2m%s Downloading server%s[0m' "$E" $((TOP + 6 * S + 3)) $(( (COLS - 20) / 2 + 1 )) "$E" "$1" "$E"
    i=$((i + 1))
    sleep 0.08
  done
  leave
}

say() {
  if [ "$FANCY" = 1 ]; then printf '  %s[32m✓%s[0m %s\n' "$E" "$E" "$1"; else echo "$1"; fi
}

if [ "$FANCY" = 1 ]; then
  animate
  printf '\n  ██████\n      ██\n  ██████\n\n'
else
  echo "Downloading OpenBelt server ($PLATFORM)..."
fi

if ! wait "$DL"; then
  DL=
  FAIL="$(cat "$WORK/fail" 2>/dev/null || echo sums)"
  [ -s "$WORK/err" ] && cat "$WORK/err" >&2
  case "$FAIL" in
    sums)
      echo "openbelt-server: no release found at $BASE/SHA256SUMS (see https://github.com/$REPO/releases or docs/running.md for Docker and source installs)" >&2 ;;
    platform)
      echo "openbelt-server: no release archive for $PLATFORM in $BASE/SHA256SUMS (use Docker or run from source: https://github.com/$REPO/blob/main/docs/running.md)" >&2 ;;
    invalid:*)
      echo "openbelt-server: invalid archive name ${FAIL#invalid:}" >&2 ;;
    archive:*)
      echo "openbelt-server: couldn't download $BASE/${FAIL#archive:}; nothing was installed" >&2 ;;
    *)
      echo "openbelt-server: download failed; nothing was installed" >&2 ;;
  esac
  exit 1
fi
DL=

WANT="$(sed -n '1p' "$META")"
ARCHIVE="$(sed -n '2p' "$META")"
TAR="$WORK/$ARCHIVE"

if command -v sha256sum >/dev/null 2>&1; then
  GOT="$(sha256sum "$TAR" | cut -d' ' -f1)"
else
  GOT="$(shasum -a 256 "$TAR" | cut -d' ' -f1)"
fi
if [ "$GOT" != "$WANT" ]; then
  echo "openbelt-server: download doesn't match SHA256SUMS ($GOT, not $WANT); nothing was installed" >&2
  exit 1
fi
say "Downloaded, sha256 checked"

NAME="${ARCHIVE%.tar.gz}"
if [ "$DRY" = 1 ]; then
  say "Dry run: would install $NAME into $SERVER_DIR and link $BIN_DIR/openbelt-server"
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
  "$HOME"/*) SHOWN_DIR="~${BIN_DIR#"$HOME"}" ;;
  *) SHOWN_DIR="$BIN_DIR" ;;
esac
say "Installed $SHOWN_DIR/openbelt-server"

BUNDLED_CLI="$DEST/apps/cli/dist/openbelt-$CLI_TARGET"
CLI_RUN=""
if [ -f "$BUNDLED_CLI" ]; then
  chmod 755 "$BUNDLED_CLI"
  if [ ! -e "$BIN_DIR/openbelt" ] && [ ! -L "$BIN_DIR/openbelt" ]; then
    cp "$BUNDLED_CLI" "$BIN_DIR/openbelt"
    chmod 755 "$BIN_DIR/openbelt"
    say "Installed $SHOWN_DIR/openbelt"
  fi
fi
if [ -x "$BIN_DIR/openbelt" ]; then
  CLI_RUN="$BIN_DIR/openbelt"
elif command -v openbelt >/dev/null 2>&1; then
  CLI_RUN="$(command -v openbelt)"
elif [ -x "$BUNDLED_CLI" ]; then
  CLI_RUN="$BUNDLED_CLI"
fi

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *)
    if [ "$FANCY" = 1 ]; then
      printf '  %s[2mAdd to your PATH: export PATH="%s:$PATH"%s[0m\n' "$E" "$BIN_DIR" "$E"
    else
      echo "Add to your PATH: export PATH=\"$BIN_DIR:\$PATH\""
    fi ;;
esac

if [ "$INSTALL_ONLY" = 1 ]; then
  exit 0
fi

[ "$FANCY" = 1 ] && echo
trap - EXIT
rm -rf "$WORK"

if [ "$FOREGROUND" = 1 ]; then
  OPENBELT_SIGNIN="${OPENBELT_SIGNIN:-local}" exec "$BIN_DIR/openbelt-server" "$@"
fi

OPENBELT_SIGNIN="${OPENBELT_SIGNIN:-local}" "$BIN_DIR/openbelt-server" start

if [ "$NO_AGENTS" = 0 ] && [ -n "$CLI_RUN" ] && [ -x "$CLI_RUN" ]; then
  STATUS_JSON="$("$BIN_DIR/openbelt-server" status --json 2>/dev/null || true)"
  URL="$(printf '%s\n' "$STATUS_JSON" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')"
  if [ -n "$URL" ] && [ -t 1 ] && (exec </dev/tty) 2>/dev/null; then
    { TTY_PATH=$(tty <&3 2>/dev/null) || TTY_PATH=/dev/tty; } 3<&1
    CRED_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/openbelt/credentials.json"
    EXISTING_URL=""
    if [ -f "$CRED_FILE" ]; then
      EXISTING_URL="$(sed -n 's/.*"url"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$CRED_FILE" | head -n 1 || true)"
    fi
    DO_CONNECT=1
    if [ -n "$EXISTING_URL" ] && [ "$EXISTING_URL" != "$URL" ]; then
      echo
      printf 'Connect local agents to %s? (currently %s) [y/N] ' "$URL" "$EXISTING_URL"
      ANS=""
      read -r ANS <"$TTY_PATH" || true
      case "$ANS" in
        y | Y | yes | YES) DO_CONNECT=1 ;;
        *) DO_CONNECT=0 ;;
      esac
    fi
    if [ "$DO_CONNECT" = 1 ]; then
      TOKEN="$("$BIN_DIR/openbelt-server" token 2>/dev/null || true)"
      if [ -n "$TOKEN" ]; then
        echo
        OPENBELT_FROM="$URL" "$CLI_RUN" install "$URL" --token "$TOKEN" <"$TTY_PATH" || true
      fi
    fi
  elif [ -n "$URL" ]; then
    # No terminal to ask on (a pipe, CI, an agent's shell): say the step this skips.
    case ":$PATH:" in
      *":${CLI_RUN%/*}:"*) echo "Connect an agent: openbelt install $URL" ;;
      *) echo "Connect an agent: $CLI_RUN install $URL" ;;
    esac
  fi
fi
