/* The Island of Dr. Brain — browser runner.
 *
 * Boots the original DOS game (SIERRA.EXE, unmodified) inside js-dos's DOSBox
 * WebAssembly build, then draws each 320x200 frame through an xBR edge-smoothing
 * shader scaled to the screen at the original 4:3 display shape.
 * Saved games persist in IndexedDB as a js-dos "changes" archive.
 */
"use strict";

const JSDOS_VERSION = "8.5.4";
const BUNDLE_URL = "game/drbrain.zip";
const SAVE_KEY = "drbrain-changes-v1";
const DISPLAY_ASPECT = 4 / 3;            // DOS 320x200 was shown on 4:3 monitors

emulators.pathPrefix = `https://cdn.jsdelivr.net/npm/js-dos@${JSDOS_VERSION}/dist/emulators/`;

const $ = (id) => document.getElementById(id);
const stage = $("stage");
const canvas = $("screen");
const overlay = $("overlay");
const startBtn = $("start");
const statusEl = $("status");
const saveStateEl = $("saveState");
const filterSel = $("filter");
const muteBtn = $("mute");
const fsBtn = $("fullscreen");

let ci = null;
let renderer = null;
let audio = null;

/* ------------------------------------------------------------------ */
/* Saved games (IndexedDB)                                             */
/* ------------------------------------------------------------------ */

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("drbrain", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const req = db.transaction("kv").objectStore("kv").get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key, value) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

let saving = false;
async function persistChanges() {
  if (!ci || saving) return;
  saving = true;
  try {
    const changes = await ci.persist(true);
    if (changes && changes.length > 0) {
      await idbSet(SAVE_KEY, changes);
      saveStateEl.textContent = `Progress saved in this browser at ${new Date().toLocaleTimeString()}`;
    }
  } catch (e) {
    console.warn("Could not save progress", e);
  } finally {
    saving = false;
  }
}

/* ------------------------------------------------------------------ */
/* Rendering: WebGL + xBR (level 2) edge-directed upscaling            */
/* ------------------------------------------------------------------ */

const VS = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// xBR level 2, written for this page after Hyllian's xBR algorithm.
// Each output pixel looks at its source pixel's four corners, detects
// diagonal / shallow / steep edges in a 5x5 neighbourhood and blends in the
// colour across the edge with an anti-aliased boundary. Flat areas and
// dithering are left as crisp source pixels.
const FS = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uSize;
uniform float uDelta;
uniform int uMode;
varying vec2 vUv;

vec3 T(vec2 t) { return texture2D(uTex, (t + 0.5) / uSize).rgb; }

float df(vec3 a, vec3 b) {
  vec3 d = a - b;
  float y = dot(d, vec3(0.299, 0.587, 0.114));
  float u = dot(d, vec3(-0.169, -0.331, 0.5));
  float v = dot(d, vec3(0.5, -0.419, -0.081));
  return 48.0 * abs(y) + 7.0 * abs(u) + 6.0 * abs(v);
}
bool eq(vec3 a, vec3 b) { return df(a, b) < 0.5; }

vec4 corner(vec2 c, vec2 dir, vec2 u) {
  vec3 B  = T(c + vec2( 0.0, -1.0) * dir);
  vec3 C  = T(c + vec2( 1.0, -1.0) * dir);
  vec3 D  = T(c + vec2(-1.0,  0.0) * dir);
  vec3 E  = T(c);
  vec3 F  = T(c + vec2( 1.0,  0.0) * dir);
  vec3 G  = T(c + vec2(-1.0,  1.0) * dir);
  vec3 H  = T(c + vec2( 0.0,  1.0) * dir);
  vec3 I  = T(c + vec2( 1.0,  1.0) * dir);
  vec3 F4 = T(c + vec2( 2.0,  0.0) * dir);
  vec3 I4 = T(c + vec2( 2.0,  1.0) * dir);
  vec3 H5 = T(c + vec2( 0.0,  2.0) * dir);
  vec3 I5 = T(c + vec2( 1.0,  2.0) * dir);

  float wd1 = df(E, C) + df(E, G) + df(I, H5) + df(I, F4) + 4.0 * df(H, F);
  float wd2 = df(H, D) + df(H, I5) + df(F, I4) + df(F, B) + 4.0 * df(E, I);

  bool restrict1 = !eq(E, F) && !eq(E, H) && (
      (!eq(F, B) && !eq(F, C)) || (!eq(H, D) && !eq(H, G)) ||
      (eq(E, I) && ((!eq(F, F4) && !eq(F, I4)) || (!eq(H, H5) && !eq(H, I5)))) ||
      eq(E, G) || eq(E, C));

  if (!(wd1 < wd2 && restrict1)) return vec4(E, 0.0);

  float dFG = df(F, G);
  float dHC = df(H, C);
  bool shallow = (2.0 * dFG <= dHC) && !eq(E, G) && !eq(D, G);
  bool steep   = (2.0 * dHC <= dFG) && !eq(E, C) && !eq(B, C);
  vec3 px = df(E, F) <= df(E, H) ? F : H;

  float a = smoothstep(1.5 - uDelta, 1.5 + uDelta, u.x + u.y);
  if (shallow) a = max(a, smoothstep(1.0 - uDelta, 1.0 + uDelta, u.y + 0.5 * u.x));
  if (steep)   a = max(a, smoothstep(1.0 - uDelta, 1.0 + uDelta, u.x + 0.5 * u.y));
  return vec4(px, a);
}

