[English](./README.en.md) · [简体中文](./README.md) · **繁體中文**

# README 實錄素材

這些素材錄自本地倉庫已有構建執行的 keel，使用獨立服務、獨立配置與 Color Notes 示例 Git 專案。沒有讀取使用者現有對話、憑據或工作目錄，也未呼叫模型。錄製中顯示的圓形指示器用於標明真實滑鼠位置。

| 檔案                   | 內容                                                                      | 尺寸      | 時長       |
| ---------------------- | ------------------------------------------------------------------------- | --------- | ---------- |
| `hero.svg`             | 透明底封面，適用於淺色頁面                                                | 1200×360  | 靜態       |
| `hero-dark.svg`        | 透明底封面，適用於深色頁面                                                | 1200×360  | 靜態       |
| `workspace.gif`        | 預覽示例 README、檢視實際 Git diff、在內建終端執行 `node src/palette.mjs` | 1440×810  | 約 9 秒    |
| `engines.gif`          | 檢視多引擎對話、引擎切換選單、引擎設定與輸入框編輯                        | 1440×810  | 約 13.3 秒 |
| `showcase.mp4`         | 工作區與多引擎兩段操作連續播放                                            | 1920×1080 | 約 22.3 秒 |
| `showcase-60fps.mp4`   | CDP 合成器抓幀版，高幀率，適合投稿 Bilibili                               | 1920×1080 | 約 24 秒   |
| `showcase-screen.mp4`  | 真實螢幕錄製版（avfoundation + 真實游標 + 有頭瀏覽器真實操作）            | 1920×1080 | 約 28 秒   |
| `workspace-poster.png` | 工作區錄屏中的檔案預覽幀                                                  | 1920×1080 | 靜態       |
| `engines-poster.png`   | 多引擎錄屏中的引擎切換幀                                                  | 1920×1080 | 靜態       |

GIF 為 6 fps，MP4 為 H.264、24 fps、無音軌。操作經過剪輯和時間壓縮，不用於衡量效能。錄屏以真實介面貼邊展示，不把頁面背景、裝飾外框或標題烘焙進媒體，便於在深淺色頁面中引用。

GIF 可直接引用在 GitHub Markdown 中。MP4 提供清晰版播放/下載；專案 README 中使用普通連結，未上傳至 GitHub 附件服務。

中英文 README 使用 `<picture>` 與 `prefers-color-scheme` 為封面選擇深淺配色，普通 `<img>` 回退到 `hero.svg`。兩份 SVG 均為透明底，不依賴自定義 CSS。

## 重新生成錄屏素材

需要 Node.js、FFmpeg 與本機可用的 Chrome/Chromium。錄製腳本會自建臨時服務、範例專案與隔離配置，直接生成上表全部檔案：

```sh
node assets/readme/record-media.mjs
```

腳本為工作區與多引擎兩段各啟動獨立瀏覽器實例，並對截圖做重試，規避 macOS 無頭 Chrome 長截圖工作階段偶發崩潰。可透過 `KEEL_CHROME` 指定自訂 Chrome/Chromium 執行檔。舊的 `build-media.mjs` 僅用於從手工保留的原始 PNG 幀重建素材，當前錄製不再依賴它。

適合投稿 Bilibili 的 1080P/60fps 版本單獨錄製：

```sh
node assets/readme/record-video.mjs
```

`record-video.mjs` 透過 CDP screencast 直接從瀏覽器合成器抓幀並保留真實時間戳，編碼為 H.264 / yuv420p / 60fps，而非逐幀截圖拼接，因此幀率不受截圖耗時限制。

如果想用**真正的錄螢幕工具**（而非程式化抓幀）——macOS 原生螢幕採集 ffmpeg `avfoundation`（與 OBS 同一套 API）把 Chrome 原生全螢幕後的整塊螢幕直接錄下來，不裁剪、不縮放；Playwright 以有頭 Chrome 做真實點擊/輸入，Swift helper 讓系統游標同步跟隨。執行前請先隱藏 Dock 與選單列：

```sh
node assets/readme/record-screen.mjs
```

這條路徑錄到的是真實桌面像素與真實游標軌跡，產出 `showcase-screen.mp4`（1920×1080 原始整螢幕）。執行期間螢幕上只保留全螢幕瀏覽器，請勿移動滑鼠或鍵盤。需要 macOS + swiftc（用於游標同步）；沒有 swiftc 仍可錄影，只是系統游標不會跟隨。注意 macOS 螢幕採集實測約 25–30fps（要求 60 也只約 30），這是裝置能力上限；要穩定 60fps 請用 CDP 版的 `record-video.mjs`。
