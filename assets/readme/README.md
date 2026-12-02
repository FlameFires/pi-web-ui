[English](./README.en.md) · **简体中文** · [繁體中文](./README.zh-TW.md)

# README 实录素材

这些素材录自本地仓库已有构建运行的 keel，使用独立服务、独立配置与 Color Notes 示例 Git 项目。没有读取用户现有对话、凭据或工作目录，也未调用模型。录制中显示的圆形指示器用于标明真实鼠标位置。

| 文件                   | 内容                                                                      | 尺寸      | 时长       |
| ---------------------- | ------------------------------------------------------------------------- | --------- | ---------- |
| `hero.svg`             | 透明底封面，适用于浅色页面                                                | 1200×360  | 静态       |
| `hero-dark.svg`        | 透明底封面，适用于深色页面                                                | 1200×360  | 静态       |
| `workspace.gif`        | 预览示例 README、查看实际 Git diff、在内置终端运行 `node src/palette.mjs` | 1440×810  | 约 9 秒    |
| `engines.gif`          | 查看多引擎会话、引擎切换菜单、引擎配置与输入框编辑                        | 1440×810  | 约 13.3 秒 |
| `showcase.mp4`         | 工作区与多引擎两段操作连续播放                                            | 1920×1080 | 约 22.3 秒 |
| `showcase-60fps.mp4`   | CDP 合成器抓帧版，高帧率，适合上传 Bilibili                               | 1920×1080 | 约 24 秒   |
| `showcase-screen.mp4`  | 真实屏幕录制版（avfoundation + 真实光标 + 有头浏览器真实操作）            | 1920×1080 | 约 28 秒   |
| `workspace-poster.png` | 工作区录屏中的文件预览帧                                                  | 1920×1080 | 静态       |
| `engines-poster.png`   | 多引擎录屏中的引擎切换帧                                                  | 1920×1080 | 静态       |

GIF 为 6 fps，MP4 为 H.264、24 fps、无音轨。操作经过剪辑和时间压缩，不用于衡量性能。录屏以真实界面贴边展示，不把页面背景、装饰外框或标题烘焙进媒体，便于在深浅色页面中引用。

GIF 可直接引用在 GitHub Markdown 中。MP4 提供清晰版播放/下载；项目 README 中使用普通链接，未上传至 GitHub 附件服务。

中英文 README 使用 `<picture>` 与 `prefers-color-scheme` 为封面选择深浅配色，普通 `<img>` 回退到 `hero.svg`。两份 SVG 均为透明底，不依赖自定义 CSS。

## 重新生成录屏素材

需要 Node.js、FFmpeg 与本机可用的 Chrome/Chromium。录制脚本会自建临时服务、示例项目与隔离配置，直接生成上表全部文件：

```sh
node assets/readme/record-media.mjs
```

脚本为工作区与多引擎两段各启动独立浏览器实例，并对截图做重试，规避 macOS 无头 Chrome 长截图会话偶发崩溃。可通过 `KEEL_CHROME` 指定自定义 Chrome/Chromium 可执行文件。旧的 `build-media.mjs` 仅用于从手工保留的原始 PNG 帧重建素材，当前录制不再依赖它。

适合投稿 Bilibili 的 1080P/60fps 版本单独录制：

```sh
node assets/readme/record-video.mjs
```

`record-video.mjs` 用 CDP screencast 从浏览器合成器直接抓帧并保留真实时间戳，编码为 H.264 / yuv420p / 60fps，而非逐帧截图拼接，因此帧率不受截图耗时限制。

如果想用**真正的录屏工具**（而非程序化抓帧）——macOS 原生屏幕采集 ffmpeg `avfoundation`（与 OBS 同一套 API）把 Chrome 原生全屏后的整块屏幕直接录下来，不裁剪、不缩放；Playwright 以有头 Chrome 做真实点击/输入，系统光标用 Swift helper 同步跟随。运行前请先把 Dock 与菜单栏隐藏：

```sh
node assets/readme/record-screen.mjs
```

这条路径录到的是真实桌面像素与真实光标轨迹，产出 `showcase-screen.mp4`（1920×1080 原始整屏）。运行期间屏幕上只保留全屏浏览器，请勿移动鼠标键盘。需要 macOS + swiftc（用于光标同步）；无 swiftc 时仍可录屏，只是系统光标不跟随。注意 macOS 屏幕采集实测约 25–30fps（请求 60 也只有约 30），这是设备能力上限；要稳定的 60fps 请用 CDP 版的 `record-video.mjs`。
