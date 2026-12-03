# 由宿主实现播放器底栏

每份课程页面运行一个播放器。宿主可以在课程页面内绘制控件，也可以把课程放入 iframe，在父页面绘制整条底栏。可运行的[独立宿主](../../../examples/player-host/index.html)和[底栏组件](../../../examples/player-host/toolbar.mjs)同时覆盖视频和 PPT 模式。

## 使用本地接口

在 `V.config.ui` 中设置 `controlsMode: 'external'`，或在课程 URL 上添加 `?controls=external`。引擎会直接启动舞台、音轨、字幕、检查点及 PPT 页。原有 `overlay` 和 `docked` 继续挂载默认底栏。

```js
const player = await V.whenPlayerReady();
const { audio } = player;
function draw() {
  const { volume, muted, blocked } = audio.getSnapshot();
  volumeSlider.value = volume;
  muteButton.setAttribute('aria-pressed', String(muted));
  unlockButton.hidden = !blocked;
}
const stop = audio.subscribe(draw);
draw();
volumeSlider.oninput = () => audio.setVolume(volumeSlider.valueAsNumber);
muteButton.onclick = () => audio.setMuted(!audio.getSnapshot().muted);
unlockButton.onclick = () => audio.unlock();
```

课程入口仍调用一次 `V.boot()`。宿主可以在引擎加载后、课程启动前等待 `V.whenPlayerReady()`。它在初始布局、定位和已启用的启动资源等待完成后返回播放器，启动失败时拒绝。场景作者仍可在 `onStart` 中挂载参与启动的资源。

每个能力都提供同步的 `getSnapshot()` 和 `subscribe(listener)`。快照只读，值未变时重复读取返回同一对象。订阅返回退订函数，首次渲染显式读一次快照。后续通知在同一轮操作提交后合并，回调收到新快照。时间轴推进时只需更新时间控件。

## 在 iframe 外接入

课程和宿主同源时可以直接连接。跨域部署时，在**课程自身**的配置中列出允许接入的父页面 origin，包含协议、域名和非默认端口。

```js
V.config.hostOrigins = ['https://learning.example'];
```

父页面把 iframe 挂入文档、设置课程地址后建立连接。宿主已有构建工具时从 npm 子入口 `html-video-base/host` 导入；纯静态宿主应由**宿主自有可信域名**托管 `player-host.mjs`。静态课程打包（`bundle`）会排除 `player-host.mjs`，也不应从被沙箱隔离的课程目录导入控制 SDK。

```js
import { connectPlayer } from 'html-video-base/host';

const connection = connectPlayer(iframe, { container: playerContainer });
let unmount = () => {};
const stop = connection.subscribe((player, error) => {
  unmount();
  unmount = () => {};
  if (player) unmount = mountToolbar(toolbarElement, player, statusElement);
  else if (error && error.name !== 'AbortError') statusElement.textContent = error.message;
});
```

`container` 包含 iframe 和宿主底栏，以便一起全屏，省略时使用 iframe。默认从 iframe 地址推导课程 origin，重定向到其他 origin 的课程可显式传入 `origin`。连接限于 HTTP(S)。`timeoutMs` 默认 60000 毫秒，应覆盖课程首帧准备时间。`expectedEngineVersion` 可传入宿主策略锁定的精确引擎版本号，握手 `ready` 上报的 `engineVersion` 不一致或 `protocolVersion` 不受支持时，会立即断开连接并抛出 `VersionError`。可用 `await connection.whenReady()` 获取当前会话的播放器。持续挂载的底栏使用 `connection.subscribe()`，这样视频与 PPT 相互导航、iframe 刷新时都能取得新会话。旧会话的待处理调用以 `AbortError` 结束。移除宿主前调用 `stop()`、`unmount()` 和 `connection.disconnect()`。

### 宿主显式声明嵌入模式

`connectPlayer(iframe, { mode, sandboxedByHeader, expectedEngineVersion })` 支持 `standard` 和 `sandbox`。默认保持 `standard`（不开启沙箱），兼容普通同源或跨源接入，且不按握手失败自动降级；`sandbox` 用于单域名部署下借浏览器不透明源隔离课程页面的场景。`connectPlayer` 会在发送握手前同步核对 iframe 的 `sandbox` 属性：若 `mode` 为 `standard` 但 iframe 带了不含 `allow-same-origin` 的 `sandbox` 属性，或 `mode` 为 `sandbox` 但存在 `allow-same-origin`，均立即同步抛错；`mode: 'sandbox'` 下未设 `sandbox` 属性也会拒绝建连，若沙箱由 HTTP 响应头 `Content-Security-Policy: sandbox allow-scripts` 施加，须显式传入 `sandboxedByHeader: true`。

