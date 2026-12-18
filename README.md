# YonDownloader

[![Release](https://img.shields.io/github/v/release/KassLABs19/YonDownloader?label=download)](https://github.com/KassLABs19/YonDownloader/releases/latest)
[![CI](https://github.com/KassLABs19/YonDownloader/actions/workflows/ci.yml/badge.svg)](https://github.com/KassLABs19/YonDownloader/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-white.svg)](LICENSE)

A dark-themed Windows video downloader. Paste a link, pick a quality or a clip, and it downloads.
It runs on **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** (1,000+ supported sites) and **ffmpeg**.

![Review cards with thumbnails, real qualities and clip times](docs/screenshot-review.png)

## Download

Get the latest version from **[Releases](https://github.com/KassLABs19/YonDownloader/releases/latest)**:

| File | Use it if… |
|---|---|
| `YonDownloader-Setup-x.y.z.exe` | You want Start Menu and desktop shortcuts and **automatic updates** (recommended) |
| `YonDownloader-x.y.z-win-x64-portable.zip` | You want to run it from any folder without installing. Shows a banner when a new version is out |

Windows 10/11, 64-bit. The app isn't code-signed yet, so SmartScreen may say "Windows protected your PC". Click **More info → Run anyway**.

**First launch only:** the app downloads yt-dlp (about 24 MB) and ffmpeg (about 200 MB) from their official GitHub releases into `%APPDATA%\YonDownloader\bin`.

## Features

- **Preview before downloading:** see the thumbnail, title, length and the qualities the video actually has (turn off **Review first** to skip this).
- **Download just a clip:** type a start and end time, like `1:20` to `2:05`, and only that part is saved. Clips get their own file name.
- **Formats:** Best, any available resolution (MP4), or **Audio only (MP3)**.
- **Playlists:** tick **Whole playlist**. Each playlist goes into its own folder, numbered in order.
- **From anywhere:** copy a link and press **Ctrl+Alt+D**, or right-click the tray icon → **Download copied link**.
- **Clipboard watcher (optional):** copy a video link anywhere and click the notification to download it.
- **Queue:** 1–4 downloads at once, with speed, time left, cancel and retry. Unfinished downloads resume after a restart.
- **History:** every finished download, with **Show file** and **Download again**.
- **Extras (⚙ Settings):** embed subtitles (choose languages), embed thumbnail as cover art, speed limit, file-name style.
- **Stays working:** yt-dlp updates itself once a day, and installed copies of the app update themselves.
- **Logins:** for Instagram, X, private or age-restricted videos, set **Cookies** to the browser you're logged in with. **Firefox is the most reliable.** Chrome and Edge lock their cookies on Windows.

![History tab and settings](docs/screenshot-history.png)

### Won't work
DRM-protected services (Netflix, Disney+, Spotify and similar).

### Please use responsibly
Only download videos you own or have permission to save. Some sites, YouTube included, don't allow downloading in their terms of service.

## Files the app creates
- `%APPDATA%\YonDownloader\bin`: yt-dlp, ffmpeg, ffprobe
- `%APPDATA%\YonDownloader\settings.json` and `history.json`
- `%APPDATA%\YonDownloader\staging`: temporary space for MP3 conversions

## Development

Stack: Electron + React + TypeScript, bundled with esbuild, packaged with electron-builder.

```
npm install
npm start            # run the app
npm test             # unit + queue tests (vitest)
npm run typecheck
npm run dist:win     # build installer + portable zip into release/ (needs Windows, or Wine for the installer)
```

```
src/shared/types.ts     shared types (settings, jobs, IPC API)
src/main/main.ts        window, tray, hotkey, clipboard watcher, IPC, settings + history files
src/main/queue.ts       job lifecycle: analyse → review → queue → download, history, resume
src/main/ytdlp.ts       yt-dlp arguments, output parsing, clips, file names (pure + tested)
src/main/tools.ts       first-run download and updates of yt-dlp and ffmpeg
src/main/updater.ts     app updates (installer: electron-updater, portable: release banner)
src/renderer/           React UI
tests/                  vitest suites (queue tests use a fake yt-dlp, no network)
```

### Releasing
1. Bump `version` in `package.json`.
2. Add `release-notes/v<version>.md`.
3. Merge to `main`. The **Release** workflow builds on Windows, smoke-tests the packaged app,
   and publishes the installer, the portable zip and the update files.

Code signing switches on automatically once a certificate is added. See [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).

## License
[MIT](LICENSE) © 2026 Yonathan Nigussie
