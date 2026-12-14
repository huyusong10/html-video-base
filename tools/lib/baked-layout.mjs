// 沿用音画同步校验的 10ms 容差。固化时各端点分别取整，交付检查和 verify 共用这套规则。
const drifted = (saved, current) => !Number.isFinite(saved) || !Number.isFinite(current) || Math.abs(saved - current) > 0.01;
const round3 = n => Math.round(n * 1000) / 1000;

export function bakeLayout(V, lang) {
  return {
    ...(lang ? { lang } : {}),
    duration: round3(V.duration),
    scenes: V.scenes.map(sc => ({
      start: round3(sc.start),
      duration: round3(sc.duration),
      cues: sc.cues.map(c => [round3(c.start), round3(c.end)]),
    })),
  };
}

function compareCues(si, cues, saved, issues) {
  if (!Array.isArray(saved) || saved.length !== cues.length) {
    issues.push(`Scene ${si} cue count differs from bakedLayout`);
    return;
  }
  for (const [li, cue] of cues.entries()) {
    const old = saved[li];
    if (drifted(old?.[0], cue.start) || drifted(old?.[1], cue.end)) {
      issues.push(`S${si}L${li} cue drifted from bakedLayout`);
    }
  }
}

export function bakedLayoutIssues(V, saved) {
  const issues = [];
  if (drifted(saved.duration, V.duration)) {
    issues.push(`bakedLayout.duration (${saved.duration}s) != dynamic V.duration (${V.duration.toFixed(3)}s). Re-build audio!`);
  }
  if (!Array.isArray(saved.scenes) || saved.scenes.length !== V.scenes.length) {
    return [...issues, 'bakedLayout.scenes length mismatch'];
  }
  for (const [si, sc] of V.scenes.entries()) {
    const prev = saved.scenes[si];
    if (drifted(prev?.start, sc.start) || drifted(prev?.duration, sc.duration)) {
      issues.push(`Scene ${si} drifted from bakedLayout`);
    }
    compareCues(si, sc.cues, prev?.cues, issues);
  }
  return issues;
}
