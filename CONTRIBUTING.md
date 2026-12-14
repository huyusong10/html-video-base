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
- 仓库强制检查 JS/MJS/Python 函数的圈复杂度（生产代码 `<= 14`，测试代码 `<= 20`）。`npm run lint:cc` 与健康度报告共用 Acorn 和 Python 标准库 `ast` 的扫描结果。

### 复测代码健康度

在仓库根目录运行 `npm run check:health`。报告按全仓、非测试代码和测试代码分别列出得分、原始等级、红黄灯评级上限和通过率，列出超限文件、相关函数或对象和最近 20 次提交中的改动次数。评分口径见[健康度评估](HEALTH.md)，行为复测、改动边界和验收条件见[系统重构方案](REFACTORING.md)。

文件规模、同分排序、汇总权重和基线中的 `lines` 都使用逻辑行数。JSON 的 `metrics.lines` 表示单文件逻辑行数，`summary.lines` 表示全仓逻辑行数。实际源码行数另见文件或汇总的 `physicalLines`。定位超限字段时，`line` 仍为源码行号，`scope` 标识声明所在的函数或模块。同名局部变量分别计量，多个闭包引用同一外层变量时合并字段。

| 命令 | 用途 |
| :--- | :--- |
| `node tools/check-health.mjs` | 只读报告，不比对基线 |
| `npm run check:health` | 比对[现有基线](tools/health-baseline.json)，新增超限、原超限值增大，或基线中仍保留已达标和已删除的项目时返回 1 |
| `npm run --silent check:health -- --json` | 输出完整 JSON，包含每个文件的测量值、峰值位置、达到复杂度上限的函数和基线变化 |
| `npm run check:health -- --strict` | 忽略基线，只要有超限项就返回 1 |
| `npm run check:health -- --update-baseline` | 用当前全部超限值覆盖基线。先检查回退项，再核对写入后的差异，避免把新增问题纳入豁免 |

扫描失败、输入为空或基线无效时，命令返回 2。基线只影响退出状态，不改变得分。健康度比对独立于 `npm test` 和 `npm run test:full`，这两条命令继续执行原有圈复杂度门禁。

## 3. 分层测试命令

| 命令 | 适用时机 | 覆盖内容 |
| :--- | :--- | :--- |
| `npm run test:unit` | 改逻辑随手跑（亚秒级） | 纯 JS/VM 沙箱、CLI 参数、缓存键、路径安全、文档同步 |
| `npm run test:pipeline` | 改动混音、配音、同步校验或静态打包 | `voice.py`、`mix.py`、`verify-sync.mjs`、`bundle.mjs`、`http-static.mjs`、`render-ffmpeg` |
| `npm run test:browser:fast` | 改动宿主协议或播放器核心逻辑 | 宿主嵌入、沙箱、外部控制栏、核心交互（并发 3 + 进程内浏览器复用） |
| `npm run test:browser` | 改动全部浏览器运行时与导出能力 | 全量浏览器用例（含 PPTX、帧复用、多语种、启动恢复、3D 长任务与进度条，并发 3） |
| `npm run test:e2e` | 改动 CLI 串联入口 | 精简后的端到端工作流与特殊路径验收 |
| `npm test` | 日常提交门禁（快速） | `assemble --check`、`lint:cc`、`test:unit`、`test:pipeline`、`test:browser:fast` |
| `npm run test:full` | 跨模块重构与合入 `main` 全量门禁 | `assemble --check`、`lint:cc`、`test:unit`、`test:pipeline`、`test:browser`、`test:e2e` |

## 4. `.runtime/` 清洁约束

- 测试临时目录一律通过 [temp-dir.mjs](tests/helpers/temp-dir.mjs) 的 `withTempDir()` 创建与回收。
- `.runtime/` 仅保留本地 Python 虚拟环境 `.runtime/venv`；测试运行后不应残留散落临时目录。
