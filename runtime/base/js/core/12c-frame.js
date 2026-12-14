/* 公共帧快照与外部画面准备；业务组件通过 Promise 参与精确定位。 */
(function (V) {
  let current = null, sequence = 0, lastTick = 0, controller = null, prepared = null;
  const sources = new Map();
  const previews = new Map();
  const progressListeners = new Set();
  const reportedErrors = new WeakSet();
  let heldId = 0;

  function aggregateProgress(list) {
    let total = 0, count = 0, label = '';
    for (const source of list) {
      if (source.status?.() !== 'loading') continue;
      const info = source.progress?.();
      if (!info || typeof info.value !== 'number') continue;
      total += info.value;
      count++;
      if (!label && info.label) label = info.label;
    }
    return { progress: count ? total / count : null, progressLabel: label };
  }

  function abortError() { return new DOMException('Frame superseded or source removed', 'AbortError'); }

  function sceneFrame(base, scene, index) {
    return Object.freeze(Object.assign({}, base, {
      sceneIndex: index,
      lt: base.now - scene.start,
      sceneClock: base.clock - scene.start,
      energy: V.getSceneEnergy(scene, index, base.now - scene.start),
    }));
  }

  function begin(scene, index, now, clock, idle, options) {
    if (options.precise || options.isRecord || current?.sceneIndex !== index) {
      for (const source of previews.keys()) cancelPreview(source);
    }
    if (controller) controller.abort();
    controller = new AbortController();
    prepared = null;
    const ts = performance.now();
    const uiDt = options.isRecord || options.precise || !lastTick ? 0 : Math.min(0.1, (ts - lastTick) / 1000);
    lastTick = ts;
    const pointer = options.isRecord
      ? { x: 0, y: 0, nx: 0, ny: 0, sx: 0, sy: 0, rawX: 0, rawY: 0, active: false, inside: false, down: false, presence: 0, overUI: false }
      : Object.assign({}, V.pointer);
    current = sceneFrame({ id: ++sequence, now, clock, alive: clock, idle, uiDt,
      playing: options.playing, ended: options.ended, isRecord: options.isRecord,
      buffering: Boolean(options.buffering),
      subsEnabled: options.subsEnabled !== false,
      precise: Boolean(options.precise || options.isRecord),
      pptMode: Boolean(V.pptMode), pointer: Object.freeze(pointer) }, scene, index);
    return current;
  }

  function forScene(scene, index) {
    if (!current) return null;
    return index === current.sceneIndex ? current : sceneFrame(current, scene, index);
  }

  function isActive(source, frame) {
    const el = source.element();
    return Boolean(el && el.isConnected && source.active(frame));
  }

  function activeSources(frame) {
    return [...sources.values()].filter(source => isActive(source, frame));
  }

  function sourceError(source, frame, error) {
    if (error?.name === 'AbortError') return error;
    return new Error(`Frame source "${source.id}" failed (scene=${frame.sceneIndex}, time=${frame.now.toFixed(3)}): ${error?.message ?? String(error)}`, { cause: error });
  }

  function report(error, frame = current) {
    if (error?.name === 'AbortError') return;
    if (typeof error?.message !== 'string') error = new Error(String(error), { cause: error });
    let cause = error;
    const seen = new Set();
    while (cause.cause && !seen.has(cause.cause)) { seen.add(cause); cause = cause.cause; }
    if (typeof cause === 'object' && cause !== null) {
      if (reportedErrors.has(cause)) return;
      reportedErrors.add(cause);
    }
    console.error(error);
    try { V.emit('onFrameError', { frame, error }); }
    catch (cause) { console.error(new Error(`onFrameError callback failed: ${cause?.message ?? String(cause)}`, { cause })); }
  }

  function captureRequest(source, frame) {
    return { frame, state: source.captureState?.() };
  }

  function prepareSource(source, task, parentSignal) {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    parentSignal.addEventListener('abort', cancel, { once: true });
    source.pending.add(abort);
    let timer, onAbort, timeoutError;
    const stopped = new Promise((_, reject) => {
      onAbort = () => reject(timeoutError || abortError());
      abort.signal.addEventListener('abort', onAbort, { once: true });
    });
    if (parentSignal.aborted) abort.abort();
    const work = Promise.resolve().then(() => source.ready ? source.ready() : undefined).then(() => {
      if (abort.signal.aborted) throw abortError();
      task.started = true;
      const { frame, state } = task.request;
      timer = setTimeout(() => {
        timeoutError = new DOMException(`Preparation timed out after ${source.timeoutMs}ms`, 'TimeoutError');
        abort.abort();
      }, source.timeoutMs);
      return source.prepare(frame, { signal: abort.signal }, state);
    });
    return Promise.race([work, stopped]).catch(error => {
      if (!parentSignal.aborted && error?.name !== 'AbortError') source.onPrepareError?.();
      throw sourceError(source, task.request.frame, error);
    }).finally(() => {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', cancel);
      abort.signal.removeEventListener('abort', onAbort);
      source.pending.delete(abort);
    });
  }

  function prepare(frame) {
    if (frame !== current) return Promise.reject(abortError());
    if (!prepared) {
      const signal = controller.signal;
      const attempt = Promise.resolve().then(() => activeSources(frame)).then(list =>
        Promise.all(list.map(source => prepareSource(source, { request: captureRequest(source, frame) }, signal))));
      // 失败请求不能污染同帧的重试，也不能清空已经切换到的新帧。
      prepared = attempt;
      attempt.catch(() => { if (prepared === attempt) prepared = null; });
    }
    return prepared.then(() => {
      if (frame !== current || controller.signal.aborted) throw abortError();
      return frame;
    });
  }

  function cancelPreview(source) {
    const task = previews.get(source);
    if (!task) return;
    previews.delete(source);
    task.controller.abort();
  }

  function runPreview(source, request) {
    const task = { request, next: null, started: false, controller: new AbortController() };
    previews.set(source, task);
    prepareSource(source, task, task.controller.signal).catch(error => report(error, task.request.frame)).finally(() => {
      if (previews.get(source) !== task) return;
      previews.delete(source);
      if (task.next && source.status?.() !== 'failed') runPreview(source, task.next);
    });
  }

  function queuePreview(source, frame) {
    if (source.status?.() === 'failed') return;
    const request = captureRequest(source, frame);
    const task = previews.get(source);
    if (!task) runPreview(source, request);
    else if (task.started) task.next = request;
    else task.request = request;
  }

  function preview(frame) {
    if (frame !== current) return;
    if (frame.precise) {
      prepare(frame).catch(error => report(error, frame));
      return;
    }
    try {
      // 每个源只保留一个进行中的预览和最新的待处理帧。
      const active = new Set(activeSources(frame));
      for (const source of previews.keys()) if (!active.has(source)) cancelPreview(source);
      for (const source of active) queuePreview(source, frame);
    } catch (error) { report(error, frame); }
  }

  function removeSource(source) {
    if (sources.get(source.id) !== source) return;
    sources.delete(source.id);
    cancelPreview(source);
    for (const pending of source.pending) pending.abort();
    return source.dispose?.();
  }

  V.frameSource = function (definition) {
    if (!definition || !definition.id || typeof definition.element !== 'function' || typeof definition.prepare !== 'function') {
      throw new TypeError('frameSource requires id, element() and prepare()');
    }
    if (sources.has(definition.id)) throw new Error(`Duplicate frame source: ${definition.id}`);
    const timeoutMs = definition.timeoutMs === undefined ? 15000 : Number(definition.timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('frameSource timeoutMs must be positive');
    const source = Object.assign({ active: () => true }, definition, { timeoutMs, pending: new Set() });
    sources.set(source.id, source);
    return () => removeSource(source);
  };

  V.getFrameState = () => current;
  V._rt.frameRuntime = { begin, forScene, prepare, report,
    abortStartup() {
      // 启动失败只能重新加载。受管源的初始化和预热独立于帧信号，须注销才能终止。
      // 清理异常单独报告，不得掩盖启动失败或让失败提示等待第三方 dispose。
      controller?.abort();
      for (const source of [...sources.values()]) {
        try { Promise.resolve(removeSource(source)).catch(error => report(error)); }
        catch (error) { report(error); }
      }
    },
    prepareStartup() {
      return Promise.all(Array.from(sources.values(), source => source.prepareStartup?.()));
    },
    readiness() {
      const list = current ? activeSources(current) : [];
      return { waiting: list.some(source => source.status && source.status() !== 'ready'),
        failed: list.some(source => source.status?.() === 'failed'),
        ...aggregateProgress(list) };
    },
    startupProgress() {
      return aggregateProgress([...sources.values()]);
    },
    onProgress(fn) {
      progressListeners.add(fn);
      return () => progressListeners.delete(fn);
    },
    notifyProgress() {
      for (const fn of [...progressListeners]) {
        try { fn(); } catch (error) { console.error(error); }
      }
    },
    retryActive() {
      return Promise.all((current ? activeSources(current) : []).map(source => source.retry?.()));
    },
    signal(frame) {
      if (!current || frame !== current) throw abortError();
      return controller.signal;
    },
    isHeld: () => Boolean(current && heldId === current.id),
    hold(frame) {
      heldId = frame.id;
      return () => { if (heldId === frame.id) heldId = 0; };
    },
    hasActive: () => Boolean(current && activeSources(current).length),
    preview,
  };
})(globalThis.V = globalThis.V || {});
