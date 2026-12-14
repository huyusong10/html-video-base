# html-video-base

[简体中文](README.md) | **English**

Web-native interactive video engine and rendering toolchain. Videos run as standard HTML / CSS / JS pages that viewers can scrub and interact with in desktop browsers, and export directly into dual-stem audio tracks, subtitles, deterministic MP4 files, and standalone static sites.

---

## Core Design Principles

1. **Pure-function frames**: Scene rendering (`update(t, x)`) depends solely on time `t`, keeping scrubbing, playback rates, and MP4 frame capture deterministic.
2. **Word-anchored motion**: Bind transitions and reveals with `x.at(0, 'keyword')` instead of hardcoded seconds so timing realigns automatically when script copy changes.
3. **Separation of runtime and content**: Consumer repos hold only scenes, styles, and assets; `serve` mounts the core runtime at `/base/*`, and `bundle` emits a self-contained static bundle.

---

## Quick Start

### 1. Install Dependencies

- **Previewing or bundling existing videos** (`serve` / `bundle`) requires only Node.js (20+).
- **Synthesizing voiceovers, mixing, or exporting MP4s** (`build` / `mix` / `verify` / `audit` / `render`) also requires Python 3.10+ and FFmpeg.

```bash
npm init -y
npm install html-video-base
```

For voice synthesis and audio mixing, create a project Python environment once:

```bash
# macOS / Linux
python3 -m venv .runtime/venv
.runtime/venv/bin/pip install -r node_modules/html-video-base/requirements.txt

# Windows PowerShell
python -m venv .runtime/venv
.runtime/venv/Scripts/pip install -r node_modules/html-video-base/requirements.txt
```

### 2. Scaffold & Preview

```bash
npx html-video init demo --title "Product Overview" --skill
npx html-video serve
```

Open `http://localhost:8765/demo/?dev=1`. Even before building TTS audio, durations are estimated automatically so you can preview and scrub right away.

```text
videos/demo/
├── index.html       # Entry document loading runtime and scene scripts
├── video.config.js  # Stage dimensions, TTS voice, BGM, transitions, UI flags
├── style.css        # CSS theme variable overrides and scene styles
└── js/scenes.js     # Spoken script lines and pure-function scene animations
```

```js
const { h, appear, pop } = V.u;

V.scenes.push({
  title: 'Core Highlights',
  lines: ['Declare script lines and word anchors to preview and render MP4s from code.'],
  build(root) {
    this.card = h('div', { class: 'hero-card' }, 'Code as Video');
    root.append(this.card);
  },
  update(t, x) {
    pop(this.card, appear(t, x.at(0, 'word anchors', -0.1), 0.35));
  },
});
```

### 3. Build, Verify & Deliver

```bash
npx html-video build demo        # Synthesize TTS, 30Hz envelopes, subtitles, and dual audio stems
npx html-video mix demo          # Offline remix of BGM/SFX using cached dry voices
npx html-video verify demo       # Verify word anchors, subtitles, and A/V sync
npx html-video audit demo        # Headless Chromium audit for images, bounds, overlaps, and f(t)
npx html-video render demo       # Parallel worker + scene-cache MP4 export
npx html-video bundle --all      # Output standalone static site into dist/
```

Add shortcut scripts to your project `package.json` alongside installing `html-video-base` via `npm install html-video-base`:

```json
{
  "private": true,
  "type": "module",
  "scripts": {
    "init": "html-video init",
    "serve": "html-video serve",
    "build": "html-video build",
    "mix": "html-video mix",
    "verify": "html-video verify",
    "audit": "html-video audit",
    "storyboard": "html-video storyboard",
    "render": "html-video render",
    "bundle": "html-video bundle",
    "docs": "html-video docs"
  }
}
```

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `html-video init <id> [--title "..."] [--aspect 16:9\|9:16\|1:1] [--skill]` | Scaffold a new video (`--skill` exports Agent Skill files) |
| `html-video skill [--out .agents/skills/html-video]` | Export `SKILL.md` and references to your project |
| `html-video docs [--en]` | Print installed doc paths and quick-start commands |
| `html-video serve [port] [host] [--no-watch]` | Start preview server with virtual `/base/*`, Range requests, and live reload |
| `html-video build [id] [--lang en] [--provider ...] [--bitrate 160k] [--mix-only] [--visual]` | Synthesize TTS, word timestamps, dual stems, and subtitles |
| `html-video mix [id] [--lang en] [--bitrate 160k] [--visual]` | Remix BGM/SFX offline from cached dry voice stems |
| `html-video verify [id ...] [--stamp-baked] [--visual] [--strict] [--lang en]` | Check word anchors, subtitles, and audio track sync |
| `html-video audit [id ...] [--strict] [--screenshots <dir>] [--lang en]` | Headless Chromium check for layout, images, and `f(t)` idempotency |
| `html-video storyboard [id] [out.html] [--per-cue] [--pdf] [--lang en]` | Export single-file storyboard review sheet |
| `html-video pptx <id> [out.pptx \| --publish] [--mode image\|editable] [--pages 1,3-5] [--lang en]` | Export image or hybrid editable PPTX slides with speaker notes |
| `html-video render [id] [out.mp4] [--workers N] [--scene K] [--range a:b] [--fps N] [--res 4k\|WxH] [--scale N] [--encoder auto\|libx264\|h264_nvenc\|h264_qsv] [--quality N] [--preset P] [--lang en] [--no-bgm] [--no-cache] [--no-frame-reuse]` | Render MP4 with incremental scene cache and identical-frame reuse |
| `html-video bundle [id ... \| --single \| --all] [--offline-pack] [--include-three] [--no-runtime \| --runtime-only] [--out dist]` | Bundle standalone static output with `html-video-package.json` (supports `--no-runtime` content packs and `--runtime-only` runtime export) |

### Checking an edited course before delivery

Keep `.html-video-build.json` in the course directory. For independent voice tracks, rebuild each edited language with its original voice settings. `verify` and `render` check the selected language. `bundle` checks the whole course, so rebuilding English alone will still leave a stale Chinese timeline blocking the bundle. For legacy courses, the tools check available speech digests and baked timings and warn when file hashes are unavailable.

The render log reports the scope of `Cache dependencies` and lists zero-based scene numbers under `misses`. Shared scripts can read data across scenes, so one edit may invalidate the whole course. If a course constructs external URLs at runtime or uses live data, export a reference with `--no-cache --no-frame-reuse` before delivery.

---

## Reference Index (Read On Demand)

Run `npx html-video docs --en` or `npx html-video skill` to locate or export these guides inside your repo:

| Guide | Coverage |
| :--- | :--- |
| [Authoring Spec (SKILL.md)](skills/html-video/SKILL.md) | Project layout, pure-function rules, and visual layout gates |
| [Config, Pronunciation & Audio](skills/html-video/references/configuration-and-audio.md) | 4-layer config cascade, `tts.pronunciation`, `speechText`, pause reports, mastering, render workers |
| [Player, Extensibility & Theming](skills/html-video/references/player-and-theming.md) | Dual clock, `x.pointer`, plugins and controls, CSS theme variables, `loading.js`, PPTX markers |
| [Opt-In i18n Guide](skills/html-video/references/i18n.md) | External `locales/<lang>.js` packs and `sharedVoice` mode |
| [Host-Owned Controls API](skills/html-video/references/player-host.en.md) | `controlsMode: 'external'`, same-document and `html-video-base/host` iframe control ([example](examples/player-host/index.html)) |
| [Frame State & Audits](skills/html-video/references/frame-interfaces.md) | Public frame snapshots and custom renderer integration |
| [Managed External Sources](skills/html-video/references/external-sources.md) | `V.frameSource` and iframe lifecycle management |
| [Shared Actors & Components](skills/html-video/references/components.md) | Renderer-independent actors and subtitle companion APIs |
| [Content & Sampling Tools](skills/html-video/references/content-and-audit.md) | Content metadata parsing, frame sampling, and batch captures |
| [Contributing Guide](CONTRIBUTING.md) | Engine assembly (`npm run assemble`), 4-tier test suite (`npm test` / `npm run test:full`), complexity gates (`npm run lint:cc`) |
