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

父页面把 iframe 挂入文档、设置课程地址后建立连接。宿主已有构建工具时从 npm 子入口导入。静态网页也可以直接导入部署后的 `base/js/player-host.mjs`。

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

`container` 包含 iframe 和宿主底栏，以便一起全屏，省略时使用 iframe。默认从 iframe 地址推导课程 origin，重定向到其他 origin 的课程可显式传入 `origin`。连接限于 HTTP(S)。`timeoutMs` 默认 60000 毫秒，应覆盖课程首帧准备时间。可用 `await connection.whenReady()` 获取当前会话的播放器。持续挂载的底栏使用 `connection.subscribe()`，这样视频与 PPT 相互导航、iframe 刷新时都能取得新会话。旧会话的待处理调用以 `AbortError` 结束。移除宿主前调用 `stop()`、`unmount()` 和 `connection.disconnect()`。

### 宿主显式声明嵌入模式

`connectPlayer(iframe, { mode })` 支持 `standard` 和 `sandbox`。省略时保持 `standard`，兼容原有普通同源／跨源接入及旧版普通宿主协议，不根据握手失败自动降级。

| 模式 | 浏览器环境 | 初始化校验 |
|---|---|---|
| `standard` | 课程保留真实 HTTP(S) 来源 | 精确课程来源；课程继续按同源或 `V.config.hostOrigins` 校验宿主 |
| `sandbox` | 课程处于不透明来源 | 预期父子窗口、加载前声明的宿主来源和模式；握手后只通过专用 `MessagePort` 交换业务消息 |

使用 `playerUrl()` 在设置 iframe 地址前声明启动模式。声明必须早于课程脚本和受管子画面初始化，不能在 `whenReady()` 后再配置。该函数保留查询参数及已有 fragment 参数，写入 `html-video-mode`，沙箱模式额外写入 `html-video-host-origin`。

```js
import { connectPlayer, playerUrl } from 'html-video-base/host';

const mode = 'sandbox';
iframe.setAttribute('sandbox', 'allow-scripts');
iframe.src = playerUrl(courseUrl, { mode });
const connection = connectPlayer(iframe, { mode, container: playerContainer });
const player = await connection.whenReady();
```

普通模式可显式使用 `mode: 'standard'`，也可继续原有 `connectPlayer(iframe)`。沙箱模式必须使用支持该声明的新版课程运行时。对静态导出包，更新底座并重新导出；仅升级宿主 SDK 不会替换 ZIP 内的旧脚本。服务端也可在引擎之前注入 `globalThis.__htmlVideoHostConfig = { mode: 'sandbox', hostOrigin: 'https://learning.example' }`，其优先级高于 URL 参数。这个声明只配置通信策略，不会设置浏览器 sandbox 权限。

课程运行时要求声明与真实来源匹配，宿主与课程的模式必须一致；无效模式、环境不匹配或不允许的宿主均拒绝连接。请勿通过修改已加载页面的 fragment 切换模式，应销毁旧连接并按新声明重新加载课程。沙箱子页面由 `V.iframeSource` 传递启动策略，课件作者无需逐个重复声明；直接读取 `contentWindow` 上的 DOM 或业务对象仍须迁移到消息接口。

每次导航和重新连接都会关闭旧端口、取消待处理调用，旧初始化结果不会覆盖新连接。沙箱模式的浏览器隔离由宿主 iframe 属性和服务端 CSP 共同负责；服务器应同时限制包资源与子框架范围，并处理嵌套页面的 `frame-ancestors` 策略。

远端能力与本地同名。远端命令返回 Promise，可以 `await`，快照和订阅在宿主本地同步读取。全屏命令在父页面的用户点击回调内调用。音频受浏览器播放策略约束，`audio.blocked` 表示需要用户激活课程的声音。

## 能力清单

| 能力 | 快照中的主要字段 | 操作 |
|---|---|---|
| `playback` | `ready, available, playRequested, advancing, ended, buffering, errorCode, error, canRetry, sandbox` | `play(), pause(), replay(), retry()`。缓冲、拖动、切语言期间可保留播放意图 |
| `timeline` | `now, duration, scrubbing, canScrub`，时间单位为秒 | `seek(t), beginScrub(t), previewScrub(t), endScrub(t?)`。松手、取消或失焦时结束拖动，省略时间则提交最近预览位置 |
| `chapters` | `items, current, showMarks`。每章含 `id, index, title, start, duration, page` | `select(idOrIndex), next(), previous(), search(query), openResult(hit.time)`。幕序号从 0 开始，PPT 中 `page === null` 的幕没有可选页 |
| `speed` | `available, rate, rates` | `setRate(rate)` |
| `audio` | `available, volume, muted, muteSelected, hasVoice, hasBgm, voiceEnabled, bgmEnabled, voiceAudible, bgmAudible, blocked` | `setVolume(0…1), setMuted(on), setVoiceEnabled(on), setBgmEnabled(on), toggleVoice(), toggleBgm(), unlock()`。Enabled 表示用户选择，Audible 表示综合静音与轨道选择后的开关状态，浏览器阻止播放另看 blocked |
| `subtitles` | `visible, appearanceAvailable, size, align` | `setVisible(on), setAppearance({size, align})`。可只传一项。字号选 `small / medium / large`，对齐选 `left / center`，视频模式沿用课程偏好持久化 |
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
