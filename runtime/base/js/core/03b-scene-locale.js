/* 场景原始输入及每次排布的语言覆盖，保留回调使用的场景对象。 */
(function (V) {
  function getSceneLocaleOverride(sc, si) {
    const lang = V.getActiveLang();
    const scenes = lang && V.locales[lang] && V.locales[lang].scenes;
    if (!scenes) return null;
    return (sc.id && scenes[sc.id]) || scenes[si] || null;
  }

  function mergeLocalizedLine(lineObj, scLoc, rawOv) {
    const patch = typeof rawOv === 'string' ? { text: rawOv } : (rawOv || {});
    const mergedAnchors = Object.assign({}, lineObj.anchors || {}, scLoc.anchors || {}, patch.anchors || {});
    const merged = Object.assign({}, lineObj, patch, { anchors: mergedAnchors });
    if (merged.text !== lineObj.text && !Object.hasOwn(patch, 'speechText')) delete merged.speechText;
    // 多语种各自配音时清理基线 spoken；共用单语配音（sharedVoice）时保留原配音文本。
    if (merged.text !== lineObj.text && !Object.hasOwn(patch, 'spoken') && !(V.isSharedVoice && V.isSharedVoice())) {
      delete merged.spoken;
    }
    return merged;
  }

  function applyLocaleLine(lineObj, scLoc, li) {
    if (!scLoc) return lineObj;
    const rawOv = Array.isArray(scLoc) ? scLoc[li] : (scLoc.lines && scLoc.lines[li]);
    if (!rawOv && !scLoc.anchors) return lineObj;
    return mergeLocalizedLine(lineObj, scLoc, rawOv);
  }

  const SPEAKER_INHERIT_KEYS = ['voice', 'speed', 'pitch', 'style', 'instructions', 'model', 'provider', 'volume', 'xmlLang'];

  function resolveSpeakerLabel(sp, key) {
    if (sp.label === false || sp.label === '') return null;
    return sp.label || sp.name || key;
  }

  function applySpeakerPreset(lineObj, speakers) {
    const key = lineObj.speakerId || lineObj.speaker;
    const raw = key && speakers ? speakers[key] : null;
    if (!raw) return lineObj;
    const sp = typeof raw === 'string' ? { voice: raw } : raw;
    const out = Object.assign({}, lineObj, { speakerId: key, speaker: resolveSpeakerLabel(sp, key) });
    for (const k of SPEAKER_INHERIT_KEYS) {
      if (out[k] === undefined && sp[k] !== undefined) out[k] = sp[k];
    }
    return out;
  }

  function buildLocalizedLines(sc, scLoc, speakers) {
    const locArr = Array.isArray(scLoc) ? scLoc : (scLoc && Array.isArray(scLoc.lines) ? scLoc.lines : null);
    const count = locArr ? locArr.length : sc._origLines.length;
    const out = [];
    for (let li = 0; li < count; li++) {
      const orig = sc._origLines[li];
      const baseObj = orig ? (typeof orig === 'string' ? { text: orig } : orig) : { text: '' };
      out.push(applySpeakerPreset(applyLocaleLine(baseObj, scLoc, li), speakers));
    }
    sc.lines = out;
  }

  function syncSceneLocaleMeta(sc, si, speakers) {
    // 首次排布同时记录缺省值，不能把上次计算出的时长或译文认作作者输入。
    if (!Object.hasOwn(sc, '_origLines')) {
      sc._origLines = (sc.lines || []).slice();
      sc._origTitle = sc.title;
      if (sc._explicitDuration === undefined) sc._explicitDuration = typeof sc.duration === 'number' ? sc.duration : null;
    }
    const scLoc = getSceneLocaleOverride(sc, si);
    sc.title = (scLoc && scLoc.title) || sc._origTitle;
    sc._resolvedCheckpoints = null;
    sc._resolvedSfx = null;
    buildLocalizedLines(sc, scLoc, speakers);
  }

  V._rt.getSceneLocaleOverride = getSceneLocaleOverride;
  V._rt.syncSceneLocaleMeta = syncSceneLocaleMeta;
})(globalThis.V);
