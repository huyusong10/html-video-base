# 配置体系、语音词表与混音参数参考

当需要定制多级配置继承、调整发音断句规则、配置双音轨混音母带或调节渲染并发时查阅本参考。

## 1. 四层配置合并规则

`V.getCfg()` 按由低到高顺序读取并合并配置：

1. 框架内置默认值
2. `V.projectDefaults`（工程级默认）
3. `V.themeDefaults`（主题级默认）
4. `V.config`（单片课程配置）
5. `V.locale(...)`（当前激活语种覆写）

工程与主题脚本放在 `video.config.js` 之前加载，浏览器运行时与 `build` / `verify` / `render` 工具会读取同一套结果。

- 顶层标量与数组按层整体替换；未填写的字段继承上层。
- `ui`、`tts`、`bgm`、`sfx` 对象支持按字段局部覆盖。
- 设 `tts: false`、`bgm: false` 或 `sfx: false` 可分别彻底关闭对应轨道。

## 2. 发音词表与单句断句（`tts`）

### 发音映射 `tts.pronunciation`

```js
V.config = {
  tts: {
    polyphoneFix: true,
    pronunciation: {
      'Win+L': 'Win 加 L',
      AI: 'A I',
      AxisOne: false, // 设 false 取消上层继承，保留原词送往 TTS
    },
  },
};
```

- 字面精确匹配，长词优先，每处只替换一次；仅影响朗读输入，不改写字幕。
- 设 `tts.polyphoneFix: false` 可关闭通用多音词纠偏，同时保留自定义词表。
- 原有顶层 `pronunciation` 字段仍兼容读取，优先与 `tts.pronunciation` 合并。

### 单句停顿与重读断句

在台词对象中使用 `speechText` 与 `pause`：

```js
lines: [
  {
    text: '发现异常后执行命令。',
    speechText: '发现异常后，执行命令。',
    pause: 0.25,
  },
];
```

- `speechText` 只调整中文句读停顿标点，不改写实词、数字、缩写和发音词条。
- 引擎先按 `speechText` 断句再套用词表；字幕继续显示 `text`。
- 句间留白由 `gap + pause` 控制；仅改句间间隔用 `mix`，改动朗读文本则重新运行 `build`。

### 停顿排查报告

设置 `pauseReport: true` 后，`build`、`mix`、`verify` 会在 `.runtime/reports/<video-id>/pauses.md` 生成句间与句内低声段排查报告（外语版本有独立文件）。未测段落标记为「未测」，报告不会进入静态包。

## 3. 混音母带与配乐轨配置

| 配置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `audioMaster` | `false` | 默认零染色直通，仅做整轨响度对齐与峰值限幅；可选 `'clean'` 或 `'speech'` |
| `audioTargetLufs` | `-15` | 整轨目标响度（LUFS），搭配 `-1.0 dBTP` 零延迟限幅 |
| `audioBitrate` | `'160k'` | 人声与音效主轨 `soundtrack.m4a` AAC 码率 |
| `bgmBitrate` | `'128k'` | 独立配乐轨 `bgm.m4a` AAC 码率 |
| `audioEncoder` | `'auto'` | 按 `libfdk_aac > aac_at > aac_mf (>=96k) > aac` 自动择优 |

- **共享不烘焙配乐**：在 `V.config` 中设 `bgm: { src: '../assets/theme.m4a', bake: false }`，构建期不把配乐烘进分课程 `bgm.m4a`，改为播放端按 `0.4s` 节拍实时循环与闪避，显著减小多课程静态包体积。
- **单幕配乐压低或静默**：在单幕对象设 `bgm: false`、`bgm: 0.25` 或 `bgm: { volume: 0.25 }`，混音期按 `0.4s` 平滑包络淡入淡出。
- **干声缓存**：`voice.py` 按单句朗读输入做 SHA-256 缓存，保持原生采样率无损落盘。

## 4. 渲染并发与按幕缓存

- 导出 MP4 时，框架按可用逻辑 CPU 分配并发（默认自动上限 8 个 worker），短片段会减少 worker 数避免重复启动浏览器页面。
- 重度 WebGL / 3D 课程可在配置设 `render: { maxAutoWorkers: 2 }` 限制自动并发；命令行 `--workers N` 或环境变量 `WORKERS=N` 可显式覆盖。
- 增量缓存键自动追踪入口 HTML 引入的本地脚本、样式及其 `@import` 传递依赖、视觉素材以及导出分辨率 / 编码配置。
