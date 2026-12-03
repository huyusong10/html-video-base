# Building a host-owned player toolbar

A course document runs one player. Render controls in the course document or embed the course in an iframe and keep the entire toolbar in the parent. The [standalone host](../../../examples/player-host/index.html) and [toolbar component](../../../examples/player-host/toolbar.mjs) cover both video and slide modes.

## Same-document controls

Set `V.config.ui.controlsMode = 'external'` or add `?controls=external` to the course URL. The stage, audio, captions, checkpoints and slide navigation initialize without creating a default toolbar. The existing `overlay` and `docked` modes retain their built-in controls.

```js
const player = await V.whenPlayerReady();
const { audio } = player;
const draw = () => {
  volumeSlider.value = audio.getSnapshot().volume;
  muteButton.setAttribute('aria-pressed', String(audio.getSnapshot().muted));
};
const unsubscribe = audio.subscribe(draw);
draw();
muteButton.onclick = () => audio.setMuted(!audio.getSnapshot().muted);
volumeSlider.oninput = () => audio.setVolume(volumeSlider.valueAsNumber);
```

The course entry point calls `V.boot()` once. `V.whenPlayerReady()` is available as soon as the engine loads. It resolves after initial layout, positioning and enabled startup resource waits, and rejects on startup failure. Course plugins can still mount startup resources in `onStart`.

Each group exposes a synchronous `getSnapshot()` and `subscribe(listener)`. Snapshots are immutable and retain their identity while their values are unchanged. Read once when mounting, subscribe for changes and call the returned unsubscribe function on unmount. A toolbar can subscribe to individual groups. Notifications are batched after synchronous updates.

## Parent window SDK

Same-origin parents can connect directly. For cross-origin use, set the trusted HTTP(S) parent origins in the course's own `V.config.hostOrigins` array. Include any non-default port. Import the SDK from npm (`html-video-base/host`) or host `player-host.mjs` on a parent-controlled origin. Static course bundles exclude `player-host.mjs`, and hosts should never import control SDK scripts from untrusted sandboxed course directories.

```js
import { connectPlayer } from 'html-video-base/host';

const connection = connectPlayer(iframe, { container: playerContainer });
let unmount = () => {};
const unsubscribe = connection.subscribe((player, error) => {
  unmount();
  unmount = () => {};
  if (player) unmount = mountToolbar(toolbarElement, player, statusElement);
  else if (error && error.name !== 'AbortError') statusElement.textContent = error.message;
});
```

Attach the iframe and set its source before connecting. The optional fullscreen container must contain the iframe and should also contain your controls. The SDK derives the course origin from the iframe address. Use the `origin` option for redirects. The default handshake timeout is 60000 ms and can be changed with `timeoutMs`. Pass `expectedEngineVersion` to pin the runtime version expected by the host policy; if the course reports a mismatched `engineVersion` or an unsupported `protocolVersion`, the SDK disconnects immediately with a `VersionError`. Use `await connection.whenReady()` for the current session. Use the connection subscription to remount controls after reloads and slide-mode navigation. Pending calls on the previous session reject with `AbortError`. On teardown call `unsubscribe()`, `unmount()` and `connection.disconnect()`.

### Explicit host embedding modes

`connectPlayer(iframe, { mode, sandboxedByHeader, expectedEngineVersion })` accepts `'standard'` (default) and `'sandbox'`. Sandbox mode stays off by default and never silently falls back from a failed handshake; it is used for single-origin hosting under `<iframe sandbox="allow-scripts">` where document `origin` is `'null'`. `connectPlayer` validates the iframe's `sandbox` attribute synchronously before sending the handshake: `standard` rejects opaque `sandbox` iframes, `sandbox` rejects `allow-same-origin`, and `sandbox` also rejects iframes without a `sandbox` attribute unless `sandboxedByHeader: true` is passed when isolation is enforced via HTTP `Content-Security-Policy: sandbox allow-scripts`.

| Mode | Browser origin | Handshake checks |
| :--- | :--- | :--- |
| `standard` | Page keeps its real HTTP(S) origin | Exact origin, non-opaque sandbox check, plus same-origin or `V.config.hostOrigins` check |
| `sandbox` | Opaque origin (`'null'`) | Verifies synchronous sandbox state (or `sandboxedByHeader`), expected parent/child window, pre-navigation host origin, and mode; still checks explicit `V.config.hostOrigins` for URL declarations; exchanges messages strictly over a dedicated `MessagePort` |

