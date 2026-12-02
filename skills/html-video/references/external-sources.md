# 外部受管画面

独立 Canvas、三维渲染器和 iframe 可以交给平台管理初始化、显隐与逐帧准备。业务提交当前希望显示的状态，平台在分镜更新后统一准备画面；精确定位、截图和导出等待相同的流程。

`V.frameSource()` 保留为底层扩展入口。通常优先使用 `V.managedSource()`；iframe 使用 `V.iframeSource()`。

## 接入本页渲染器

```js
let host;
const model = V.managedSource({
  id: 'model',
  element: () => host,
  active: frame => Boolean(V.scenes[frame.sceneIndex].usesModel),
  readyTimeoutMs: 15000,
  timeoutMs: 15000,
  async initialize({ signal, mode }) {
    return createModel(host, { signal, mode });
  },
  async prepare(state, frame, { signal, data }) {
    await data.renderAt(state, frame.now, { signal });
  },
  dispose() { releaseModel(); },
});

// 分镜 build() 创建并挂载 host；update() 只提交当前状态。
model.setState({ camera: [20, 15, 30], progress: 0.4 });
```

平台不解释 `state` 的字段。相机、屋顶、路线、拆解件、角色骨骼等状态由业务计算；业务适配器负责将它们应用到实际渲染器。

| 配置 | 用途 |
| --- | --- |
| `id` | 页面内唯一的画面源编号，出错时用于定位。 |
| `element()` | 返回宿主节点。自动初始化与截帧准备要求节点已经连接到页面；可以在 getter 内同步创建占位宿主。登记画面源时不会执行此函数。 |
| `active(frame, state)` | 可选的场景归属或显示条件。未指定时，非空状态视为活跃；平台通过宿主的 `visibility` 隐藏或恢复显示。 |
| `preload` | 可为布尔值或 `(environment, frame) => boolean`，默认关闭。宿主连接后在空闲时机按幕串行预加载，若用户切入对应场景则立刻插队优先就绪。 |
| `initialize({ signal, mode, yield, runSteps, reportProgress })` | 一次初始化，可返回 Promise 和渲染器数据。`mode` 为 `record`、`ppt` 或 `interactive`；`yield()` 与 `runSteps(items, fn, { budgetMs })` 用于非录制模式下按帧预算分片让出主线程并自动响应取消（录制模式下直通执行）；`reportProgress(ratio, label)` 可向首屏 `#video-loading` 进度条（确定态）、中途 `#buffering-status` 细进度条与宿主 `playback` 快照上报 `0` 至 `1` 的准备进度。返回值作为后续 `prepare` 的 `context.data`。 |
| `prepare(state, frame, { signal, mode, yield, runSteps, data })` | 应用当前提交状态，并在画面可截图后完成。返回 Promise 时，精确定位和导出会等待。 |
| `readyTimeoutMs` | 初始化超时，默认 15000 毫秒。新帧不会重启这段等待。 |
| `timeoutMs` | 单帧准备超时，默认 15000 毫秒；从初始化完成后开始计时。 |
| `dispose()` | 可选的资源释放函数，可以返回 Promise。 |

句柄提供以下操作：

- `setState(state)`：提交期望状态，不直接调用渲染器。传入 `null` 或 `undefined` 时隐藏宿主，并停止等待它的逐帧准备；已开始的初始化继续共享。
- `ready()`：显式预加载，返回共享的初始化 Promise 和初始化数据。
- `retry()`：初始化失败后显式发起一次新尝试。初始化成功或仍在进行时，返回已有 Promise。
- `status`：读取初始化阶段：`idle`、`loading`、`ready`、`failed` 或 `disposed`。
- `state`：读取最近提交的状态，便于业务巡检；不要通过它修改已提交的对象。
- `dispose()`：取消等待、移除平台回调并释放资源。可以 `await`；重复调用返回同一个清理 Promise。

初始化失败会保留失败结果，不会自动反复重试。初始化函数应检查自己的 `signal`，并清理取消时已经创建的部分资源。销毁后的句柄不能重试，应重新登记。

## 接入 iframe

父页面创建宿主和其中的 iframe，但不必提前设置 iframe 的 `src`：

```js
const model = V.iframeSource({
  id: 'model',
  src: 'assets/model/index.html',
  element: () => host, // 也可以直接返回 iframe
  active: frame => Boolean(V.scenes[frame.sceneIndex].usesModel),
  preload: env => !env.isRecord,
});

model.setState({ camera: [20, 15, 30], progress: 0.4 });
```

平台按父页面启动模式设置 URL 中的 `record`、`capture`、`ppt` 参数，并通过协议传递模式。需要完全自行维护 URL 参数时设置 `passMode: false`。`origin` 默认取目标 URL 的来源，也可以显式指定完整来源，例如 `https://model.example.com`；不接受 `*` 或不透明来源。

子页面在业务桥接脚本之前加载平台客户端。路径按实际目录调整：

```html
<script src="../../../base/js/frame-client.js"></script>
<script src="model-adapter.js"></script>
```

客户端不依赖 `V` 或 Three.js：

```js
const client = VFrameClient.connect({
  // 默认从 document.referrer 获取父页面来源；没有 referrer 时应显式填写。
  origin: 'https://video.example.com',
  async initialize({ signal, mode, runSteps, reportProgress }) {
    await runSteps(parts, async (part, index) => {
      await model.buildPart(part);
      reportProgress((index + 1) / parts.length, part.name);
    });
    model.setMode(mode);
  },
  async prepare(state, frame, { signal, mode, runSteps }) {
    await model.renderAt(state, frame.now, { signal, mode, runSteps });
  },
  dispose() { return model.dispose(); },
});
```

