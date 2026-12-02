/* 发布物从课程页面的 alternate 声明发现，内置底栏与宿主共享同一个离线任务。 */
(function (V) {
  V._rt.factories.createPlayerDownloads = function (loadLibrary, changed) {
    let items = [];
    let active = null, status = 'idle', percent = 0, error = null;

    function languageRank(link, lang) {
      const candidate = link.hreflang.toLowerCase();
      if (!candidate || candidate === 'x-default') return 1;
      // 例如 zh-Hant-HK 可回退到 zh-Hant、zh，再回退到通用文件。
      return candidate === lang || lang.startsWith(candidate + '-') ? 1 + candidate.length : 0;
    }
    function isDirectOfflineArchive(link) {
      return link.type === 'application/zip' || /\.zip(?:[?#]|$)/i.test(link.getAttribute('href') || '');
    }
    function isOfflineDownloadAllowed(directArchive) {
      if (directArchive) return true;
      // 沙箱不透明源会以 Origin: null 拉取清单且默认禁用 iframe 内 blob 下载，仅允许预打包静态 .zip（<link data-offline-pack type="application/zip">）。
      return location.protocol !== 'file:' && V._rt.embedding?.mode !== 'sandbox';
    }
    function resolveDownloadFilename(id, cfg, entry) {
      if (id !== 'offline') return (cfg.id || 'presentation') + (id === 'editable' ? '-editable' : '') + '.pptx';
      return entry.direct ? (cfg.id || 'offline-pack') + '.zip' : null;
    }
    function discover(cfg) {
      const best = new Map();
      const lang = (V.getActiveLang() || V.getBaseLang()).toLowerCase();
      for (const link of document.querySelectorAll('link[rel~="alternate"][href]')) {
        const id = resourceId(link);
        const rank = languageRank(link, lang);
        if (id && rank > (best.get(id)?.rank || 0)) best.set(id, { rank, href: link.href, direct: id === 'offline' && isDirectOfflineArchive(link) });
      }
      items = ['image', 'editable', 'offline'].filter(id => best.has(id)).map(id => {
        const key = { image: 'downloadPptxImage', editable: 'downloadPptxEditable', offline: 'downloadOfflinePack' }[id];
        const entry = best.get(id);
        return { id, label: V.uiStr(key), href: entry.href, filename: resolveDownloadFilename(id, cfg, entry) };
      });
    }
    function resourceId(link) {
      if (V.environment.isRecord) return null;
      if (link.hasAttribute('data-offline-pack')) return isOfflineDownloadAllowed(isDirectOfflineArchive(link)) ? 'offline' : null;
      if (!V.pptMode || link.type !== 'application/vnd.openxmlformats-officedocument.presentationml.presentation') return null;
      return link.dataset.pptxMode || 'image';
    }
    async function start(id) {
      const item = items.find(entry => entry.id === id);
      if (!item) throw new RangeError('Unavailable download: ' + id);
      if (id !== 'offline' || item.filename) {
        const anchor = document.createElement('a');
        anchor.href = item.href;
        anchor.download = item.filename;
        anchor.click();
        return;
      }
      if (active) throw new DOMException('Download in progress', 'InvalidStateError');
      active = new AbortController();
      const signal = active.signal;
      status = 'running';
      percent = 0;
      error = null;
      changed();
      try {
        const lib = await loadLibrary();
        signal.throwIfAborted();
        await lib.downloadOfflinePack(item.href, { signal, onProgress(p) { percent = p.percent; changed(); } });
        status = 'done';
        percent = 100;
      } catch (cause) {
        status = signal.aborted ? 'cancelled' : 'failed';
        if (!signal.aborted) error = String(cause.message || cause);
        throw cause;
      } finally {
        active = null;
        changed();
      }
    }
    return { discover, read: () => ({ items, status, percent, error }), start, cancel: () => active?.abort() };
  };
})(globalThis.V = globalThis.V || {});
