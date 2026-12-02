# 参与 `html-video-base` 开发

面向维护工具链与运行时底座的开发者。

## 1. 目录结构

```text
├── bin/html-video.mjs              # npx 全局/本地二进制入口
├── runtime/base/js/core/           # 微内核模块源码（改动后须重新组装）
├── runtime/base/js/src/            # 统一策略与独立子页客户端源码（embedding-policy.js、frame-client.js，不打入静态包）
├── runtime/base/js/engine.js       # 组装产物，直接运行与发布使用
├── runtime/base/js/frame-client.js # 组装产物，独立载入子 iframe（不依赖全局 V）
├── tools/                          # CLI、构建、校验、巡检、渲染与打包工具
│   └── lib/                        # 环境探测、媒体配置、沙箱、浏览器、CLI 参数封装
├── skills/html-video/              # AI Agent 规范与按需参考手册
├── examples/player-host/           # iframe 外部控制栏示例
└── tests/                          # 四层回归测试体系与公共夹具
    ├── helpers/                    # temp-dir、browser-pool、fixtures
    ├── unit/                       # 纯单测（VM / 配置 / 缓存标识 / 文档同步，秒级）
    ├── pipeline/                   # 节点与 Python 音画、混音、静态打包集成测试
    ├── browser/                    # Playwright Chromium 交互、帧复用、字幕与宿主测试
    └── e2e/                        # 全链路流程回归
```

## 2. 运行时组装与复杂度门禁

- 修改 `runtime/base/js/core/*.js` 或 `runtime/base/js/src/*.js` 后必须执行 `npm run assemble` 更新组装产物（`engine.js` 与 `frame-client.js`）。嵌入策略工厂维护在 `runtime/base/js/src/embedding-policy.js`，组装时同时注入 `engine.js` 与独立 `frame-client.js`（由 `runtime/base/js/src/frame-client.js` 封装，不依赖或创建页面全局 `V`）；静态打包会自动排除 `core/` 与 `src/` 源码目录。
- 仓库强制检查 JS/MJS/Python 函数的圈复杂度（生产代码 `<= 14`，测试代码 `<= 20`），由基于 `acorn` AST 的 `npm run lint:cc` 校验。

## 3. 分层测试命令

| 命令 | 适用时机 | 覆盖内容 |
| :--- | :--- | :--- |
| `npm run test:unit` | 快速改逻辑与本地迭代 | VM 沙箱、配置与 BGM 一致性、缓存键、路径安全、文档同步 |
| `npm run test:pipeline` | 改动混音、配音、同步校验或静态打包 | `voice.py`、`mix.py`、`verify-sync.mjs`、`bundle.mjs`、`http-static.mjs`、`render-ffmpeg` |
| `npm run test:browser` | 改动播放器运行时、控制栏、帧复用或 PPTX | Chromium 实景交互、阴影 DOM 与帧复用、iframe 宿主、`pptx.mjs`（默认并发 2） |
| `npm run test:e2e` | 发布前或重构工具链串联入口 | 完整工作流端到端验收 |
| `npm test` | 日常提交门禁 | `assemble --check`、`lint:cc`、`test:unit`、`test:pipeline` |
| `npm run test:full` | 跨模块重构与发版前全量门禁 | `npm test` + `test:browser` + `test:e2e` |

## 4. `.runtime/` 清洁约束

- 测试临时目录一律通过 [temp-dir.mjs](tests/helpers/temp-dir.mjs) 的 `withTempDir()` 创建与回收。
- `.runtime/` 仅保留本地 Python 虚拟环境 `.runtime/venv`；测试运行后不应残留散落临时目录。