Call `playerUrl()` before setting `iframe.src`. The declaration writes `html-video-mode` into the URL fragment (plus `html-video-host-origin` in sandbox mode) while keeping query parameters, plain anchors such as `#intro`, and existing key/value fragment entries:

```js
import { connectPlayer, playerUrl } from 'html-video-base/host';

const mode = 'sandbox';
iframe.setAttribute('sandbox', 'allow-scripts');
iframe.src = playerUrl(videoUrl, { mode });
const connection = connectPlayer(iframe, { mode, container: playerContainer });
const player = await connection.whenReady();
```

Servers can also inject `globalThis.__htmlVideoHostConfig = { mode: 'sandbox', hostOrigin: 'https://host.example' }` before loading runtime scripts; this takes precedence over URL fragment declarations. Always reload the iframe when switching modes rather than mutating the hash in place. Child frames created via `V.iframeSource` inherit the sandbox policy automatically.

#### Single-origin sandbox deployment requirements

Under `sandbox="allow-scripts"` (without `allow-same-origin`), browser opaque-origin restrictions apply and hosting teams must enforce these boundaries:

1. **Server security headers and nested child policy**: Course entry pages must emit `Content-Security-Policy: frame-ancestors <allowed hosts>`, optionally combined with `CSP: sandbox allow-scripts` or server-injected `globalThis.__htmlVideoHostConfig` and `frame-src` limits. Nested managed child frames running under an opaque parent (`origin === 'null'`) cannot reuse domain-based `frame-ancestors`; protect them with session-bound capability checks, `CSP: sandbox allow-scripts`, `Referrer-Policy: no-referrer`, and no host protocol attachment in child documents (and avoid blocking `Sec-Fetch-Site: cross-site` on capability/static routes).
2. **Static asset CORS and external runtime redirects**: ES Modules (including `import '../base/js/gl.js'`), `@font-face` custom fonts, and `fetch()` requests from opaque documents carry `Origin: null`, enforce CORS, and omit `SameSite=Lax/Strict` session cookies, so resource auth must resolve sessions from the capability token rather than cookies. Static gateways must emit `Access-Control-Allow-Origin: *` strictly for public static assets (never reflect `Origin: null` on authenticated endpoints); when redirecting external runtime assets via `302`, **both the `302` redirect response and the final asset response must emit `Access-Control-Allow-Origin: *`**, paired with `Referrer-Policy: no-referrer` on the entry page so capability tokens are not leaked via `Referer`.
3. **Server-side `base/*` routing and version pinning**: `html-video bundle` writes `html-video-package.json` (`engineVersion`, `runtimeIncluded`, `customBaseOverrides`), `html-video bundle --runtime-only` exports versioned public runtime files with `runtime-meta.json`, and `--no-runtime` emits content-only packages without `base/`. Routing `/cap/<token>/base/*` on the server to either package-local assets (embedded) or a pinned runtime version directory (external), verified by `connectPlayer(..., { expectedEngineVersion })`, upgrades the entire runtime and child `frame-client.js` atomically without modifying course entry HTML or adding external `rAF`/`setTimeout` clock wrappers (which break cooperative `yield` slicing and state throttling); include `allow="autoplay"` on the player `<iframe>` so host-initiated audio playback is not blocked.
4. **Host SDK isolation**: Bundle `html-video-base/host` or serve `player-host.mjs` from a parent-owned trusted origin, never from an untrusted course package directory.
5. **Legacy child-frame deprecation**: The `V.iframeSource` `window.postMessage` fallback for un-upgraded child pages remains `standard`-only (with a deprecation warning) and is scheduled for removal in `3.0`.

| Capability | Sandbox behavior | Host or server requirement |
| :--- | :--- | :--- |
| Host control and `V.iframeSource` | Supported | Runs over dedicated `MessagePort` channels; suppresses legacy wildcard `video:webfull` broadcasts in external or sandbox mode |
| Preferences and resume storage | Silently skipped | `localStorage` is disabled; persist `speed`, `audio`, `subtitles`, and `timeline` snapshots in the host per user and restore via commands after `whenReady()` |
| PPTX and offline downloads | Host-proxied files, manifests hidden | PPTX and prebuilt static `.zip` packages (`<link rel="alternate" data-offline-pack type="application/zip">`) are downloaded safely from the parent document by the host SDK (matching the course origin, no `allow-downloads` needed; cross-origin servers should emit `Content-Disposition: attachment`); manifest-based client-zipped packs are hidden automatically |
| ES Modules, `@font-face`, and `fetch` | Sent with `Origin: null` | Static gateways must serve `Access-Control-Allow-Origin: *` for public static assets |
| `?t=` deep links and mode links | Internal hash params stripped | `navigation.getDeepLink()` and `presentation.getModeLink()` strip `html-video-mode` and `html-video-host-origin` while preserving plain anchors |