| 模式 | 浏览器环境 | 初始化校验 |
| :--- | :--- | :--- |
| `standard` | 页面保留真实 HTTP(S) 来源 | 校验精确来源与非不透明沙箱属性；继续按同源或 `V.config.hostOrigins` 校验宿主 |
| `sandbox` | 页面处于不透明来源（`origin === 'null'`） | 校验同步沙箱属性（或 `sandboxedByHeader`）、预期父子窗口、加载前声明的宿主来源和模式；若通过 URL 声明且页面配置了 `V.config.hostOrigins`，仍复核该白名单；握手后只经专用 `MessagePort` 通信 |

使用 `playerUrl()` 在设置 iframe 地址前声明启动模式。声明须早于内容脚本和受管子画面初始化，不能在 `whenReady()` 后补设。该函数原样保留查询参数与普通锚点（如 `#intro`）以及已有键值参数，写入 `html-video-mode`，`sandbox` 模式额外写入 `html-video-host-origin`。

```js
import { connectPlayer, playerUrl } from 'html-video-base/host';

const mode = 'sandbox';
iframe.setAttribute('sandbox', 'allow-scripts');
iframe.src = playerUrl(videoUrl, { mode });
const connection = connectPlayer(iframe, { mode, container: playerContainer });
const player = await connection.whenReady();
```

普通模式可显式传 `mode: 'standard'`，也可沿用 `connectPlayer(iframe)`。启用 `sandbox` 模式时，需确保部署产物使用包含该策略声明的同版本静态底座。服务端也可在引擎脚本前注入 `globalThis.__htmlVideoHostConfig = { mode: 'sandbox', hostOrigin: 'https://host.example' }`，其优先级高于 URL 参数。该声明只配置通信策略，不替代 `iframe[sandbox]` 或 HTTP 响应头隔离。

运行时要求声明与实际文档来源匹配，宿主与内容页模式必须一致；无效模式、来源错配或未授权宿主一律拒绝连接。切勿在页面已加载后直接改写 URL fragment 切换模式，应销毁旧连接并重新导航。沙箱子页面通过 `V.iframeSource` 自动透传策略，业务分镜无需逐个声明；直接访问 `contentWindow` 的旧写法需迁移至消息接口。

每次导航和重连都会关闭旧端口、取消待处理调用，旧会话不会覆盖新连接。

#### 单域名沙箱部署约束（业务与运维必读）

在单域名下启用 `sandbox="allow-scripts"`（不带 `allow-same-origin`）时，浏览器会将课程置为不透明来源（`origin === 'null'`），业务与部署侧须遵守以下约束：

