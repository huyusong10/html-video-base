/* core/13a-player-assets.js · 舞台音视频、CSS 背景图、Web 字体与首帧资源就绪等待 */
(function (V) {
  V._rt.factories.createPlayerAssets = function (ctx) {
    const { S, RECORD } = ctx;
    const rt = V._rt;

    function waitVideoReady(vid, minimum, timeoutMs, signal) {
      return new Promise(resolve => {
        if (vid.error) { resolve(false); return; }
        const isReady = () => vid.readyState >= minimum && !vid.seeking;
        if (isReady()) { resolve(true); return; }
        const events = ['loadedmetadata', 'loadeddata', 'canplay', 'seeked'];
        const done = ok => {
          clearTimeout(timer);
          events.forEach(event => vid.removeEventListener(event, onReady));
          vid.removeEventListener('error', onError, true);
          signal.removeEventListener('abort', onAbort);
          resolve(ok);
        };
        const onReady = () => { if (isReady()) done(true); };
        const onAbort = () => done(false);
        const onError = event => {
          if (event.target === vid) done(false);
          else queueMicrotask(() => { if (vid.networkState === vid.NETWORK_NO_SOURCE) done(false); });
        };
        const timer = setTimeout(() => done(false), timeoutMs);
        events.forEach(event => vid.addEventListener(event, onReady));
        vid.addEventListener('error', onError, true);
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) done(false);
      });
    }

    function videoFrameError(vid, phase) {
      const src = vid.currentSrc || vid.src;
      const detail = vid.error ? (vid.error.message || `media error ${vid.error.code}`) : 'Media did not become ready for seeking';
      return new Error(`Cannot prepare embedded video "${src}" (${phase}, currentTime=${vid.currentTime.toFixed(3)}): ${detail}`);
    }

    function resolveLoadedVideoTime(vid, targetSec) {
      const duration = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : null;
      if (!duration) return targetSec;
      const target = vid._vclip.loop ? targetSec % duration : Math.min(targetSec, duration - 0.01);
      return Math.max(0, target);
    }

    function assertAssetRequestActive(signal) {
      if (signal.aborted) throw new DOMException('Frame superseded', 'AbortError');
    }

    async function seekVideoElementAsync(vid, targetSec, signal, startup = false) {
      const strict = RECORD || startup;
      const metadataReady = await waitVideoReady(vid, 1, strict ? 15000 : 2000, signal);
      assertAssetRequestActive(signal);
      if (!metadataReady) {
        if (strict) throw videoFrameError(vid, 'metadata');
        return;
      }
      // 元数据可能晚于场景更新到达，按真实片长重新计算末帧或循环位置。
      targetSec = resolveLoadedVideoTime(vid, targetSec);
      vid._vclip.targetTime = targetSec;
      if (Math.abs((vid.currentTime || 0) - targetSec) > 0.000001 || vid.seeking) {
        try { vid.currentTime = targetSec; } catch (err) {
          if (strict) throw err;
          return;
        }
      }
      const frameReady = await waitVideoReady(vid, 2, strict ? 15000 : 1500, signal);
      assertAssetRequestActive(signal);
      const atTarget = frameReady && Math.abs(vid.currentTime - targetSec) <= 0.000001;
      if (strict && !atTarget) throw videoFrameError(vid, `frame at ${targetSec.toFixed(3)}s`);
    }

    function unescapeCssImageUrl(value) {
      return value.replace(/\\([0-9a-f]{1,6}\s?|.)/gi, (_match, escaped) => {
        return /^[0-9a-f]/i.test(escaped) ? String.fromCodePoint(parseInt(escaped, 16) || 0xfffd) : escaped;
      });
    }

    function collectCssImageUrls(style, sources, startup) {
      const images = [style.backgroundImage, style.maskImage, style.borderImageSource, style.listStyleImage, style.content];
      for (const image of images) {
        if (!image || (startup && /image-set\(/i.test(image))) continue;
        for (const match of image.matchAll(/url\("((?:\\.|[^"\\])*)"\)/g)) {
          const src = unescapeCssImageUrl(match[1]);
          if (!startup || (src && !src.startsWith('#') && !src.startsWith(location.href.split('#')[0] + '#'))) sources.add(src);
        }
      }
    }

    function imageLoadError(src, cause) {
      return new Error(`Cannot decode startup image "${src}"`, { cause });
    }

    function decodeImageUrl(src, required) {
      if (!S.cssImageDecodes.has(src)) {
        const image = new Image();
        image.src = src;
        S.cssImageDecodes.set(src, image.decode().then(() => null, cause => imageLoadError(src, cause)));
      }
      const result = S.cssImageDecodes.get(src);
      return required ? result.then(error => { if (error) throw error; }) : result;
    }

    function cssMayUseImages(text) {
      const imageText = text.replace(/attr\(\s*[-\w]+\s*\)/gi, '');
      return /(?:url|image-set|attr)\s*\(/i.test(imageText) || text.includes('\\') || text.includes('/*');
    }

    function stylesheetMayUseImages(sheet) {
      try {
        return Array.from(sheet.cssRules).some(rule => rule.type !== 5 && cssMayUseImages(rule.cssText));
      } catch { return true; }
    }

    function stageMayUseCssImages() {
      const stage = S.stage;
      const roots = stage.shadowRoot ? [document, stage.shadowRoot] : [document];
      for (let el = stage; el; el = el.parentElement) {
        if (cssMayUseImages(el.style.cssText)) return true;
      }
      while (roots.length) {
        const root = roots.pop();
        const sheets = [...root.styleSheets, ...(root.adoptedStyleSheets || [])];
        if (sheets.some(stylesheetMayUseImages)) return true;
        const elements = root === document ? stage.querySelectorAll('*') : root.querySelectorAll('*');
        for (const el of elements) {
          if (cssMayUseImages(el.style.cssText)) return true;
          if (el.shadowRoot) roots.push(el.shadowRoot);
        }
      }
      return false;
    }

    function collectElementCssImages(el, style, sources, startup) {
      if (style.visibility === 'visible' && style.display !== 'contents') collectCssImageUrls(style, sources, startup);
      for (const pseudo of ['::before', '::after']) {
        const computed = getComputedStyle(el, pseudo);
        if (computed.content === 'none' || computed.content === 'normal' || computed.display === 'none' ||
            computed.visibility !== 'visible' || (startup && computed.opacity === '0')) continue;
        collectCssImageUrls(computed, sources, startup);
      }
    }

    function waitCssImages(startup = false) {
      // 没有 CSS 图片来源时，避免逐帧读取每个元素及其伪元素的计算样式。
      if (!stageMayUseCssImages()) return Promise.resolve();
      const sources = new Set();
      const pending = [S.stage];
      while (pending.length) {
        const el = pending.pop();
        const style = getComputedStyle(el);
        if (style.display === 'none' || (startup && skipStartupSubtree(el, style))) continue;
        pending.push(...el.children);
        if (el.shadowRoot) pending.push(...el.shadowRoot.children);
        collectElementCssImages(el, style, sources, startup);
      }
      return Promise.all(Array.from(sources, src => decodeImageUrl(src, startup)));
    }

    function collectImageDecodes(root, tasks) {
      for (const img of root.querySelectorAll('img, image')) {
        if (!(img._decoded && img.complete) && typeof img.decode === 'function') {
          tasks.push(img.decode().then(() => { img._decoded = true; }).catch(() => {}));
        }
      }
      if (root.shadowRoot) collectImageDecodes(root.shadowRoot, tasks);
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) collectImageDecodes(el.shadowRoot, tasks);
      }
    }

    function skipStartupSubtree(el, style) {
      return el.hasAttribute('data-video-optional') || style.opacity === '0' || style.contentVisibility === 'hidden';
    }

    function visibleStartupMedia(el) {
      if (getComputedStyle(el).visibility !== 'visible') return false;
      for (let node = el; node; node = node.parentElement || node.getRootNode().host) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || skipStartupSubtree(node, style)) return false;
        if (node === S.stage) return true;
      }
      return false;
    }

    function startupImage(img) {
      if (img.localName === 'image') {
        const src = img.href?.baseVal;
        if (src) return decodeImageUrl(new URL(src, img.baseURI).href, true);
        return;
      }
      if (!(img.currentSrc || img.getAttribute('src') || img.srcset || img.parentElement?.querySelector('source[srcset]'))) return;
      if (img.loading === 'lazy') img.loading = 'eager';
      return img.decode().catch(cause => { throw imageLoadError(img.currentSrc || img.src || img.srcset, cause); });
    }

    async function startupVideo(vid, signal) {
      if (!(vid.currentSrc || vid.getAttribute('src') || vid.srcObject || vid.querySelector('source[src]'))) {
        if (vid.poster) await decodeImageUrl(vid.poster, true);
        return;
      }
      vid.preload = 'auto';
      if (vid._vclip) return seekVideoElementAsync(vid, vid._vclip.targetTime, signal, true);
      const ready = await waitVideoReady(vid, 2, 30000, signal);
      assertAssetRequestActive(signal);
      if (!ready) throw videoFrameError(vid, 'startup frame');
    }

    function collectStartupMedia(root, tasks, signal) {
      for (const el of root.querySelectorAll('img, image, video')) {
        if (visibleStartupMedia(el)) tasks.push(el.localName === 'video' ? startupVideo(el, signal) : startupImage(el));
      }
      if (root.shadowRoot) collectStartupMedia(root.shadowRoot, tasks, signal);
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) collectStartupMedia(el.shadowRoot, tasks, signal);
      }
    }

    async function waitStageAssets(signal, startup) {
      if (!S.stage) return;
      const tasks = [waitCssImages(startup)];
      if (startup) {
        collectStartupMedia(S.stage, tasks, signal);
        return Promise.all([...tasks, document.fonts?.ready]);
      }
      collectImageDecodes(S.stage, tasks);
      for (const clip of rt.videoClips) {
        if (clip.isConnected && clip._vclip) tasks.push(seekVideoElementAsync(clip, clip._vclip.targetTime, signal));
      }
      if (tasks.length) await Promise.all(tasks);
    }

    async function waitFrameAssets(frame, startup = false) {
      const signal = rt.frameRuntime.signal(frame);
      const assets = new AbortController();
      let timer, cancel;
      const stopped = new Promise((_, reject) => {
        cancel = () => {
          reject(new DOMException('Frame superseded', 'AbortError'));
          assets.abort();
        };
        signal.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => {
          reject(new Error('Stage asset preparation timed out after 30000ms'));
          assets.abort();
        }, 30000);
        if (signal.aborted) cancel();
      });
      try { await Promise.race([waitStageAssets(assets.signal, startup), stopped]); }
      finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        assets.abort();
      }
    }

    return { waitFrameAssets };
  };
})(globalThis.V = globalThis.V || {});
