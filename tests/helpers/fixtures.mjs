// 轻量级测试课程夹具与 CLI 执行辅助
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT } from '../../tools/lib/paths.mjs';
import { createSampleMp4 } from './temp-dir.mjs';

export const CLI_BIN = path.join(PKG_ROOT, 'bin/html-video.mjs');

export function runCliCmd(args, projectRoot, extraEnv = {}) {
  const r = spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: Object.assign({}, process.env, { VIDEO_PROJECT_ROOT: projectRoot, PYTHONIOENCODING: 'utf-8' }, extraEnv),
  });
  if (r.status !== 0) {
    throw new Error(`CLI failed: html-video ${args.join(' ')}\nSTDOUT:\n${r.stdout}\nSTDERR:\n${r.stderr}`);
  }
  return r.stdout + r.stderr;
}

export function writeMinimalVideo(root, id = 'demo', opts = {}) {
  const {
    config = 'V.config={width:320,height:180,fps:4,audioSrc:false,bgm:false,ui:{persist:false},sceneScripts:["js/scenes.js"]};',
    scenes = 'V.scene({id:"s1",title:"Scene 1",duration:2,lines:[],build(r){r.textContent="hello";},update(){}});',
    headExtra = '',
    bodyPre = '',
    style = '',
    extraScripts = [],
  } = opts;
  const videoDir = path.join(root, 'videos', id);
  fs.mkdirSync(path.join(videoDir, 'js'), { recursive: true });
  const scriptTags = extraScripts.map(s => `<script src="${s}"></script>`).join('');
  fs.writeFileSync(path.join(videoDir, 'index.html'), [
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">',
    '<link rel="stylesheet" href="../base/css/base.css">',
    style ? '<link rel="stylesheet" href="style.css">' : '',
    headExtra,
    '</head><body>',
    bodyPre,
    '<script src="../base/js/engine.js"></script>',
    '<script src="video.config.js"></script>',
    scriptTags,
    '<script src="js/scenes.js"></script>',
    '<script>V.boot()</script>',
    '</body></html>',
  ].filter(Boolean).join('\n'), 'utf8');
  fs.writeFileSync(path.join(videoDir, 'video.config.js'), config, 'utf8');
  fs.writeFileSync(path.join(videoDir, 'js/scenes.js'), scenes, 'utf8');
  if (style) fs.writeFileSync(path.join(videoDir, 'style.css'), style, 'utf8');
  return videoDir;
}