父子端默认建立专用 `MessagePort` 通道并校验证明来源、窗口、连接编号和请求编号，同时自动透传沙箱嵌入策略；旧请求的完成消息不会确认新帧。针对未升级到 `frame-client.js` 的旧版 `window.postMessage` 子页回退仅保留在 `standard` 模式（首次命中会输出弃用告警），`sandbox` 模式已禁用，该兼容分支计划于 `3.0` 移除，业务自定义子页需及时升级。子端可通过 `client.ready` 和 `client.frameId` 读取初始化完成状态及最后完成的帧编号。父端销毁连接时会调用子端的 `dispose`；本地 `client.dispose()` 还会移除协议监听。子端释放函数应允许在初始化未完成时执行。

iframe 自行导航或刷新后，应销毁旧句柄并重新登记，避免沿用上一页的初始化结果。

对已启用 `loading.js` 的课程，受管画面和 iframe 可设置 `startup: true`，也可传 `startup: env => env.mode === 'interactive'`。播放器在加载页期间等待这些资源完成初始化，即使起播分镜暂时用不到它们。在播放器的 `onStart` 回调中挂载这些资源的宿主元素。适合把会明显卡住开播的同步初始化提前完成。`preload` 仍可用于允许在播放时继续准备的资源。

## iframe 资源缓存

预览服务为普通静态文件返回 `ETag`。浏览器再次访问时会校验该版本，文件未变时服务器返回 `304`，浏览器复用本地副本。

如果 iframe 页面较大，可在课程的 `index.html` 中声明它：

```html
<meta name="video-versioned-asset" id="model-page" content="assets/model/index.html">
```

将 `V.iframeSource()` 的 `src` 设为 `() => document.getElementById('model-page').content`。预览读取源文件。打包时，框架在同一目录生成带内容指纹的副本，并更新这条声明。直接引用原路径的页面仍可访问原文件。`content` 填课程内的相对文件路径，查询参数由 `src` 追加。

框架静态服务对带指纹的文件启用长期浏览器缓存。发布包也会生成 `_headers`。使用其他静态托管时，将其中的规则应用到托管服务，课程入口继续按普通页面校验更新。

## 渲染器的责任

初始化的 `signal` 与逐帧准备的 `signal` 相互独立。交互播放会让每个源完成当前任务，再处理最新一帧及该帧提交的状态。精确定位、切幕和源失活会取消过期的准备，已经开始的初始化仍可共享。异步适配器须在写入画面前检查逐帧 `signal`。

录制模式下，适配器应停用自由镜头、自发补间等独立更新，再按指定时间计算完整画面。平台不会拦截任意外部程序的 RAF 或计时器，也不会替模型计算领域状态。

每次 `prepare` 的完成都应表示本帧已可截图。仅表示“加载完成”或“更新请求已发送”不足以完成本帧准备。

交互播放等待当前受管画面完成初始化，等待期间保留环境动画。初始化或画面准备失败时，播放器显示重试入口；重试会重新初始化失败的画面。iframe 内需要使用播放器快捷键时，由业务桥接器向父页面转发允许的按键，并校验来源窗口和 origin。

交互播放时，iframe 初始化完成后，`V.iframeSource` 在画面不属于当前分镜时将 iframe 暂时设为 `display:none`，让浏览器暂停隐藏画面的动画回调，同时保留已加载实例。重新进入分镜时恢复显示，精确定位仍等待本帧准备完成。录制模式保留 iframe 布局，避免尺寸变化影响精确画面。自定义受管画面可用 `onVisibilityChange(visible, frame)` 接收显隐变化，回调仅在显隐变化时触发。

## 重型 3D 与 WebGL 子页性能约束

单域名 `sandbox` 下嵌套的 `iframe` 仍与课程页面共享主线程，主线程上的长任务会直接冻结宿主控制栏交互：

- **禁止长阻塞初始化**：交互与 PPT 模式下，单次同步任务不应阻塞主线程超过 50 毫秒；若初始化期触发 300 毫秒以上主线程阻塞，引擎会自动在控制台输出告警。重型建模和资源准备应拆入 `runSteps(items, fn, { budgetMs })` 或分步 `await yield()`，让浏览器保持响应并在切幕时立即中止旧任务。
- **合并材质与批量并行编译**：优先合并相同类型的着色器与几何体；场景装配完成后在交互模式调用一次 `await renderer.compileAsync(scene, camera)` 触发并行编译，不要在循环内对每个材质串行 `await compileAsync`。
- **避免交互态同步 GPU 阻塞**：仅在 `mode === 'record'` 需要截帧时开启 `preserveDrawingBuffer: true` 或等待管线提交，交互浏览禁止调用 `gl.finish()`。
- **沙箱下离屏渲染写法**：在 `<iframe sandbox="allow-scripts">`（`origin === 'null'`）环境中，`new Worker(blobUrl, { type: 'module' })` 会被浏览器拦截。需要配合 `OffscreenCanvas` 在后台线程建模与渲染时，请使用普通（Classic）`Blob` Worker，并在 Worker 内部通过 `await import(url)` 按需加载带静态资源 CORS 头的脚本模块。
