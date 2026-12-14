# html-video-base

**简体中文** | [English](README.en.md)

用 HTML / CSS / JS 编写可交互视频的运行时底座与渲染工具链。视频在浏览器里可以直接点击、拖拽进度条，也能一键合成配音字幕、混合双音轨或逐帧导出高清 MP4 与纯静态站点。

---

## 核心设计

1. **画面是时间的纯函数**：`update(t, x)` 只由时间 `t` 决定画面状态，拖拽寻道、倍速切换与逐帧导出保持一致。
2. **动画跟着台词走**：用 `x.at(0, '关键词')` 对齐口播重音，改动文案或语速后卡点自动重算。
3. **底座与业务分离**：业务仓库只维护分镜脚本、样式与素材；开发态通过 `/base/*` 虚拟路由加载运行时，交付态打包为免 `node_modules` 的静态目录。

---

## 快速上手

### 1. 安装依赖

- 仅**预览与静态打包**（`serve` / `bundle`）只需要 Node.js（20+）。
- 需要**合成配音、重混或导出 MP4**（`build` / `mix` / `verify` / `audit` / `render`）时，再额外准备 Python 3.10+ 与 FFmpeg。

```bash
npm init -y
npm install html-video-base
```

首次使用 Python 音频工具链时，安装语音与混音依赖：

```bash
# macOS / Linux
python3 -m venv .runtime/venv
.runtime/venv/bin/pip install -r node_modules/html-video-base/requirements.txt

# Windows PowerShell
python -m venv .runtime/venv
.runtime/venv/Scripts/pip install -r node_modules/html-video-base/requirements.txt
```

### 2. 初始化并预览草稿

```bash
npx html-video init demo --title "产品介绍" --skill
npx html-video serve
```

浏览器打开 `http://localhost:8765/demo/?dev=1`。未生成配音前框架会按台词字数自动估算时长，直接可拖拽预览。

```text
videos/demo/
├── index.html       # 入口页面（挂载运行时、配置与分镜脚本）
├── video.config.js  # 画幅、音色、BGM、转场与播放器开关
├── style.css        # CSS 主题变量覆盖与分镜样式
└── js/scenes.js     # 分镜台词、卡点与纯函数动画
```

```js
const { h, appear, pop } = V.u;

V.scenes.push({
  title: '核心亮点',
  lines: ['声明台词和词锚卡点，即可直接预览并导出成片。'],
  build(root) {
    this.card = h('div', { class: 'hero-card' }, '所见即所得');
    root.append(this.card);
  },
  update(t, x) {
    pop(this.card, appear(t, x.at(0, '词锚卡点', -0.1), 0.35));
  },
});
```

### 3. 配音、校验与交付

```bash
npx html-video build demo        # 合成语音与 30Hz 包络、生成字幕、导出双音轨
npx html-video mix demo          # 台词未变时免联网重混配乐与音效
npx html-video verify demo       # 校验词锚、字幕分段与音画时长
npx html-video audit demo        # 无头浏览器巡检破图、越界、遮挡与幂等性
npx html-video render demo       # 多进程并发与增量缓存导出 MP4
npx html-video bundle --all      # 打包免 node_modules 的纯静态站点到 dist/
```

建议在业务仓库的 `package.json` 中映射常用命令（通过 `npm install html-video-base` 安装依赖）：

```json
{
  "private": true,
  "type": "module",
  "scripts": {
    "init": "html-video init",
    "serve": "html-video serve",
    "build": "html-video build",
    "mix": "html-video mix",
    "verify": "html-video verify",
    "audit": "html-video audit",
    "storyboard": "html-video storyboard",
    "render": "html-video render",
    "bundle": "html-video bundle",
    "docs": "html-video docs"
  }
}
```

---

## CLI 命令速查

