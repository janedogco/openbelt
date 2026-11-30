#!/bin/sh
# Installs the openbelt CLI and signs you in: curl -fsSL __ORIGIN__/install | sh
# OPENBELT_INSTALL_DIR picks where it goes (default ~/.local/bin). --dry-run plays it all, downloads and checks the CLI,
# and installs nothing. Other arguments go on to openbelt install.
set -eu
ORIGIN='__ORIGIN__'
SIGN_IN_HERE=__SIGN_IN_HERE__

DRY=0
for a do
  shift
  if [ "$a" = --dry-run ]; then DRY=1; else set -- "$@" "$a"; fi
done
[ "$SIGN_IN_HERE" = 1 ] && set -- "$ORIGIN" "$@"

OS="$(uname -s)"
ARCH="$(uname -m)"
if [ "$OS" = Darwin ] && [ "$ARCH" = x86_64 ]; then
  if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    ARCH=arm64
  fi
fi
case "$OS-$ARCH" in
  Darwin-arm64) T=aarch64-apple-darwin ;;
  Darwin-x86_64) T=x86_64-apple-darwin ;;
  Linux-x86_64 | Linux-amd64) T=x86_64-unknown-linux-musl ;;
  Linux-aarch64 | Linux-arm64) T=aarch64-unknown-linux-musl ;;
  *)
    echo "openbelt: there's no build for $OS $ARCH here. On Windows, download $ORIGIN/_cli/openbelt-x86_64-pc-windows-gnu.exe" >&2
    exit 1 ;;
esac

if [ -n "${OPENBELT_INSTALL_DIR:-}" ]; then
  DIR="$OPENBELT_INSTALL_DIR"
elif [ -n "${XDG_BIN_HOME:-}" ]; then
  case "$XDG_BIN_HOME" in
    /*) DIR="$XDG_BIN_HOME" ;;
    *) DIR="$HOME/.local/bin" ;;
  esac
else
  DIR="$HOME/.local/bin"
fi
if [ "$DRY" = 1 ]; then
  TMP="$(mktemp "${TMPDIR:-/tmp}/openbelt.XXXXXX")"
else
  mkdir -p "$DIR"
  TMP="$(mktemp "$DIR/.openbelt.XXXXXX")"
fi
SUM="$TMP.sha256"
ERR="$TMP.err"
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
trap 'leave; rm -f "$TMP" "$SUM" "$ERR"' EXIT
trap '[ -n "$DL" ] && kill "$DL" 2>/dev/null; exit 130' INT TERM

(curl -fsSL "$ORIGIN/_cli/openbelt-$T" -o "$TMP" && curl -fsSL "$ORIGIN/_cli/openbelt-$T.sha256" -o "$SUM") 2>"$ERR" &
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
  sleep 0.35

  # A slow network: a spinner until the download ends.
  i=0
  while kill -0 "$DL" 2>/dev/null; do
    set -- ⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏
    shift $((i % 10))
    printf '%s[%s;%sH%s[2m%s Downloading%s[0m' "$E" $((TOP + 6 * S + 3)) $(( (COLS - 13) / 2 + 1 )) "$E" "$1" "$E"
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
  printf '\n  ██████\n      ██  %s[1mOpenBelt%s[0m\n  ██████\n\n' "$E" "$E"
fi

if ! wait "$DL"; then
  DL=
  cat "$ERR" >&2
  echo "openbelt: couldn't download $ORIGIN/_cli/openbelt-$T; nothing was installed" >&2
  exit 1
fi
DL=

WANT="$(cat "$SUM")"
if command -v sha256sum >/dev/null 2>&1; then GOT="$(sha256sum "$TMP" | cut -d' ' -f1)"; else GOT="$(shasum -a 256 "$TMP" | cut -d' ' -f1)"; fi
if [ "$GOT" != "$WANT" ]; then
  echo "openbelt: the download doesn't match its sha256 ($GOT, not $WANT); nothing was installed" >&2
  exit 1
fi
say "Downloaded, sha256 checked"

case "$DIR" in
  "$HOME"/*) SHOWN="~${DIR#"$HOME"}/openbelt" ;;
  *) SHOWN="$DIR/openbelt" ;;
esac

if [ "$DRY" = 1 ]; then
  say "Dry run: nothing installed"
  if [ "$FANCY" = 1 ]; then
    printf '    %s[2mWould install %s,\n    then run openbelt install%s[0m\n' "$E" "$SHOWN" "$E"
  else
    echo "Would install $SHOWN, then run openbelt install"
  fi
  exit 0
fi

chmod 755 "$TMP"
mv "$TMP" "$DIR/openbelt"
say "Installed $SHOWN"
case ":$PATH:" in
  *":$DIR:"*) ;;
  *) echo "Add it to your PATH: export PATH=\"$DIR:\$PATH\"" ;;
esac
[ "$FANCY" = 1 ] && echo
trap - EXIT
rm -f "$SUM" "$ERR"
if [ -t 1 ] && (exec </dev/tty) 2>/dev/null; then
  { TTY_PATH=$(tty <&3 2>/dev/null) || TTY_PATH=/dev/tty; } 3<&1
  OPENBELT_FROM="$ORIGIN" exec "$DIR/openbelt" install "$@" <"$TTY_PATH"
else
  OPENBELT_FROM="$ORIGIN" exec "$DIR/openbelt" install "$@"
fi
