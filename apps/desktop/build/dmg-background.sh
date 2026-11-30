#!/usr/bin/env bash
# Render the DMG window's background: a white 600x340 canvas with a grey arrow between the two icons
# and "Drag to Applications" under them, at 1x and 2x. Needs ImageMagick 7 and woff2_decompress.
# White, not see-through: Finder draws a picture background over white in Light and Dark Mode alike.
# The icon spots and window size live in dmg-settings.py; keep the two in step.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cp "$here/../../../brand/fonts/inter.woff2" "$tmp/inter.woff2"
woff2_decompress "$tmp/inter.woff2" >/dev/null
grey="#8e8e93"

render() {
  local s=$1 out=$2
  magick -size $((600 * s))x$((340 * s)) xc:white \
    -fill none -stroke "$grey" -strokewidth $((s * 3 / 2)) \
    -draw "line $((266 * s)),$((150 * s)) $((334 * s)),$((150 * s))" \
    -draw "polyline $((327 * s)),$((144 * s)) $((334 * s)),$((150 * s)) $((327 * s)),$((156 * s))" \
    -stroke none -fill "$grey" -font "$tmp/inter.ttf" -pointsize $((13 * s)) \
    -gravity north -annotate +0+$((276 * s)) "Drag to Applications" \
    -depth 8 "$out"
}

render 1 "$here/dmg-background.png"
render 2 "$here/dmg-background@2x.png"
