// 语音输入、停顿报告、timings/字幕原子写入保护、多语种分词、TTS 缓存键与 sharedVoice 校验测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { PKG_ROOT, loadVideoSandbox, probeSceneAnchors, resolveFfmpeg, resolvePython } from '../../tools/lib/paths.mjs';
import { spokenInputDigest } from '../../tools/lib/speech-input.mjs';
import { withTempDir } from '../helpers/temp-dir.mjs';
import { CLI_BIN } from '../helpers/fixtures.mjs';

test('speechText, subtitles, pauseReport, stale audio detection and Unicode Python build', async () => {
  await withTempDir('speech-flow-', async root => {
    const video = path.join(root, 'videos/demo');
    const timing = path.join(video, 'assets/voice/timings.js');
    const report = path.join(root, '.runtime/reports/demo/pauses.md');
    const linesFile = path.join(root, 'lines.json');
    const cuesFile = path.join(root, 'cues.json');
    const text = '发现异常后执行命令。';
    fs.mkdirSync(path.dirname(timing), { recursive: true });
    fs.writeFileSync(path.join(video, 'index.html'), '<script src="../base/js/engine.js"></script><script src="video.config.js"></script>');

    const config = pauseReport => {
      fs.writeFileSync(
        path.join(video, 'video.config.js'),
        `V.themeDefaults={pauseReport:true};V.config=${JSON.stringify({
          lang: 'zh-CN', locales: ['en'], audioSrc: false, bgm: false, gap: 0.30, pauseReport, sceneScripts: ['scene.js'],
        })};`
      );
    };
    const writeScene = (speechText, source = text) => {
      const lines = [{ text: source, speechText, pause: 0.18 }, { text: '继续观察。' }];
      fs.writeFileSync(path.join(video, 'scene.js'), `V.scene({id:'demo',title:'检查流程',lines:${JSON.stringify(lines)}});`);
    };
    const run = (tool, args, status = 0) => {
      const result = spawnSync(process.execPath, [path.join(PKG_ROOT, 'tools', tool), ...args], {
        cwd: root, encoding: 'utf8', env: { ...process.env, VIDEO_PROJECT_ROOT: root }, timeout: 15000,
      });
      assert.equal(result.status, status, result.stdout + '\n' + result.stderr);
      return result.stdout + result.stderr;
    };

    config(true);
    writeScene('发现异常后，执行命令。');
    fs.mkdirSync(path.join(video, 'locales'));
    fs.writeFileSync(path.join(video, 'locales/en.js'), `V.locale('en',{scenes:{demo:{lines:['Run the command if needed.','Keep watching.']}}});`);
    const localized = loadVideoSandbox(root, 'demo', { lang: 'en' }).sandbox.V.scenes[0].cues[0];
    assert.equal(localized.spoken, 'Run the command if needed.');

    run('export.mjs', ['demo', linesFile, cuesFile]);
    const exported = JSON.parse(fs.readFileSync(linesFile, 'utf8'));
    assert.deepEqual(exported.scenes[0][0], { text, spoken: '发现异常后，直形命令。' });
    const subtitle = fs.readFileSync(path.join(video, 'assets/subtitles.vtt'), 'utf8');
    assert.match(subtitle, /发现异常后执行命令/);
    assert.doesNotMatch(subtitle, /直形|异常后，/);

    assert.match(run('verify-sync.mjs', ['demo'], 1), /Missing timings/);
    const draft = fs.readFileSync(report, 'utf8');
    assert.match(draft, /当前估算时间轴/);
    assert.match(draft, /未测/);

    const envelope = [...Array(9).fill(50), ...Array(9).fill(0), ...Array(12).fill(50)];
    const voice = {
      src: false,
      spokenDigest: exported.spokenDigest,
      durations: [[1, 1]],
      envelopes: [[envelope, Array(30).fill(45)]],
      words: [[[[0.05, '发现'], [0.26, '异常后'], [0.65, '直形'], [0.8, '命令']], [[0.12, '继续观察']]]],
    };
    fs.writeFileSync(timing, `V.voice=${JSON.stringify(voice)};`);
    run('verify-sync.mjs', ['demo', '--stamp-baked']);
    const measured = fs.readFileSync(report, 'utf8');
    assert.match(measured, /已固化时间轴/);
    assert.match(measured, /朗读文本与配音时记录的输入一致/);
    assert.match(measured, /0\.48s（当前配置：gap 0\.30s \+ pause 0\.18s）/);
    assert.match(measured, /00:00\.650–00:00\.950（0\.30s，附近词：异常后 \/ 直形）/);
    assert.match(measured, /继续观察。.*未发现明显低声段/);

    writeScene('发现异常后；执行命令。');
    assert.match(run('verify-sync.mjs', ['demo'], 1), /Spoken input differs/);
    assert.match(fs.readFileSync(report, 'utf8'), /句内估算来自旧配音/);

    fs.rmSync(report);
    config(undefined);
    writeScene('发现异常后，执行命令。');
    run('verify-sync.mjs', ['demo']);
    assert.ok(!fs.existsSync(report));

    writeScene('P，UE 为 1.25。', 'PUE 为 1.25。');
    assert.throws(() => loadVideoSandbox(root, 'demo'), /S0L0: speechText may only change/);
    writeScene('发现异常后执行新命令。');
    assert.throws(() => loadVideoSandbox(root, 'demo'), /speechText may only change/);
    writeScene('发现异常后执，行命令。');
    assert.throws(() => loadVideoSandbox(root, 'demo'), /speechText must not break a configured pronunciation term/);
  });

  await withTempDir('unicode-py-', async root => {
    const id = '视频😀';
    const videoDir = path.join(root, 'videos', id);
    const audioRel = 'assets/旁白😀.m4a';
    fs.mkdirSync(videoDir, { recursive: true });
    fs.writeFileSync(path.join(videoDir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="../base/css/base.css"></head><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script><script>V.boot()</script></body></html>');
    fs.writeFileSync(path.join(videoDir, 'video.config.js'), `V.config={width:320,height:180,fps:2,audioSrc:${JSON.stringify(audioRel)},bgm:false,sfx:false,tts:false,sceneScripts:["scenes.js"]};`);
    fs.writeFileSync(path.join(videoDir, 'scenes.js'), 'V.scene({duration:1,lines:[],build(){},update(){}});');
    const built = spawnSync(process.execPath, [CLI_BIN, 'build', id], {
      cwd: root, encoding: 'utf8', timeout: 90000,
      env: { ...process.env, VIDEO_PROJECT_ROOT: root, PYTHONUTF8: '0', PYTHONIOENCODING: 'ascii' },
    });
    assert.equal(built.status, 0, `${built.stdout}\n${built.stderr}`);
    assert.ok(built.stdout.includes('旁白😀.m4a'));
    assert.ok(built.stdout.includes('Audio verified:'));
    const decoded = spawnSync(resolveFfmpeg(PKG_ROOT), ['-loglevel', 'error', '-i', path.join(videoDir, audioRel), '-f', 's16le', '-ac', '2', '-ar', '48000', '-'], { timeout: 15000 });
    assert.equal(decoded.status, 0);
    assert.ok(Math.abs(decoded.stdout.length / (48000 * 2 * 2) - 1) < 0.03);
  });
});

test('timings.js and subtitle files atomic write protection and locale clearing', async () => {
  await withTempDir('timing-output-', async root => {
    const prevRoot = process.env.VIDEO_PROJECT_ROOT;
    process.env.VIDEO_PROJECT_ROOT = root;
    try {
      const videoDir = path.join(root, 'videos/demo');
      const voiceDir = path.join(videoDir, 'assets/voice');
      fs.mkdirSync(voiceDir, { recursive: true });
      fs.writeFileSync(path.join(videoDir, 'index.html'), '<!doctype html><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="scenes.js"></script>');
      fs.writeFileSync(path.join(videoDir, 'video.config.js'), 'V.config={audioSrc:false,bgm:false,sceneScripts:["scenes.js"]};');
      const scenePath = path.join(videoDir, 'scenes.js');
      fs.writeFileSync(scenePath, 'V.scene({duration:1,lines:[],build(){},update(){}});');
      const timings = path.join(voiceDir, 'timings.js');
      fs.writeFileSync(timings, 'window.V=window.V||{};V.voice={voice:"previous",src:false,durations:[[]],words:[[]],envelopes:[[]]};');
      const { stampBakedLayout } = await import('../../tools/verify-sync.mjs');
      const { writeSubtitleFiles } = await import('../../tools/lib/subtitles.mjs');

      const loadVoice = () => {
        const V = {};
        vm.runInNewContext(fs.readFileSync(timings, 'utf8'), { V, window: { V } });
        return V.voice;
      };
      const snapshot = files => {
        const folder = path.dirname(files[0]);
        return { folder, names: fs.readdirSync(folder).sort(), files: files.map(file => [file, fs.readFileSync(file)]) };
      };
      const assertPreserved = before => {
        for (const [file, bytes] of before.files) assert.ok(bytes.equals(fs.readFileSync(file)));
        assert.deepEqual(fs.readdirSync(before.folder).sort(), before.names);
      };
      const failWrite = (folder, failAt, action) => {
        const original = fs.writeFileSync;
        let writes = 0, injected = false;
        try {
          fs.writeFileSync = function (file, data, options) {
            if (path.dirname(path.resolve(file)) === folder && ++writes === failAt) {
              original(file, Buffer.from(data).subarray(0, 8), options);
              injected = true;
              throw new Error('Intentional text write failure after opening output');
            }
            return original(file, data, options);
          };
          assert.throws(action, /Intentional text write failure/);
          assert.ok(injected);
        } finally { fs.writeFileSync = original; }
      };
      const failRename = (target, action) => {
        const original = fs.renameSync;
        let injected = false;
        try {
          fs.renameSync = function (source, destination) {
            if (path.resolve(destination) === target) {
              injected = true;
              throw new Error('Intentional text publication failure');
            }
            return original(source, destination);
          };
          assert.throws(action, /Intentional text publication failure/);
          assert.ok(injected);
        } finally { fs.renameSync = original; }
      };

      stampBakedLayout('demo', '', root);
      const previousTiming = snapshot([timings]);
      assert.equal(loadVoice().bakedLayout.duration, 1);
      failWrite(voiceDir, 1, () => stampBakedLayout('demo', '', root));
      assertPreserved(previousTiming);
      failRename(timings, () => stampBakedLayout('demo', '', root));
      assertPreserved(previousTiming);
      fs.writeFileSync(scenePath, 'V.scene({duration:2,lines:[],build(){},update(){}});');
      stampBakedLayout('demo', '', root);
      assert.equal(loadVoice().bakedLayout.duration, 2);

      const cues = { scenes: [{ start: 0, subCues: [{ start: 0, end: 1, text: '原有字幕' }] }] };
      const { vttPath, srtPath } = writeSubtitleFiles(videoDir, cues);
      const previousCaptions = snapshot([vttPath, srtPath]);
      for (const failAt of [1, 2]) { failWrite(path.dirname(vttPath), failAt, () => writeSubtitleFiles(videoDir, cues)); assertPreserved(previousCaptions); }
      for (const target of [vttPath, srtPath]) { failRename(target, () => writeSubtitleFiles(videoDir, cues)); assertPreserved(previousCaptions); }
      cues.scenes[0].subCues[0] = { start: 0, end: 2, text: '更新后的字幕' };
      writeSubtitleFiles(videoDir, cues);
      assert.ok(fs.readFileSync(vttPath, 'utf8').includes('更新后的字幕'));
      assert.ok(fs.readFileSync(srtPath, 'utf8').includes('00:00:02,000'));

      const englishCues = { scenes: [{ start: 0, subCues: [{ start: 0, end: 1, text: 'English caption' }] }] };
      const english = writeSubtitleFiles(videoDir, englishCues, 'en');
      const empty = { scenes: [] };
      assert.equal(writeSubtitleFiles(videoDir, empty), null);
      assert.equal(fs.existsSync(vttPath), false);
      assert.equal(fs.existsSync(english.vttPath), true);
      writeSubtitleFiles(videoDir, cues);
      assert.equal(writeSubtitleFiles(videoDir, empty, 'en'), null);
      assert.equal(fs.existsSync(english.vttPath), false);
      assert.equal(fs.existsSync(vttPath), true);
      for (const invalidLang of ['../en', 'en\\sub', 'en\u0000']) {
        assert.throws(() => writeSubtitleFiles(videoDir, empty, invalidLang), /Invalid language code/);
      }
    } finally {
      if (prevRoot === undefined) delete process.env.VIDEO_PROJECT_ROOT;
      else process.env.VIDEO_PROJECT_ROOT = prevRoot;
    }
  });
});

test('sharedVoice cross-locale spoken timings, chapters, Python TTS keys and scene BGM gain', async () => {
  await withTempDir('shared-voice-py-', async root => {
    const prevRoot = process.env.VIDEO_PROJECT_ROOT;
    process.env.VIDEO_PROJECT_ROOT = root;
    try {
      const { stampBakedLayout, verifyVideo } = await import('../../tools/verify-sync.mjs');
      const videoDir = path.join(root, 'videos/demo');
      fs.mkdirSync(path.join(videoDir, 'locales'), { recursive: true });
      fs.mkdirSync(path.join(videoDir, 'assets/voice'), { recursive: true });
      fs.writeFileSync(path.join(videoDir, 'index.html'), '<!doctype html><html lang="zh-CN"><body><script src="../base/js/engine.js"></script><script src="video.config.js"></script><script src="locales/en.js"></script><script src="assets/voice/timings.js"></script><script src="scenes.js"></script></html>');
      fs.writeFileSync(path.join(videoDir, 'video.config.js'), `V.config = ${JSON.stringify({
        id: 'demo', title: '单语配音测试', width: 640, height: 360, fps: 10,
        lang: 'zh-CN', voiceLang: 'en', sharedVoice: true, ppt: true, audioSrc: false, bgm: false,
        locales: [{ code: 'zh-CN', label: '简体中文' }, { code: 'en', label: 'English' }], sceneScripts: ['scenes.js'],
      })};`);
      fs.writeFileSync(path.join(videoDir, 'locales/en.js'), `V.locale('en', { title: 'Shared Voice Test', scenes: { main: { title: 'One Take', chapters: { c1: 'Opening', c2: 'Deep Dive' }, lines: ['First English spoken sentence.', 'Second English spoken sentence.'] } } });`);
      fs.writeFileSync(path.join(videoDir, 'scenes.js'), `V.scene({ id: 'main', title: '一镜到底', lines: [{ text: '第一句中文字幕。', spoken: 'First English spoken sentence.' }, { text: '第二句中文字幕。', spoken: 'Second English spoken sentence.' }], chapters: x => [{ id: 'c1', title: '开场阶段', at: 0 }, { id: 'c2', title: '深入阶段', at: x.cue(1) }], build(){}, update(){} });`);

      const zhDyn = loadVideoSandbox(root, 'demo', { ignoreBaked: true });
      assert.deepEqual(probeSceneAnchors(zhDyn.sandbox), []);
      assert.equal(zhDyn.sandbox.V.scenes[0].cues[0].spoken, 'First English spoken sentence.');
      assert.equal(zhDyn.sandbox.V.getChapters().length, 2);

      const enDyn = loadVideoSandbox(root, 'demo', { ignoreBaked: true, lang: 'en' });
      assert.equal(enDyn.sandbox.V.scenes[0].cues[0].spoken, 'First English spoken sentence.');
      assert.deepEqual(Array.from(enDyn.sandbox.V.getChapters(), c => c.title), ['Opening', 'Deep Dive']);

      const voice = {
        src: false,
        spokenDigest: spokenInputDigest(zhDyn.sandbox.V),
        durations: [[1.6, 1.8]],
        words: [[[[0.05, 'First'], [0.45, 'English'], [0.95, 'spoken'], [1.3, 'sentence']], [[0.05, 'Second'], [0.5, 'English'], [0.95, 'spoken'], [1.35, 'sentence']]]],
        envelopes: [[Array(48).fill(40), Array(54).fill(40)]],
      };
      fs.writeFileSync(path.join(videoDir, 'assets/voice/timings.js'), `window.V=window.V||{};V.voice=${JSON.stringify(voice)};`);
      stampBakedLayout('demo', '', root);
      assert.equal(verifyVideo('demo', null, '', root).length, 0);
      assert.equal(verifyVideo('demo', null, 'en', root).length, 0);
      assert.match(fs.readFileSync(path.join(videoDir, 'assets/subtitles.vtt'), 'utf8'), /第一句中文字幕/);
      assert.match(fs.readFileSync(path.join(videoDir, 'assets/subtitles.en.vtt'), 'utf8'), /First English/);

      // Python TTS cache key + TOKEN_RE + per-scene BGM gain
      const py = resolvePython(PKG_ROOT, true);
      const pyCheck = spawnSync(py, [
        '-c',
        [
          'import sys, os; sys.path.insert(0, "tools")',
          'from tts_providers import vol_str',
          'from voice import make_cache_key, TOKEN_RE',
          'assert vol_str(0.8) == "-20%" and vol_str(1.2) == "+20%" and vol_str("+5%") == "+5%" and vol_str(None) == "+0%"',
          'assert make_cache_key({"lang": "en"}, "OK", 1.0) != make_cache_key({"lang": "ja"}, "OK", 1.0)',
          'assert make_cache_key({"xmlLang": "zh-TW"}, "OK", 1.0) != make_cache_key({"xmlLang": "zh-CN"}, "OK", 1.0)',
          'cfg = {"provider": "openai", "voice": "alloy"}',
          'os.environ.pop("TTS_BASE_URL", None)',
          'os.environ["OPENAI_BASE_URL"] = "http://127.0.0.1:1111/v1"',
          'b1 = make_cache_key(cfg, "OK", 1.0)',
          'os.environ["OPENAI_BASE_URL"] = "http://127.0.0.1:2222/v1"',
          'assert make_cache_key(cfg, "OK", 1.0) != b1',
          'explicit = dict(cfg, baseUrl="http://127.0.0.1:3333/v1/")',
          'fixed = make_cache_key(explicit, "OK", 1.0)',
          'os.environ["TTS_BASE_URL"] = "http://127.0.0.1:4444/v1"',
          'assert make_cache_key(explicit, "OK", 1.0) == fixed',
          'assert TOKEN_RE.findall("AI视频") == ["AI", "视", "频"]',
          'assert TOKEN_RE.findall("これはAIです") == ["こ", "れ", "は", "AI", "で", "す"]',
          'assert TOKEN_RE.findall("안녕 AI") == ["안", "녕", "AI"]',
          'assert TOKEN_RE.findall("Café résumé 2026") == ["Café", "résumé", "2026"]',
        ].join('\n'),
      ], { cwd: PKG_ROOT, encoding: 'utf8' });
      assert.equal(pyCheck.status, 0, pyCheck.stderr);

      const bgmDir = path.join(root, 'scene-bgm-check');
      fs.mkdirSync(bgmDir, { recursive: true });
      const cuesJson = path.join(bgmDir, 'cues.json');
      const bgmWav = path.join(bgmDir, 'bgm.wav');
      fs.writeFileSync(cuesJson, JSON.stringify({
        duration: 4.0,
        videoDir: bgmDir,
        bgm: { preset: 'ambient', volume: 0.2 },
        sfx: false,
        scenes: [
          { title: 'S1', start: 0, duration: 2.0, bgm: 1.0, cues: [] },
          { title: 'S2', start: 2.0, duration: 2.0, bgm: false, cues: [] },
        ],
      }), 'utf8');
      const mixRes = spawnSync(py, [path.join(PKG_ROOT, 'tools/mix.py'), cuesJson, bgmDir, '', bgmWav], { encoding: 'utf8' });
      assert.equal(mixRes.status, 0, mixRes.stderr);
      const rmsRes = spawnSync(py, [
        '-c',
        `import soundfile as sf, numpy as np; y, sr = sf.read(${JSON.stringify(bgmWav)}); print(f"{float(np.sqrt(np.mean(y[int(0.6*sr):int(1.4*sr)]**2))):.6f},{float(np.sqrt(np.mean(y[int(2.6*sr):int(3.4*sr)]**2))):.6f}")`,
      ], { encoding: 'utf8' });
      const [s1Rms, s2Rms] = rmsRes.stdout.trim().split(',').map(Number);
      assert.ok(s1Rms > 0.005);
      assert.ok(s2Rms < 1e-5);
    } finally {
      if (prevRoot === undefined) delete process.env.VIDEO_PROJECT_ROOT;
      else process.env.VIDEO_PROJECT_ROOT = prevRoot;
    }
  });
});