void main() {
  vec2 p = vUv * uSize;
  vec2 c = floor(p);
  vec2 fp = p - c;
  vec3 E = T(c);
  if (uMode == 1) { gl_FragColor = vec4(E, 1.0); return; }

  vec4 best = vec4(E, 0.0);
  for (int i = 0; i < 4; i++) {
    vec2 dir = vec2(i == 0 || i == 2 ? 1.0 : -1.0, i < 2 ? 1.0 : -1.0);
    vec2 u = mix(1.0 - fp, fp, step(0.0, dir));
    vec4 r = corner(c, dir, u);
    if (r.a > best.a) best = r;
  }
  gl_FragColor = vec4(mix(E, best.rgb, best.a), 1.0);
}`;

function createRenderer(cnv) {
  const gl = cnv.getContext("webgl", { antialias: false, alpha: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error("WebGL is not available in this browser.");

  const compile = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
                        [gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST]]) {
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  }
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(3));

  const uSize = gl.getUniformLocation(prog, "uSize");
  const uDelta = gl.getUniformLocation(prog, "uDelta");
  const uMode = gl.getUniformLocation(prog, "uMode");
  gl.uniform1i(gl.getUniformLocation(prog, "uTex"), 0);

  let fw = 320, fh = 200;
  let pending = null, pendingFormat = gl.RGB;
  let mode = Number(filterSel.value);
  let raf = 0;
  const view = { x: 0, y: 0, w: 1, h: 1 };   // game rectangle in CSS pixels

  function layout() {
    const dpr = window.devicePixelRatio || 1;
    const cw = cnv.clientWidth, ch = cnv.clientHeight;
    cnv.width = Math.max(1, Math.round(cw * dpr));
    cnv.height = Math.max(1, Math.round(ch * dpr));
    let w = cw, h = cw / DISPLAY_ASPECT;
    if (h > ch) { h = ch; w = ch * DISPLAY_ASPECT; }
    Object.assign(view, { x: (cw - w) / 2, y: (ch - h) / 2, w, h });
    gl.viewport(Math.round(view.x * dpr), Math.round((ch - view.y - h) * dpr),
                Math.round(w * dpr), Math.round(h * dpr));
    draw();
  }

  function draw() {
    raf = 0;
    if (pending) {
      gl.texImage2D(gl.TEXTURE_2D, 0, pendingFormat, fw, fh, 0, pendingFormat, gl.UNSIGNED_BYTE, pending);
      pending = null;
    }
    const pxPerTexel = (view.h * (window.devicePixelRatio || 1)) / fh;
    gl.uniform2f(uSize, fw, fh);
    gl.uniform1f(uDelta, Math.min(0.5, 0.75 / Math.max(1, pxPerTexel)));
    gl.uniform1i(uMode, mode);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  new ResizeObserver(layout).observe(cnv);
  layout();

  return {
    view,
    setMode(m) { mode = m; draw(); },
    frameSize(w, h) { fw = w; fh = h; draw(); },
    frame(rgb, rgba) {
      pending = rgb ?? rgba;
      pendingFormat = rgb ? gl.RGB : gl.RGBA;
      if (!raf) raf = requestAnimationFrame(draw);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Audio: DOSBox mixer output -> Web Audio                             */
/* ------------------------------------------------------------------ */

function createAudio(ci) {
  const rate = ci.soundFrequency();
  if (!rate) return null;
  const ctx = new AudioContext({ sampleRate: rate, latencyHint: "interactive" });
  const queue = [];
  let queued = 0, started = false;
  const BUF = 2048, PRE = 2048;

  ci.events().onSoundPush((samples) => {
    if (queued < BUF * 3 + PRE) { queue.push(samples); queued += samples.length; }
  });

  const node = ctx.createScriptProcessor(BUF, 0, 1);
  node.onaudioprocess = (ev) => {
    const out = ev.outputBuffer.getChannelData(0);
    if (!started) started = queued >= PRE;
    if (!started) { out.fill(0); return; }
    let w = 0;
    while (w < out.length && queue.length) {
      const src = queue[0];
      const n = Math.min(out.length - w, src.length);
      out.set(src.subarray(0, n), w);
      w += n; queued -= n;
      if (n === src.length) queue.shift(); else queue[0] = src.subarray(n);
    }
    out.fill(0, w);
  };
  const gain = ctx.createGain();
  node.connect(gain);
  gain.connect(ctx.destination);
  ctx.resume();

  return {
    get muted() { return gain.gain.value === 0; },
    toggle() { gain.gain.value = gain.gain.value === 0 ? 1 : 0; return gain.gain.value === 0; },
    resume() { if (ctx.state === "suspended") ctx.resume(); },
  };
}

/* ------------------------------------------------------------------ */
/* Input: keyboard + absolute mouse                                    */
/* ------------------------------------------------------------------ */

// DOM keyCode -> js-dos key code (from js-dos src/window/dos/controls/keys.ts)
const KEYMAP = {
  8: 259, 9: 258, 13: 257, 16: 340, 17: 341, 18: 342, 19: 284, 20: 280, 27: 256, 32: 32,
  33: 266, 34: 267, 35: 269, 36: 268, 37: 263, 38: 265, 39: 262, 40: 264, 45: 260, 46: 261,
  59: 59, 96: 320, 97: 321, 98: 322, 99: 323, 100: 324, 101: 325, 102: 326, 103: 327, 104: 328,
  105: 329, 106: 332, 107: 334, 109: 333, 110: 330, 111: 331, 144: 282, 145: 281, 173: 45,
  186: 59, 187: 61, 188: 44, 189: 45, 190: 46, 191: 47, 192: 96, 219: 91, 220: 92, 221: 93, 222: 39,
};
for (let k = 48; k <= 57; k++) KEYMAP[k] = k;          // 0-9
for (let k = 65; k <= 90; k++) KEYMAP[k] = k;          // A-Z
for (let k = 112; k <= 123; k++) KEYMAP[k] = k + 178;  // F1-F12 -> 290-301

function dosKey(e) {
  if (e.keyCode === 16 && e.location === 2) return 344;
  if (e.keyCode === 17 && e.location === 2) return 345;
  if (e.keyCode === 18 && e.location === 2) return 346;
  if (e.keyCode === 13 && e.location === 3) return 335;
  return KEYMAP[e.keyCode] ?? 0;
}

function bindInput() {
  const onKey = (pressed) => (e) => {
    if (!ci || document.activeElement !== stage) return;
    const code = dosKey(e);
    if (!code) return;
    if (e.repeat && !pressed) return;
    e.preventDefault();
    ci.sendKeyEvent(code, pressed);
  };
  window.addEventListener("keydown", onKey(true));
  window.addEventListener("keyup", onKey(false));

  const toGame = (e) => {
    const r = canvas.getBoundingClientRect();
    const v = renderer.view;
    const x = Math.min(1, Math.max(0, (e.clientX - r.left - v.x) / v.w));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top - v.y) / v.h));
    ci.sendMouseMotion(x, y);
  };
  canvas.addEventListener("pointermove", (e) => { if (ci) toGame(e); });
  canvas.addEventListener("pointerdown", (e) => {
    if (!ci) return;
    stage.focus();
    audio?.resume();
    canvas.setPointerCapture(e.pointerId);
    toGame(e);
    ci.sendMouseButton(e.button === 2 ? 1 : 0, true);
    e.preventDefault();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!ci) return;
    toGame(e);
    ci.sendMouseButton(e.button === 2 ? 1 : 0, false);
  });
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function start() {
  startBtn.disabled = true;
  statusEl.textContent = "Loading game…";
  try {
    renderer = createRenderer(canvas);

    const res = await fetch(BUNDLE_URL);
    if (!res.ok) throw new Error(`Could not load ${BUNDLE_URL} (${res.status})`);
    const bundle = new Uint8Array(await res.arrayBuffer());
    const changes = await idbGet(SAVE_KEY).catch(() => null);

    statusEl.textContent = "Starting DOSBox…";
    const init = changes ? [bundle, changes] : [bundle];
    ci = await emulators.dosboxWorker(init);

    ci.events().onFrameSize((w, h) => renderer.frameSize(w, h));
    ci.events().onFrame((rgb, rgba) => renderer.frame(rgb, rgba));
    renderer.frameSize(ci.width(), ci.height());

    audio = createAudio(ci);
    muteBtn.disabled = !audio;

    bindInput();
    overlay.classList.add("hidden");
    stage.classList.add("running");
    stage.focus();
    saveStateEl.textContent = changes ? "Restored your saved progress from this browser." : " ";

    setInterval(persistChanges, 60_000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") persistChanges();
    });
    window.addEventListener("pagehide", persistChanges);
  } catch (err) {
    console.error(err);
    statusEl.textContent = `Could not start the game: ${err.message || err}`;
    startBtn.disabled = false;
  }
}

startBtn.addEventListener("click", start);
filterSel.addEventListener("change", () => renderer?.setMode(Number(filterSel.value)));
muteBtn.addEventListener("click", () => {
  if (!audio) return;
  muteBtn.textContent = audio.toggle() ? "Unmute" : "Mute";
  stage.focus();
});
fsBtn.addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else stage.requestFullscreen().then(() => stage.focus()).catch(() => {});
});