| 命令 | 说明 |
| :--- | :--- |
| `html-video init <id> [--title "..."] [--aspect 16:9\|9:16\|1:1] [--skill]` | 初始化视频目录（加 `--skill` 导出 Agent 规范） |
| `html-video skill [--out .agents/skills/html-video]` | 导出内置 `SKILL.md` 与参考文档到项目 |
| `html-video docs [--en]` | 在终端打印本地手册与规范路径 |
| `html-video serve [port] [host] [--no-watch]` | 启动带虚拟 `/base/*`、Range 寻道与热更新的预览服务 |
| `html-video build [id] [--lang en] [--provider ...] [--bitrate 160k] [--mix-only] [--visual]` | 合成 TTS、词级时间轴、双音轨与字幕 |
| `html-video mix [id] [--lang en] [--bitrate 160k] [--visual]` | 复用缓存干声快速重混配乐与音效 |
| `html-video verify [id ...] [--stamp-baked] [--visual] [--strict] [--lang en]` | 校验词锚、字幕与物理音频同步 |
| `html-video audit [id ...] [--strict] [--screenshots <dir>] [--lang en]` | 无头浏览器版面、图片与幂等性巡检 |
| `html-video storyboard [id] [out.html] [--per-cue] [--pdf] [--lang en]` | 导出单文件图文分镜审阅单 |
| `html-video pptx <id> [out.pptx \| --publish] [--mode image\|editable] [--pages 1,3-5] [--lang en]` | 导出图片版或混合可编辑 PPTX 讲稿 |
| `html-video render [id] [out.mp4] [--workers N] [--scene K] [--range a:b] [--fps N] [--res 4k\|WxH] [--scale N] [--encoder auto\|libx264\|h264_nvenc\|h264_qsv] [--quality N] [--preset P] [--lang en] [--no-bgm] [--no-cache] [--no-frame-reuse]` | 按幕缓存与静止帧复用导出 MP4 |
| `html-video bundle [id ... \| --single \| --all] [--offline-pack] [--include-three] [--no-runtime \| --runtime-only] [--out dist]` | 打包精简静态包并写入 `html-video-package.json`（支持内容精简包与独立运行时导出） |

### 改稿后怎样确认可以交付

保留课程目录中的 `.html-video-build.json`。独立配音的课程修改了哪种语言，就用原配音参数重建该语言。`verify` 和 `render` 检查所选语种，`bundle` 检查整课。只重建英文后，过期的中文时序仍会阻止整课打包。旧课程没有构建记录时，工具会检查已有的朗读摘要和固化时间轴，并提示哪些文件无法核对。

渲染日志中的 `Cache dependencies` 说明能否按幕复用，`misses` 列出需要重算的幕号，从 0 开始。公共脚本可能读取其他幕时，改一幕可能需要重算整课。运行时拼接外部地址或读取实时数据的课程，交付前请用 `--no-cache --no-frame-reuse` 导出对照版本。

---

## 文档索引（按需阅读）

安装后所有文档随包存放在 `node_modules/html-video-base/` 中，也可以执行 `npx html-video docs` 或 `npx html-video skill` 获取：

| 文档 | 内容 |
| :--- | :--- |
| [创作与工程规范（SKILL.md）](skills/html-video/SKILL.md) | 目录规范、纯函数契约与排版门禁 |
| [配置、词表与混音参考](skills/html-video/references/configuration-and-audio.md) | 4 层配置继承、`tts.pronunciation`、`speechText`、停顿报告、母带与并发缓存 |
| [播放器、主题与 PPT 参考](skills/html-video/references/player-and-theming.md) | 双时钟、`x.pointer`、插件与控件、CSS 变量槽位、`loading.js`、PPTX 标记 |
| [多语言扩展指南](skills/html-video/references/i18n.md) | 按需启用 `locales/<lang>.js` 外挂翻译与 `sharedVoice` 模式 |
| [外部控栏北向接口](skills/html-video/references/player-host.md) | `controlsMode: 'external'`、同页与 `html-video-base/host` 跨 `iframe` 控制（[示例](examples/player-host/index.html)） |
| [帧状态与巡检接入](skills/html-video/references/frame-interfaces.md) | 公共帧快照与自定义渲染器接入 |
| [受管外部画面](skills/html-video/references/external-sources.md) | `V.frameSource` 与 `iframe` 生命周期管理 |
| [公共角色与交互组件](skills/html-video/references/components.md) | SVG / Canvas / 3D 角色编排、字幕伴随与交互控制 |
| [内容读取与采样巡检](skills/html-video/references/content-and-audit.md) | 元数据解析、采样点计算与批量截图 |
| [本仓开发指南](CONTRIBUTING.md) | 微内核组装（`npm run assemble`）、四层测试套件（`npm test` / `npm run test:full`）与圈复杂度门禁（`npm run lint:cc`） |
