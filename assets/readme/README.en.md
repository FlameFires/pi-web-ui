**English** · [简体中文](./README.md) · [繁體中文](./README.zh-TW.md)

# README recording assets

These assets were recorded from an existing build of keel running from this repository, using a separate service, separate configuration and the Color Notes sample Git project. No existing user conversations, credentials or working directories were read, and no model was called. The circular indicator visible in the recordings marks the real mouse position.

| File                   | Contents                                                                                                | Size      | Duration     |
| ---------------------- | ------------------------------------------------------------------------------------------------------- | --------- | ------------ |
| `hero.svg`             | Transparent-background cover for light pages                                                            | 1200×360  | Static       |
| `hero-dark.svg`        | Transparent-background cover for dark pages                                                             | 1200×360  | Static       |
| `workspace.gif`        | Previewing the sample README, viewing the real Git diff, running `node src/palette.mjs` in the terminal | 1440×810  | About 9 s    |
| `engines.gif`          | Browsing multi-engine conversations, engine switcher, engine settings and composer editing              | 1440×810  | About 13.3 s |
| `showcase.mp4`         | The workspace and multi-engine sequences played back to back                                            | 1920×1080 | About 22.3 s |
| `showcase-60fps.mp4`   | CDP compositor-captured high-frame-rate version, suitable for Bilibili                                  | 1920×1080 | About 24 s   |
| `showcase-screen.mp4`  | Real screen capture (avfoundation + real cursor + headed browser real interaction)                      | 1920×1080 | About 28 s   |
| `workspace-poster.png` | A file-preview frame from the workspace recording                                                       | 1920×1080 | Static       |
| `engines-poster.png`   | An engine-switcher frame from the multi-engine recording                                                | 1920×1080 | Static       |

GIFs are 6 fps; the MP4 is H.264, 24 fps, no audio track. The interactions are edited and time-compressed and are not meant to gauge performance. The recordings show the real UI edge to edge and bake no page background, decorative frame or title into the media, so they can be embedded on light or dark pages.

GIFs can be embedded directly in GitHub Markdown. The MP4 offers higher-fidelity playback/download; the project README uses a plain link and does not upload it to the GitHub attachment service.

The Chinese and English READMEs use `<picture>` with `prefers-color-scheme` to pick a light or dark cover, and a plain `<img>` falls back to `hero.svg`. Both SVGs have transparent backgrounds and depend on no custom CSS.

## Regenerating the recordings

Requires Node.js, FFmpeg and a local Chrome/Chromium. The recording script starts its own temporary service, sample project and isolated configuration, and generates all files above:

```sh
node assets/readme/record-media.mjs
```

The script uses a separate browser instance for the workspace and multi-engine sequences, with screenshot retries to work around intermittent crashes in long macOS headless Chrome screenshot sessions. Set `KEEL_CHROME` to override the Chrome/Chromium executable. The older `build-media.mjs` only rebuilds assets from manually retained raw PNG frames and is no longer required for the current recording.

The 1080P/60fps version suitable for Bilibili is recorded separately:

```sh
node assets/readme/record-video.mjs
```

`record-video.mjs` captures frames directly from the browser compositor via CDP screencast, preserves real timestamps, and encodes to H.264 / yuv420p / 60fps instead of stitching per-frame screenshots, so the frame rate is not limited by screenshot latency.

To use a **real screen recorder** instead of programmatic capture — macOS native screen capture via ffmpeg `avfoundation` (the same API OBS uses) records the whole screen with Chrome in native fullscreen, with no cropping or scaling; Playwright drives a headed Chrome with real clicks/typing, and a Swift helper syncs the system cursor. Hide the Dock and menu bar before running:

```sh
node assets/readme/record-screen.mjs
```

This path records real desktop pixels and a real cursor trail, producing `showcase-screen.mp4` (raw full-screen 1920×1080). Only the fullscreen browser stays on screen during the run — avoid moving the mouse or typing. Requires macOS + swiftc (for cursor sync); without swiftc it still records, but the system cursor will not follow. Note macOS screen capture tops out around 25–30fps on this machine (requesting 60 still yields ~30) — that is a device limit; for a steady 60fps use the CDP-based `record-video.mjs`.