1. **服务端安全响应头与嵌套子页策略**：入口页面必须由服务端下发 `Content-Security-Policy: frame-ancestors <允许的宿主>`，并按需配合 `CSP: sandbox allow-scripts` 或服务端注入 `globalThis.__htmlVideoHostConfig` 及 `frame-src` 限制。受管子页面在入口不透明来源（`origin === 'null'`）下不可复用域名式 `frame-ancestors`，应采用「会话绑定 capability 校验 + `CSP: sandbox allow-scripts` + `Referrer-Policy: no-referrer` + 子页禁用宿主播放协议」四层兜底，且服务端勿将不透明来源的 `Sec-Fetch-Site: cross-site` 资源请求误拦。
2. **静态资源 CORS 与外置运行时跳转**：不透明来源发出 ES Module（含模板可选的 `import '../base/js/gl.js'`）、`@font-face` 自定义字体和 `fetch()` 请求时均会携带 `Origin: null` 并强制走 CORS 校验；同时它不会携带 `SameSite=Lax/Strict` 会话 Cookie，鉴权请求必须由服务端通过 capability 反查会话与权限。静态资源网关须对公开静态资源返回 `Access-Control-Allow-Origin: *`（严禁对带鉴权接口反射 `Origin: null`）；若外置运行时采用 `302` 重定向，**`302` 响应本身与目标静态资源响应都必须返回 `Access-Control-Allow-Origin: *`**，入口页配合 `Referrer-Policy: no-referrer` 防止 capability 经 `Referer` 泄露。
3. **服务端 `base/*` 虚拟挂载与版本锁定**：`html-video bundle` 会输出 `html-video-package.json`（含 `engineVersion`、`runtimeIncluded`、`customBaseOverrides`），`html-video bundle --runtime-only` 可导出供静态托管的版本化运行时目录（附 `runtime-meta.json`），`--no-runtime` 支持导出不含 `base/` 的纯内容包。服务端在 `/cap/<token>/base/*` 路由层按课程策略分派包内 `base/*`（内置模式）或受控版本目录（外置模式），配合 `connectPlayer(..., { expectedEngineVersion })` 校验真实运行时版本，即可原子切换整套引擎与受管子页且无需修改课件入口、也不注入外部时钟劫持脚本（外部 `rAF`/`setTimeout` 劫持会破坏引擎内部分片让路与状态节流）；接入音频时需给 `<iframe>` 配置 `allow="autoplay"`。
4. **宿主 SDK 与静态产物隔离**：宿主须通过 npm 包或宿主自有可信域名托管 `player-host.mjs`，禁止从被隔离的课程目录导入 SDK。
5. **旧版子页退场节奏**：`V.iframeSource` 对未升级至 `frame-client.js` 的旧版 `window.postMessage` 子页回退仅保留在 `standard` 模式（首次命中会输出弃用告警），`sandbox` 模式已禁用，该兼容分支计划于 `3.0` 正式移除。

| 能力 | 沙箱模式行为 | 宿主或部署要求 |
| :--- | :--- | :--- |
| 北向控制与 `V.iframeSource` | 正常可用 | 通过 `MessagePort` 专用通道通信；沙箱或外部控制模式下自动停发旧的 `video:webfull` 通配广播 |
| 偏好持久化与断点续播 | 静默回退不落盘 | `localStorage` 被浏览器禁用；由宿主订阅 `speed`、`audio`、`subtitles`、`timeline` 快照按用户持久化，并在 `whenReady()` 后下发恢复 |
| PPTX 与离线包下载 | 宿主代理直链文件，隐藏清单打包 | PPTX 与预打包静态 `.zip`（`<link rel="alternate" data-offline-pack type="application/zip">`）由宿主 SDK 核对同源后直接在父文档触发下载，无需放开 `allow-downloads`（跨源静态服务应附带 `Content-Disposition: attachment`）；前端拉取清单打包的 `offline` 项在沙箱下自动隐藏 |
| ES Module、`@font-face` 与 `fetch` | 以 `Origin: null` 发出请求 | 静态资源网关须按上文对纯公开静态文件放行 `Access-Control-Allow-Origin: *` |
| `?t=` 深链与模式链接 | 自动剥离内部启动参数 | `navigation.getDeepLink()` 与 `presentation.getModeLink()` 均会剥离 `html-video-mode` 与 `html-video-host-origin` 并保留原有普通锚点 |

远端能力与本地同名。远端命令返回 Promise，可以 `await`，快照和订阅在宿主本地同步读取。全屏命令在父页面的用户点击回调内调用。音频受浏览器播放策略约束，`audio.blocked` 表示需要用户激活课程的声音。

## 能力清单

