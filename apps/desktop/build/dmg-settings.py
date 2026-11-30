# dmgbuild settings for OpenBelt Desktop's DMG window (package-mac.mjs passes -D app=... -D background=...).
# Icon centres match the arrow and note drawn by dmg-background.sh.
import os.path

app = defines["app"]
app_name = os.path.basename(app)

format = "UDZO"
files = [app]
symlinks = {"Applications": "/Applications"}
hide_extensions = [app_name]

background = defines["background"]
window_rect = ((200, 160), (600, 372))  # 340 pt of content under the 32 pt title bar (macOS 26)
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False

icon_size = 128
text_size = 13
icon_locations = {
    app_name: (150, 150),
    "Applications": (450, 150),
}
