export function installFrameReuseProbe() {
  const shadowHosts = new WeakSet();
  const modalSelector = CSS.supports('selector(:modal)') ? ':modal' : 'dialog[open]';
  const popoverSelector = CSS.supports('selector(:popover-open)') ? ':popover-open' : '[popover]';
  const nativeNodeIds = new WeakMap();
  let nextNativeNodeId = 0;
  const nativeNodeId = node => {
    if (!node) return 0;
    if (!nativeNodeIds.has(node)) nativeNodeIds.set(node, ++nextNativeNodeId);
    return nativeNodeIds.get(node);
  };
  const attachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (options) {
    const root = attachShadow.call(this, options);
    shadowHosts.add(this);
    return root;
  };
  let styleState = '';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const SVG_ANIM_TAGS = new Set(['animate', 'animateTransform', 'animateMotion', 'set']);
  const usesAnimationClock = rule => {
    if (rule.style) {
      const delay = rule.style.getPropertyValue('animation-delay');
      const priority = rule.style.getPropertyPriority('animation-delay');
      // 含 var() 的简写属性可能无法拆成长属性，保留其完整声明检查。
      const text = rule.style.cssText.replace(`animation-delay: ${delay}${priority ? ' !' + priority : ''};`, '');
      if (text.includes('--anim-t')) return true;
    }
    if (rule.cssRules) return Array.from(rule.cssRules).some(usesAnimationClock);
    return !rule.style && rule.cssText.includes('--anim-t');
  };
  const collectStyleState = (sheet, seen, parts) => {
    if (seen.has(sheet)) return true;
    seen.add(sheet);
    try {
      parts.push(sheet.href || '', sheet.disabled ? '1' : '0', sheet.media.mediaText || '');
      for (const rule of sheet.cssRules) {
        const text = rule.cssText;
        // 活动动画不会复用；单独的 animation-delay 不影响静态画面。
        if (text.includes('--tg') || (text.includes('--anim-t') && usesAnimationClock(rule))) return false;
        parts.push(text);
        if (rule.styleSheet && !collectStyleState(rule.styleSheet, seen, parts)) return false;
      }
    } catch { return false; }
    return true;
  };
  // 业务或测试可能直接通过 CSSOM 修改 rule.style 或 sheet.disabled（不触发 DOM MutationObserver），因此每帧读取实时样式表状态。
  const readStyleState = () => {
    const parts = [], seen = new Set();
    const sheets = [...document.styleSheets, ...(document.adoptedStyleSheets || [])];
    for (const sheet of sheets) {
      if (!collectStyleState(sheet, seen, parts)) return false;
    }
    styleState = parts.join('\0');
    return true;
  };
  const usesInlineClock = el => /\bvar\([^)]*--(?:tg|anim-t)(?![\w-])|\\/i.test(el.style?.cssText || '');
  const hasUntrackedElementState = el => shadowHosts.has(el) || el.shadowRoot || el.localName.includes('-') || usesInlineClock(el);
  const hasExternalUseTarget = (el, stage) => {
    try {
      const ref = new URL(el.href?.baseVal || '', document.baseURI);
      if (ref.href.split('#')[0] !== location.href.split('#')[0]) return true;
      return !stage.contains(document.getElementById(decodeURIComponent(ref.hash.slice(1))));
    } catch { return true; }
  };
  const isDisqualifiedNode = (el, stage) => {
    // 自定义元素还可能持有声明式封闭影子根，其内部状态无法通过 innerHTML 检查。
    if (hasUntrackedElementState(el)) return true;
    const tag = el.localName;
    // Canvas 像素和 SVG 原生动画的当前状态不会反映在 HTML 中。
    if (tag === 'iframe' || (tag === 'canvas' && el.id !== 'gl')) return true;
    if (SVG_ANIM_TAGS.has(tag) && (el.namespaceURI === SVG_NS || el.closest('svg'))) return true;
    // use 可绘制舞台外的 SVG 定义，这些内容不在舞台签名中。
    return tag === 'use' && hasExternalUseTarget(el, stage);
  };
  const isFormControl = tag => tag === 'input' || tag === 'textarea' || tag === 'select';
  const snapshotFormControl = el => [
    el.value, el.checked, el.indeterminate, el.validity.valid,
    el.selectionStart, el.selectionEnd, el.selectionDirection,
    el.options ? Array.from(el.options, opt => opt.selected) : null,
  ];
  const scanStageNodes = stage => {
    if (hasUntrackedElementState(document.documentElement) || hasUntrackedElementState(document.body)) return null;
    const forms = [], scrolls = [];
    const visit = (el, index) => {
      if (isDisqualifiedNode(el, stage)) return false;
      if (index > 0 && isFormControl(el.localName)) forms.push(snapshotFormControl(el));
      if (el.scrollTop || el.scrollLeft) scrolls.push([index, el.scrollTop, el.scrollLeft]);
      return true;
    };
    if (!visit(stage, 0)) return null;
    const all = stage.getElementsByTagName('*');
    for (let i = 0; i < all.length; i++) {
      if (!visit(all[i], i + 1)) return null;
    }
    return { forms, scrolls };
  };
  const isRuntimeDedupeBlocked = stage => {
    // 原生顶层元素的层叠顺序无法从舞台 HTML 读取，打开期间完整截帧。
    if (document.querySelector(`${modalSelector},${popoverSelector}`)) return true;
    const V = window.V;
    const glEl = document.getElementById('gl');
    if (V.gl && V.gl.ready && glEl && !glEl.classList.contains('is-off')) return true;
    if (V._videoClips && V._videoClips.size > 0) return true;
    if (V._frameRuntime && V._frameRuntime.hasActive()) return true;
    return Boolean(stage.getAnimations && stage.getAnimations({ subtree: true }).length > 0);
  };
  const canDedupeStage = stage => {
    if (!stage || isRuntimeDedupeBlocked(stage)) return null;
    const scanned = scanStageNodes(stage);
    if (!scanned) return null;
    return readStyleState() ? scanned : null;
  };
  const stageExtraState = (stage, scanned) => {
    const scope = [document.documentElement, document.body, stage].map(el => {
      const shell = el.cloneNode(false);
      if (el === stage) {
        // 使用内置时钟的 CSS 动效已由 canDedupeStage 排除。
        shell.style.removeProperty('--tg');
        shell.style.removeProperty('--anim-t');
      }
      return shell.outerHTML;
    });
    // 原生焦点和选区不会反映在 HTML 中，单独记录节点身份与范围。
    const selection = window.getSelection();
    const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, index) => {
      const range = selection.getRangeAt(index);
      return [nativeNodeId(range.startContainer), range.startOffset, nativeNodeId(range.endContainer), range.endOffset];
    }) : [];
    const nativeState = [
      nativeNodeId(document.activeElement),
      selection ? [nativeNodeId(selection.anchorNode), selection.anchorOffset, nativeNodeId(selection.focusNode), selection.focusOffset] : null,
      ranges,
    ];
    return JSON.stringify([styleState, scope, scanned.forms, scanned.scrolls, nativeState]);
  };
  const readStageHtml = stage => {
    const hud = document.getElementById('hud');
    const bar = hud && getComputedStyle(hud).display === 'none' ? hud.querySelector('.hud-bar') : null;
    if (!bar) return stage.innerHTML;
    const prev = bar.style.width;
    bar.style.width = '';
    const html = stage.innerHTML;
    bar.style.width = prev;
    return html;
  };
  window.__seekAndDedupe = async sec => {
    await window.V.seekToAsync(sec);
    const stage = document.getElementById('stage');
    const scanned = canDedupeStage(stage);
    if (!scanned) { window.__prevStageSig = null; return false; }
    const sig = `${stageExtraState(stage, scanned)}|${readStageHtml(stage)}`;
    if (sig === window.__prevStageSig) return true;
    window.__prevStageSig = sig;
    return false;
  };
}
