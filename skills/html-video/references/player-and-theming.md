# 播放器能力、交互扩展与主题定制参考

当需要扩展双时钟呼吸动效、舞台指针交互、插件生命周期、字幕样式槽位或外接宿主控制栏时查阅本参考。

## 1. 双时钟、指针场与互动试玩

- **暂停呼吸时钟（`ui.livePause: true`）**：暂停或播完停留时，叙事时间 `t` 冻结，环境时钟 `x.alive` / `x.clock` 继续平稳推进，恢复播放零回跳。呼吸、眨眼、背景微动读 `x.alive`；录制导出（`?record=1`）时框架强制锁定 `alive === t`。
- **舞台归一化指针（`V.pointer` / `x.pointer`）**：自动把鼠标坐标逆映射到舞台逻辑坐标系，暴露 `x`、`y`、`nx`、`ny`（`-1..1`）、平滑回中值 `sx`、`sy` 与在场权重 `presence`，并在 `#stage` 注入 `--ptr-x`、`--ptr-y`、`--ptr-px`、`--ptr-py`、`--ptr-presence` CSS 变量。
- **交互元素与微音效（`V.u.interactive` / `V.sfx`）**：用 `V.u.interactive(el, handlers, { sfx: 'click' })` 包装画布内可点元素，点击时不误触播放器暂停，并跟随主音量播放内置音效；录制态自动静默。
- **交互驻点与终章试玩**：通过 `scene.checkpoints` 配置分支互动停顿；终章可通过 `V.tryEgg(sec, hint)`、`V.enterSandbox()` 与 `V.exitSandbox()` 跳转到任意幕试玩并返回。
- **首帧加载态（按需引入与三层自定义）**：在 `index.html` 的 `<body>` 开头引入 `../base/js/loading.js`（位于外链样式和引擎脚本之前），视频仍调用 `V.boot()`。录制态自动隐藏加载遮罩；装饰素材可加 `data-video-optional` 属性避免阻塞起播。
  - 默认结构自带 `#video-loading .vl-progress[role="progressbar"]`，且默认样式注入在 `<head>` 最前面，直接在课程 `style.css` 覆写 `--vl-*` 变量或选择器即可定制外观（无需 `!important`）。
  - 需要零闪烁品牌定制时，可在 `<script src="../base/js/loading.js">` 之前预先放置自己的 `<div id="video-loading">`（可选标 `data-loading-status`、`data-loading-bar`、`data-loading-retry`），`loading.js` 会保留原 DOM 并只负责注入 `data-loading-state="loading | failed"`、`data-progress-mode="indeterminate | determinate"` 与 `--vl-progress` / `--vl-progress-ratio`。
  - 播放中途若懒加载外部受管源上报了进度，`#buffering-status` 会同步设置 `data-has-progress="1"`、底部 3px 细进度条以及 `--buf-progress` / `--buf-progress-ratio`。

## 2. 跨幕层、关键帧、内嵌视频与扩展 API

- **持久角色层（`V.layer`）**：跨幕保持 DOM 不重建，`update(st, info)` 实时获得 `0..1` 的 30Hz 语音能量 `info.energy` 用于口型联动。
- **字幕避让与伴随插槽（`V.subtitle` / `V.setSubLayout`）**：支持 `'left'`、`'right'`、`'center'`、`'top'` 或 `{ pos, left, offsetX, maxWidth }` 避让角色，并支持 `.sub-lead` / `.sub-tail` 挂件。普通播放可在底栏字幕菜单切换字号（小、中、大）与对齐方式，按课程持久化记忆。
- **多段关键帧（`V.u.keyframes`）**：在多时间停靠点之间插值数值或切换离散状态。
- **内嵌录屏（`V.u.videoClip` / `V.u.syncVideoClip`）**：保持 `<video>` 与主时间轴在拖拽、渲染和 `mix.py` 原声混音中严格对齐。
- **扩展入口清单**：
  - `V.use(plugin)`：注册生命周期钩子（`onBoot`、`onRender`、`onSeek`、`onSceneChange` 等）
  - `V.transition(name, handler)`：注册自定义幕间转场
  - `V.preset(name, def)`：注册复用视觉组件与样式令牌
  - `V.control()`、`V.icons()`、`V.makeIcon()`：扩展底栏图标按钮（支持 `iconPreset: 'default' | 'pixel'`）
  - `V.search()`、`V.openSearch()`、`V.getDeepLink()`：全文台词检索（快捷键 `/` 或 `Ctrl+K`）与 `?t=` 深链分享