| 能力 | 快照中的主要字段 | 操作 |
|---|---|---|
| `runtime` | `engineVersion, protocol, protocolVersion, mode` | 只读运行时与协议元数据，供宿主核对锁定的引擎版本与嵌入模式 |
| `playback` | `ready, available, playRequested, advancing, ended, buffering, loadingProgress, loadingLabel, errorCode, error, canRetry, sandbox` | `play(), pause(), replay(), retry()`。缓冲、拖动、切语言期间可保留播放意图；外部受管源在初始化并上报进度时通过 `loadingProgress`（0 到 1 或 `null`）与 `loadingLabel` 同步进度 |
| `timeline` | `now, duration, scrubbing, canScrub`，时间单位为秒 | `seek(t), beginScrub(t), previewScrub(t), endScrub(t?)`。松手、取消或失焦时结束拖动，省略时间则提交最近预览位置 |
| `chapters` | `items, current, showMarks`。每章含 `id, index, title, start, duration, page` | `select(idOrIndex), next(), previous(), search(query), openResult(hit.time)`。幕序号从 0 开始，PPT 中 `page === null` 的幕没有可选页 |
| `speed` | `available, rate, rates` | `setRate(rate)` |
| `audio` | `available, volume, muted, muteSelected, hasVoice, hasBgm, voiceEnabled, bgmEnabled, voiceAudible, bgmAudible, blocked` | `setVolume(0…1), setMuted(on), setVoiceEnabled(on), setBgmEnabled(on), toggleVoice(), toggleBgm(), unlock()`。Enabled 表示用户选择，Audible 表示综合静音与轨道选择后的开关状态，浏览器阻止播放另看 blocked |
| `subtitles` | `visible, appearanceAvailable, size, align` | `setVisible(on), setAppearance({size, align}), getCues()`。前两项可只传一项（字号 `small / medium / large`，对齐 `left / center`）；`getCues()` 按当前语种返回只读绝对时间字幕列表（`{ sceneIndex, cueIndex, start, end, text, speaker }`），供宿主自绘字幕或与补充字幕并轨 |
| `locale` | `code, dir, options, pending, strings` | `await setLanguage(code)` 返回实际生效语言。代码大小写按注册项归一，未声明的语种抛错，`locales: true` 可按语言标识动态加载 |
| `presentation` | `mode, canSwitch, page, pages` | `next(), previous(), goToPage(page), getModeLink(mode), setMode('ppt' / 'interactive')`。页码从 1 开始。模式切换会导航课程文档 |
| `display` | `external, fullscreen, webFullscreen, canFullscreen, canWebFullscreen, reservedBottom, overlayBottom` | `setFullscreen(on), setWebFullscreen(on), setInsets({reservedBottom, overlayBottom})` |
| `navigation` | `homeUrl, homeLabel` | `getDeepLink(t?)` 返回包含当前语种、时间或 PPT 页码的课程地址。宿主负责自己的路由、返回和复制 |
| `downloads` | `items, status, percent, error`。资源包含 `id, label, href, filename` | `start('image' / 'editable' / 'offline'), cancel()`。只展示 items 中的资源。离线包状态为 `idle / running / done / cancelled / failed`，取消会使对应的 start 以 AbortError 结束 |
| `actions` | `items` 中的稳定 ID 和本地化标签 | `run(id)`。课程用 `V.control({id, labelKey, title, run(V) { … }})` 声明动作。跨域调用返回可结构化克隆的数据 |

传统的 `V.player.goToScene()`、`V.setVolume()` 和插件钩子继续可用。截图和导出继续使用 `V.seekToAsync()` 等精确帧接口。用户点击和键盘定位使用 `timeline.seek()`。

## 多语言、输入和布局

- 宿主将 `locale.code` 和 `locale.dir` 应用到控件容器。使用 `options[].code`、章节 ID、页码和资源 ID 作为操作参数。译文和语言自称只用于显示。
- `locale.strings` 提供当前界面文案模板。语种包 `uiStrings` 可以覆写课程 `uiStrings` 及引擎内置译文。内置表覆盖简体中文、繁体中文和英文，其他语言复用英文字段，课程可逐项提供译文。自定义动作的 `labelKey` 从课程或语种包的 `texts / strings` 取值。缺少章节标题时使用本地化的默认幕名。
- 当 `pending` 有值时可以显示切换提示。新资源就绪后，引擎按原场景和台词位置映射时间，一并更新时长、章节、搜索、PPT 页、下载项和方向。没有该语种的可用资源时，切换返回此前使用的语言。母语没有显式配置时取原始 HTML 的 lang。选择下载文件时可在原有 alternate 链接上使用 `hreflang`。
- 宿主底栏位于 iframe 外且参与正常布局时，引擎使用整个 iframe，无需传入底栏高度。在课程文档内停靠底栏用 `reservedBottom`，悬浮底栏用 `overlayBottom` 让字幕避开遮挡。单位为 CSS 像素，收起后调用 `setInsets({})`。
- 外部模式默认由宿主管理快捷键、点击空白舞台播放和 PPT 滚轮。可分别用 `ui.shortcuts`、`ui.stageClick`、`ui.pptWheel` 开启。场景自己的指针交互继续工作，同页宿主可在自己的控件上标记 `data-video-ui`。顶部进度提示可用 `ui.hud: false` 关闭。
