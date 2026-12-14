export function appendSceneSubtitleCues(scene, sceneIndex, out) {
  // 与 10-subtitles.js 保持单一真相源：存在精细断句 subCues 时优先导出，否则回退到整句 cues。
  const list = Array.isArray(scene.subCues) && scene.subCues.length ? scene.subCues : (scene.cues || []);
  const baseStart = Number(scene.start) || 0;
  for (let i = 0; i < list.length; i++) {
    const cue = list[i];
    if (!cue || !cue.text) continue;
    out.push({
      sceneIndex,
      cueIndex: i,
      start: baseStart + (Number(cue.start) || 0),
      end: baseStart + (Number(cue.end) || 0),
      text: String(cue.text),
      speaker: cue.speaker || null,
    });
  }
}

export function readSubtitleCues(scenes) {
  const out = [];
  for (let i = 0; i < scenes.length; i++) {
    appendSceneSubtitleCues(scenes[i], i, out);
  }
  return out;
}
