# GPADock Desktop (`v1.2.0`)

Cross-platform Electron desktop shell for **[GPADock](https://gpadock.com)** — The 4-in-1 Multi-LMS AI Academic OS for **Blackboard, Canvas, Moodle & Google Classroom** across 40+ universities.

This public repository holds **only** the lightweight desktop wrapper, security gate tests, and automated release workflow so students can download verified macOS (Apple Silicon & Intel), Windows, and Linux installers with `SHA256SUMS.txt` directly from [GitHub Releases](https://github.com/airesearchprojectuse-jpg/gpadock-desktop/releases/latest).

## Features (`v1.2.0`)
- **Distraction-Free Workspace:** Loads `https://gpadock.com` in a focused native window with persistent window bounds, `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
- **Multi-LMS Institutional SSO & 2FA Partitions:** Dedicated isolated Electron session partitions (`persist:blackboard`, `persist:canvas`, `persist:moodle`) that capture institutional session cookies directly into your GPADock account — zero extension required, zero password collection, and `Origin`-verified cookie sync. (Google Classroom connects natively via official read-only Google OAuth 2.0 on `gpadock.com`.)
- **Silent Background Session Renewal:** Keeps active Blackboard, Canvas, and Moodle sessions fresh without interrupting study sessions.
- **Cloudflare Turnstile & OAuth Compatibility:** Strips the `Electron/` UA token and exempts sub-frame `challenges.cloudflare.com` iframes from top-level navigation guards so Campus Community, Add/Drop Swap, Groupmate V1, and social OAuth work seamlessly.
- **Always Up to Date:** Automatically reflects the latest web workspace features (`https://gpadock.com`).

## Installers
- **macOS (Apple Silicon M1–M4):** `GPADock-macOS-arm64.dmg` (or 1-line installer: `curl -fsSL https://gpadock.com/install-mac.sh | sh`)
- **macOS (Intel):** `GPADock-macOS-x64.dmg`
- **Windows (x64):** `GPADock-Windows-Setup.exe`
- **Linux (Portable):** `GPADock-Linux.AppImage`
- **Linux (Debian/Ubuntu):** `GPADock-Linux.deb`
- **Integrity Verification:** `SHA256SUMS.txt` attached to every release.

## Local Development & Verification
```bash
npm install
npm test   # runs 46 static security & multi-LMS partition assertions
npm start
```