## 3. 主题定制与 CSS 变量槽位

底层样式采用低权重选择器，在视频自己的 `style.css` `:root` 中覆写以下变量即可换肤：

| 分组 | 常用变量 |
| :--- | :--- |
| 视口与舞台 | `--bg`、`--viewport-bg`、`--surface`、`--ink`、`--muted`、`--accent`、`--stage-shadow`、`--stage-bg-image`、`--font-sans`、`--font-smoothing`、`--gl-rendering` |
| 首屏加载遮罩 `#video-loading` | `--vl-bg`、`--vl-ink`、`--vl-accent`、`--vl-track`、`--vl-bar-w`、`--vl-bar-h`、`--vl-radius`、`--vl-progress`（只读百分比 `45%`）、`--vl-progress-ratio`（只读比例 `0.45`） |
| 顶栏进度 `#hud` | `--hud-left`、`--hud-right`、`--hud-top`、`--hud-h`、`--hud-track-h`、`--hud-track-radius`、`--hud-track-bg`、`--hud-bar-bg`、`--hud-tick-w`、`--hud-tick-bg` |
| 字幕胶囊 `#subs` | `--sub-bottom`、`--sub-z`、`--sub-bg`、`--sub-fg`、`--sub-border`、`--sub-border-w`、`--sub-size`、`--sub-radius`、`--sub-padding`、`--sub-gap`、`--sub-max-w` |
| 底栏与菜单 `#controls` | `--ctrl-h`、`--ctrl-bg`、`--ctrl-fg`、`--ctrl-font`、`--ctrl-font-size`、`--ctrl-radius`、`--ctrl-btn-w`、`--ctrl-btn-h`、`--ctrl-icon-btn-w`、`--ctrl-time-w`、`--ctrl-chap-w`、`--ctrl-track-h`、`--ctrl-track-radius`、`--ctrl-track-bg`、`--ctrl-fill-bg`、`--ctrl-mark-w`、`--ctrl-mark-h`、`--ctrl-mark-bg`、`--ctrl-thumb-w`、`--ctrl-thumb-h`、`--ctrl-thumb-radius`、`--ctrl-thumb-border`、`--ctrl-menu-bg`、`--ctrl-menu-border`、`--ctrl-menu-radius`、`--ctrl-menu-shadow` |

更多播放器开关可通过 `V.config.ui` 配置：`controlsMode`（`'overlay' | 'docked' | 'external'`）、`idleHideDelay`、`leaveHideDelay`、`persist`、`resume`、`resumeMinSec`、`rates`、`homeUrl`。也可通过 `V.setBgm()`、`V.setVoice()`、`V.setMuted()`、`V.clearSavedState()` 编程控制状态。

## 4. PPT 模式、PPTX 导出与外部接管底栏

- **浏览器 PPT 模式**：设 `ppt: true` 后可通过 `?ppt=1` 进入逐页讲解模式，支持 `pptFrames` 展开多态画面、`pptSkip`、`pptKeep` 及方向键翻页。
- **导出 PPTX**：默认导出整页截图版，加 `--mode editable` 导出混合可编辑版；加 `--publish` 会把成品输出到静态包中，供网页 PPT 工具栏直接下载。混合版通过 DOM 标记识别原生对象：
  - `data-pptx-native="text"`：导出为可编辑单行文本框
  - `data-pptx-native="svg"`：导出受支持的 SVG 矩形、线条、圆形与单行文本（渐变、复杂变换及 `data-pptx-raster` 元素仍保留截图）
  - `data-pptx-native="chart"` + `data-pptx-chart`：按 `labels`、`axes`、`series` JSON 导出原生折线图（`null` 表示空缺，`axis: 1` 绑定右侧次轴）
- **外部控制栏接管**：设 `ui.controlsMode: 'external'` 或 URL 参数 `?controls=external` 可隐藏默认底栏。同页控制器等待 `V.whenPlayerReady()`，跨 `iframe` 宿主引入 `html-video-base/host` 并参阅 [北向接口与多语言接入](player-host.md) 与 [独立宿主示例](../../../examples/player-host/index.html)。
