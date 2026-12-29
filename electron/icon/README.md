The app icons (macOS `.icns`, Windows `.ico`; Linux converts the `.icns`). Dec 29 2026: the AASC robot at its keyboard, in a room whose colour names the edition.

| File | Edition | Room |
|---|---|---|
| `icon.*` | Full | blue |
| `icon-lite.*` | Lite | green |
| `icon-client.*` | Full Client | yellow |
| `icon-lite-client.*` | Lite Client | purple |

At 32 px and below each file holds the flat head of `static/favicon.svg` on the edition's colour, because the scene blurs there. macOS frames follow Apple's grid: an 824 px tile on a 1024 px clear canvas.

The menu bar and notification area icon is data in `electron/trayIcon.ts`: a package holds no icon folder.
