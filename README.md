# LTE Monitor for Huawei E5776

**English** | [Русский](README.ru.md)

LTE Monitor is a private, local-first dashboard for older Huawei E5776/HiLink mobile routers. It combines the status values exposed by the router, current traffic rates, route checks, history charts, battery information, and a customizable node-like layout in one Windows-friendly application.

The runtime uses only the Python standard library. A release EXE bundles Python and the web interface with PyInstaller, so end users do not need Python, Node.js, or extra packages.

## Highlights

- LTE network type, connection state, coarse signal level, and connected Wi-Fi clients;
- current download/upload rate, session totals, and connection duration;
- router battery percentage, hardware level, and charging state;
- ICMP and TCP route checks for the router, Cloudflare, Google, and Yandex;
- speed, latency, and signal history with tooltips and outlier-safe scaling;
- automatic diagnostics that distinguish ICMP filtering from a real outage;
- CSV history export;
- responsive masonry layout with persistent drag-and-drop ordering;
- named universal dashboard groups: combine metrics, charts, diagnostics, route panels, and history into movable multi-row collections;
- hybrid route workspace: reorder targets, detach them, merge detached nodes into new groups, split them again, and drag them back;
- route panels automatically shrink and grow from one to four card widths as their contents change.

Detached route groups keep the original **Route checks / ICMP + TCP without false alarms** context as well as every target name, address, protocol result, and live status. Route layout data saved by version 1.5 and universal groups saved by version 1.7 are migrated automatically.

## How it works

1. The local Python server polls two read-only Huawei endpoints:
   - `/api/monitoring/status`
   - `/api/monitoring/traffic-statistics`
2. It measures ICMP and TCP latency in parallel. TCP checks remain useful when an operator or remote host filters ICMP.
3. The browser dashboard fetches snapshots from `127.0.0.1`, updates the charts, and stores only the UI layout in browser local storage.
4. The server keeps a bounded in-memory history for the current process and can export it as CSV.

The server binds to `127.0.0.1` by default. It is not exposed to other devices on the LAN.

## Layout editor

Press `⠿` in the top toolbar to enable edit mode.

- Drag any main panel to reorder the masonry dashboard.
- Drop the center of any panel onto another panel to create a universal dashboard group. Dropping near an edge keeps the normal reorder behavior.
- Drop a panel onto an existing dashboard group to add it, or drop one complete group onto another to merge them.
- Use `✎` in a group header to assign a custom name. Press `Enter` or click outside the field to save it; `Escape` cancels the current edit.
- Inside a group, drop on the left or right side of a panel to reorder it in the current row. Drop on the top or bottom side to create or move it into a row above or below.
- Use `↗` to pull out one panel, or press **Разгруппировать** to release the complete group.
- Universal groups preserve each panel exactly as it was, calculate their width from the widest row, automatically shrink or grow with their contents, and persist names and row layout in local storage.
- Drag route cards inside the route group to reorder them.
- Use `↗` or drag a route card outside the group to create a standalone node.
- Drop one detached route panel onto another to merge them into one group.
- Reorder cards inside a detached group, move a card between groups, or drag it out to split it again.
- Press `↩` on a card to return only that route; press `↩ Вся группа` to return the complete group.
- Drag a card or complete detached group back onto the main route panel.
- The main and detached panels automatically use 1/4, 1/2, 3/4, or full width according to their card count on wide screens.
- Route-card groups remain independent from universal dashboard groups: dropping into the route-card area merges routes; dropping panel-to-panel groups the complete panels.
- Press **Reset** to restore the default main and nested layouts.

The main order, universal dashboard groups, route groups, and both nested orders survive application restarts in the same browser profile.

## Router compatibility and signal limitation

The project is designed around the Huawei E5776 firmware family and its older XML HiLink API. Other Huawei models may work when they expose compatible endpoints, but they are not currently tested.

On the tested E5776 WebUI `12.003.03.07.03`, `/api/device/signal` returns Huawei error `100002`. Therefore exact RSRP, RSRQ, and SINR are unavailable to the application. LTE Monitor reports the coarse `SignalIcon`/`SignalStrength` values returned by `/api/monitoring/status` instead of inventing precision.

## Privacy and security

- No cloud service, analytics, account, or telemetry is used.
- The application does not request IMEI, IMSI, phone number, SMS, contacts, or SIM settings.
- Router reads are limited to monitoring endpoints.
- The local HTTP server adds a restrictive Content Security Policy and listens only on loopback by default.
- The router URL and polling preferences are stored locally.

## Run from source

Requirements: Python 3.10 or newer and a computer connected to the router's Wi-Fi/LAN.

On Windows, double-click `start.bat`, or run:

```powershell
py -3 app.py
```

Useful options:

```powershell
py -3 app.py --port 8765 --no-browser
```

The dashboard opens at `http://127.0.0.1:8765`.

## Build the Windows EXE

Install a current 64-bit Python for Windows, enable **Add Python to PATH**, then double-click:

```text
build-exe.bat
```

The script creates an isolated build environment, installs the pinned PyInstaller version, and writes:

```text
dist\LTE-Monitor.exe
```

The EXE stores its settings in `%LOCALAPPDATA%\LTE Monitor\settings.json`. A locally built unsigned EXE may trigger Microsoft SmartScreen; code signing is required for trusted public distribution.

## GitHub Actions

- `CI` runs unit tests, Python bytecode compilation, and JavaScript syntax validation on pushes and pull requests using multiple Python versions.
- `Windows EXE` runs on every push, manually, and for tags matching `v*`. It tests the project, builds the one-file Windows executable, and uploads it as a workflow artifact.
- A push to the default branch or a manual run reads `APP_VERSION` from `app.py`, creates or updates the matching release (for example `v1.8.0`), and attaches `LTE-Monitor.exe`. A pushed `v*` tag uses the tag name instead.
- Dependabot checks GitHub Actions dependencies weekly.

Example release:

```bash
git tag v1.8.0
git push origin v1.8.0
```

## Project structure

```text
app.py                 Local API, router polling, diagnostics, CSV export
web/                   Dependency-free HTML/CSS/JavaScript dashboard
tests/                 Standard-library unit tests
lte_monitor.spec       Reproducible PyInstaller configuration
build-exe.bat           Windows one-file build helper
.github/workflows/     CI and Windows release automation
```

## Development checks

```bash
python -m unittest discover -s tests -v
python -m py_compile app.py
node --check web/app.js
```

Node.js is used only for the optional JavaScript syntax check; it is not an application runtime dependency.

## Contributing

Bug reports and pull requests are welcome. Include the router model, firmware/WebUI version, the affected endpoint, and a redacted response. Never publish IMEI, IMSI, phone numbers, public IP addresses, or SIM/account data.
