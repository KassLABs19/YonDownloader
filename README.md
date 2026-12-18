# YonDownloader

A dark-themed Windows video downloader. Paste a link, pick a quality, and it downloads.
It runs on **yt-dlp** (supports 1,000+ sites) and **ffmpeg** (merging and MP3 conversion).

## Run it

1. Unzip `YonDownloader-1.0.0-win-x64.zip` anywhere, for example `C:\Apps\YonDownloader`.
   Keep all the files together. The .exe needs the files next to it.
2. Double-click **YonDownloader.exe**.
   - Windows SmartScreen may show "Windows protected your PC" because the app isn't code-signed.
     Click **More info → Run anyway**.
3. **First launch only:** the app downloads yt-dlp (about 24 MB) and ffmpeg (about 200 MB)
   from their official GitHub releases into `%APPDATA%\YonDownloader\bin`. Wait for the bar to finish.

Optional: right-click `YonDownloader.exe` → **Send to → Desktop (create shortcut)**.

## Use it

| Action | How |
|---|---|
| Download links | Paste one or more links (one per line) → **Download** (or Ctrl+Enter) |
| Download a copied link from anywhere | Copy a link in your browser, then press **Ctrl+Alt+D** |
| Same, using the mouse | Right-click the tray icon (bottom-right, near the clock) → **Download copied link** |
| Quality | **Format**: Best, 4K, 1440p, 1080p, 720p, 480p (all MP4), or **Audio only (MP3)** |
| Playlists | Tick **Whole playlist**, then add the playlist link |
| Speed | **At once**: how many downloads run at the same time (1–4) |
| Where files go | `Downloads\YonDownloader` by default. **Change…** / **Open** |
| Fix broken downloads | Click **Update yt-dlp** (sites change often), then **Retry** |

Closing the window keeps the app in the tray so Ctrl+Alt+D still works.
To exit fully, right-click the tray icon → **Quit**, or untick **Close to tray**.

### Instagram, X, private or age-restricted videos
These need you to be logged in. Set **Cookies** to the browser where you're logged in.
**Firefox works most reliably.** Chrome and Edge lock their cookies on Windows, so with those
you may need to close the browser completely first, and it can still fail.

### Won't work
DRM-protected services (Netflix, Disney+, Spotify and similar).

## Note on use
Only download videos you own or have permission to save. Some sites, YouTube included, don't allow downloading in their terms of service.

## Files the app creates
- `%APPDATA%\YonDownloader\bin`: yt-dlp.exe, ffmpeg.exe, ffprobe.exe
- `%APPDATA%\YonDownloader\settings.json`: your choices

To uninstall, delete the app folder and `%APPDATA%\YonDownloader`.

## For developers (source zip)
Stack: Electron 45 + React 18 + TypeScript, bundled with esbuild.

```
npm install
npm start              # run in development
npm run typecheck
npm run package:win    # -> release/YonDownloader/YonDownloader.exe
```

```
src/shared/types.ts     shared types (settings, jobs, IPC API)
src/main/main.ts        window, tray, Ctrl+Alt+D hotkey, IPC, settings
src/main/queue.ts       download queue, concurrency, cancel/retry
src/main/ytdlp.ts       yt-dlp argument builder + output parser (pure, testable)
src/main/tools.ts       first-run download / update of yt-dlp and ffmpeg
src/main/preload.ts     safe bridge exposed to the UI as window.yon
src/renderer/           React UI (App.tsx, styles.css)
package-win.mjs         builds the portable Windows folder (icon + version info via resedit)
```
