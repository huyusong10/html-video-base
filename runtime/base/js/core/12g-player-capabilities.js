/* 按能力提供稳定的只读快照。播放器各模块仍然持有自己的运行状态。 */
(function (V) {
  function freezeData(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    Object.values(value).forEach(freezeData);
    return Object.freeze(value);
  }

  function sameFields(a, b) {
    return a && Object.keys(b).every(key => Object.is(a[key], b[key]));
  }

  V._rt.factories.freezePlayerData = freezeData;
  V._rt.factories.createPlayerCapabilities = function (definitions) {
    const topics = new Map();
    const capabilities = {};
    const pending = new Set();
    let scheduled = false;

    for (const [name, { read, commands }] of Object.entries(definitions)) {
      const listeners = new Set();
      let snapshot, published;
      function getSnapshot() {
        const next = read();
        if (!sameFields(snapshot, next)) snapshot = freezeData(next);
        return snapshot;
      }
      function subscribe(listener) {
        if (typeof listener !== 'function') throw new TypeError('Expected a listener');
        if (!listeners.size) published = getSnapshot();
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
      function notify() {
        const next = getSnapshot();
        if (Object.is(next, published)) return;
        published = next;
        for (const fn of [...listeners]) {
          try { fn(next); } catch (error) { console.error(error); }
        }
      }
      topics.set(name, { listeners, notify });
      capabilities[name] = Object.freeze({ ...commands, getSnapshot, subscribe });
    }

    function flush() {
      scheduled = false;
      const changes = [...pending];
      pending.clear();
      for (const topic of changes) if (topic.listeners.size) topic.notify();
    }
    function changed(...names) {
      for (const name of names) {
        const topic = topics.get(name);
        if (topic.listeners.size) pending.add(topic);
      }
      // 一次跳转或切语言可能同时修改多个模块，在本轮同步操作提交后再通知宿主。
      if (!scheduled && pending.size) {
        scheduled = true;
        queueMicrotask(flush);
      }
    }
    return { capabilities: Object.freeze(capabilities), changed };
  };
})(globalThis.V = globalThis.V || {});