export function setupBuiltDemoProject(root) {
  runCliCmd(['init', 'demo', '--title', '微内核自检演示'], root);
  const videoDir = path.join(root, 'videos/demo');
  createSampleMp4(path.join(videoDir, 'assets/clip.mp4'));
  fs.writeFileSync(path.join(videoDir, 'mock_tts.py'), [
    'import numpy as np, soundfile as sf',
    'async def synthesize(text: str, out_path: str, cfg: dict):',
    '    sr = 24000',
    '    dur = max(1.1, min(2.2, 0.12 * len(text)))',
    '    t = np.linspace(0, dur, int(sr * dur), endpoint=False)',
    '    env = 0.55 + 0.45 * np.sin(2 * np.pi * 6.0 * t)',
    '    wav = (0.35 * env * np.sin(2 * np.pi * 220.0 * t)).astype(np.float32)',
    '    sf.write(out_path, wav, sr)',
    '    return []', '',
  ].join('\n'), 'utf8');
  fs.mkdirSync(path.join(videoDir, 'locales'), { recursive: true });
  fs.writeFileSync(path.join(videoDir, 'locales/en.js'), [
    'V.locale("en", {',
    '  title: "Microkernel Demo EN",',
    '  texts: { "继续演示？": "Continue demo?", "继续": "Continue" },',
    '  scenes: {',
    '    s01: { title: "Architecture", texts: { "OPEN-KERNEL": "OPEN-KERNEL-EN" }, lines: ["Welcome to the critical microkernel timeline."], anchors: { "关键": "critical" } },',
    '    s02: { title: "Verification", texts: { "PURE F(T)": "PURE F(T) EN" }, lines: [{ text: "Every pure function stays deterministic.", speechText: "Every pure function stays deterministic." }] },',
    '  },',
    '});', '',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(videoDir, 'locales/zh-TW.js'), [
    'V.locale("zh-TW", {',
    '  title: "微內核自檢演示",',
    '  scenes: {',
    '    s01: { title: "微內核架構", lines: ["歡迎體驗關鍵微內核時間軸引擎。"], anchors: { "关键": "關鍵" } },',
    '    s02: ["第一句繁體檢驗。", "第二句陣列簡寫擴行。"],',
    '  },',
    '});', '',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(videoDir, 'video.config.js'), [
    'window.__pluginInstalled = false; window.__maxLayerEnergy = 0;',
    'V.use({ name: "test-plugin", install(v) { window.__pluginInstalled = Boolean(v); } });',
    'V.transition("zoomFade", (dom, near, dur, curSc) => { const k = Math.abs(near) < dur ? 1 - Math.abs(near) / dur : 0; if (curSc && curSc.root) curSc.root.style.opacity = (1 - k * 0.4).toFixed(3); });',
    'V.icons({ pin: ["M8 2.5v7", "M5 6.5h6", "M8 10v3.5"] });',
    'V.control({ id: "test-btn", icon: "pin", title: "Custom Control", onClick() { window.__ctrlClicked = true; } });',
    'V.subtitle({ modes: { mascotLeft: { pos: "left", left: "180px", maxWidth: "420px" } }, lead: (h) => h("span", { id: "test-sub-mascot" }, "MASCOT"), onUpdate(_c, info) { if (info.energy > 0) window.__subHookCalled = true; } });',
    'V.preset("badge", (label) => V.u.h("div", { class: "test-preset-badge" }, label));',
    'V.layer({ id: "host", prop: "host", zIndex: 25, defaultState: { x: 100, y: 100, scale: 1 }, create() { return V.u.h("div", { id: "test-host-layer" }, "HOST"); }, update(st, info) { if (info.energy > window.__maxLayerEnergy) window.__maxLayerEnergy = info.energy; } });',
    'V.config = { title: "微内核自检演示", ppt: true, homeUrl: "../index.html", lang: "zh-CN", locales: ["zh-CN", "en", "zh-TW"], width: 640, height: 360, fps: 10, ui: { resumeMinSec: 0.5, idleHideDelay: 420, leaveHideDelay: 120 }, tts: { provider: "custom", script: "./mock_tts.py" }, sceneScripts: ["js/s01.js", "js/s02.js"] };', '',
  ].join('\n'), 'utf8');
  fs.mkdirSync(path.join(videoDir, 'js'), { recursive: true });
  fs.rmSync(path.join(videoDir, 'js/scenes.js'), { force: true });
  const idxHtml = path.join(videoDir, 'index.html');
  fs.writeFileSync(idxHtml, fs.readFileSync(idxHtml, 'utf8').replace('<script src="js/scenes.js"></script>', ''), 'utf8');
  fs.writeFileSync(path.join(videoDir, 'js/s01.js'), [
    'V.scene({ id: "s01", title: "微内核架构", subLayout: "mascotLeft", lines: [{ text: "欢迎体验关键微内核时间轴引擎。", enSlowdown: 0.9, align: "acoustic", volume: 0.85, whisperModel: "tiny", xmlLang: "zh-CN" }], checkpoints: x => [{ at: 0.45, id: "cp-1", defaultValue: "auto-ok", prompt: "继续演示？", actions: [{ label: "继续", resume: true }] }],',
    '  build(root, x) { const badge = V.c.badge("OPEN-KERNEL"); const clip = V.u.videoClip("assets/clip.mp4", { start: 0.05, volume: 0.25, style: { width: "160px", height: "90px" } }); root.append(badge, clip); this._badge = badge; this._clip = clip; this._tKey = x.at(0, "关键"); },',
    '  update(t) { V.u.set(this._badge, { opacity: t >= this._tKey ? 1 : 0.6 }); V.u.syncVideoClip(this._clip, t); } });', '',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(videoDir, 'js/s02.js'), [
    'V.scene({ id: "s02", title: "纯函数校验", live: true, transition: "zoomFade", transitionDur: 0.35, lines: ["所有画面仅由时间纯函数唯一决定。"],',
    '  build(root) { root.append(V.u.h("div", { class: "s2-box", "data-ref": "../assets/shared.svg" }, "PURE F(T)")); },',
    '  update(t) { window.__s2LiveT = t; window.__s2SeenCp = V.checkpointState["cp-1"]; } });', '',
  ].join('\n'), 'utf8');
  runCliCmd(['build', 'demo', '--bitrate', '96k'], root);
  return videoDir;
}