Remote commands return promises. Snapshots and subscriptions remain synchronous in the parent. Invoke fullscreen from a user gesture in the parent. Browser playback policies may require an additional gesture in the course document to unblock audio.

## Capability groups

| Group | Snapshot | Commands |
|---|---|---|
| runtime | engineVersion, protocol, protocolVersion, mode | Read-only runtime and protocol metadata for verifying pinned engine versions and embedding mode |
| playback | ready, available, playRequested, advancing, ended, buffering, loadingProgress, loadingLabel, errorCode, error, canRetry, sandbox | play, pause, replay, retry. When managed sources report initialization progress, `loadingProgress` (0..1 or null) and `loadingLabel` expose live loading progress |
| timeline | now, duration, scrubbing, canScrub | seek(seconds), beginScrub(seconds), previewScrub(seconds), endScrub(optionalSeconds). End the gesture on release, cancellation or focus loss |
| chapters | items with id, index, title, start, duration and first slide page, current index, showMarks | select(idOrIndex), next, previous, search(query), openResult(hit.time). Scene indices start at zero. Slides skip chapters with a null page |
| speed | available, rate, rates | setRate(rate) |
| audio | available, volume, muted, muteSelected, hasVoice, hasBgm, voiceEnabled, bgmEnabled, voiceAudible, bgmAudible, blocked | setVolume(0…1), setMuted, setVoiceEnabled, setBgmEnabled, toggleVoice, toggleBgm, unlock. Enabled fields retain preferences. Audible fields include track selection and effective mute. Check blocked for browser restrictions |
| subtitles | visible, appearanceAvailable, size, align | setVisible(on), setAppearance({size, align}), getCues(). Either appearance field is optional (small/medium/large, left/center); `getCues()` returns read-only active-locale cues (`{ sceneIndex, cueIndex, start, end, text, speaker }`) in absolute seconds for host caption rendering |
| locale | code, dir, options, pending, strings | setLanguage(code) resolves to the effective code. An unknown code is rejected unless the course enables dynamic locales |
| presentation | mode, canSwitch, page, pages | next, previous, goToPage(oneBasedPage), getModeLink(mode), setMode('ppt' or 'interactive'). Switching modes navigates the course document |
| display | external, fullscreen, webFullscreen, canFullscreen, canWebFullscreen, reservedBottom, overlayBottom | setFullscreen(on), setWebFullscreen(on), setInsets({reservedBottom, overlayBottom}) |
| navigation | homeUrl, homeLabel | getDeepLink(optionalSeconds). The host owns routing, clipboard and the back link |
| downloads | items with id, label, href and filename, status, percent, error | start(id), cancel(). Offer the advertised image, editable and offline resources. Offline status is idle, running, done, cancelled or failed. Cancelling rejects the download promise with AbortError |
| actions | items with id and translated label | run(id). Declare `V.control({id, labelKey, title, run(V) { … }})` in a course. Cross-origin action results must be structured-cloneable |

The legacy playback methods and plugin hooks remain available. Tooling can continue using `V.seekToAsync()` for precise capture. User seeks should use `timeline.seek()`.

## Languages and layout

Apply `locale.code` and `locale.dir` to the toolbar. Use stable codes and IDs for commands. Use `locale.options` for language names and `locale.strings` for untranslated-parameter templates. Locale-pack `uiStrings` override course `uiStrings` and the built-in Simplified Chinese, Traditional Chinese or English tables. Other languages fall back to English and can override individual strings. Custom actions resolve `labelKey` through course or locale `texts / strings`.

During a switch, `pending` identifies the requested language. The published code, direction, chapters, timing, search, slides and resource labels follow the committed language. The engine maps the current scene and cue position to the new timeline. Missing locale resources keep the previous language. The original HTML lang identifies the base locale when no course language is configured. Published downloads can declare `hreflang` on alternate links.

For a toolbar laid out outside the iframe, let its container size the iframe. For controls in the course document, supply the docked height in CSS pixels via `reservedBottom` or supply an overlay height via `overlayBottom` for caption clearance. Clear both using `setInsets({})`. External controls own keyboard shortcuts, empty-stage clicks and slide wheels by default. Opt into each with `ui.shortcuts`, `ui.stageClick` and `ui.pptWheel`. Stage pointer interactions remain active. Mark same-document host controls with `data-video-ui`. Set `ui.hud: false` to hide the stage progress indicator.
