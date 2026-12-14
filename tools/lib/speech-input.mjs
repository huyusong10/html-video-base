import { createHash } from 'node:crypto';

export function spokenInputDigest(V) {
  const input = V.scenes.map(scene => scene.cues.map(cue => cue.spoken));
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export function spokenInputStatus(V, voice) {
  if (!voice?.spokenDigest) return 'unrecorded';
  return voice.spokenDigest === spokenInputDigest(V) ? 'current' : 'changed';
}

export function voiceLocaleIssue(V, voice) {
  // 旧版母语文件可能没有语种标记。明确标记了语种时，按播放器同一规则识别共用配音。
  for (const data of [voice, voice?.bakedLayout]) {
    if (data?.lang && !V.isVoiceLocaleMatch(data)) {
      return 'Voice locale mismatch: ' + data.lang + ' / ' + (V.getActiveLang() || V.getBaseLang() || 'base');
    }
  }
  return '';
}
