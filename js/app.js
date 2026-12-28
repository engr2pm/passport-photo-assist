import { FaceLandmarker, FilesetResolver, ImageSegmenter } from '../vendor/mediapipe/vision_bundle.mjs';
import { SPECS, DEFAULT_SPEC, specGeometry } from './specs.js';
import { measureFace, solveCrop, renderCrop, runChecks, liveFeedback, downsample, detectAnyScale, crownFromSegmentation } from './analysis.js';
import { drawOverlay, drawMeasurements, guideRect } from './overlay.js';
import { digitalPhoto, printSheet, saveBlob } from './output.js';

const $ = (id) => document.getElementById(id);
const el = {
  home: $('home'), camera: $('camera'), review: $('review'),
  country: $('country'), specList: $('spec-list'), specDiagram: $('spec-diagram'),
  specSource: $('spec-source'),
  btnCamera: $('btn-camera'), fileInput: $('file-input'), modelStatus: $('model-status'),
  video: $('video'), overlay: $('overlay'), stage: $('stage'), feedback: $('feedback'),
  btnClose: $('btn-close'), btnFlip: $('btn-flip'), btnShutter: $('btn-shutter'),
  btnTimer: $('btn-timer'), btnAuto: $('btn-auto'), countdown: $('countdown'), camToast: $('cam-toast'),
  result: $('result'), measure: $('measure'), showMeasure: $('show-measure'),
  checks: $('checks'), manual: $('manual'), summary: $('summary'), reviewSpec: $('review-spec'),
  btnRetake: $('btn-retake'), btnSaveDigital: $('btn-save-digital'), btnSaveSheet: $('btn-save-sheet'),
  saveStatus: $('save-status'), busy: $('busy'), busyText: $('busy-text'),
};

const state = {
  spec: SPECS[DEFAULT_SPEC],
  facing: 'environment',
  stream: null,
  mirror: false,
  running: false,
  lastDetect: 0,
  lastFarScan: 0,
  metrics: null,
  feedback: null,
  goodSince: 0,
  holdProgress: 0,
  autoCapture: true,
  timer: false,
  capturing: false,
  wakeLock: null,
  result: null, // { photo, solve, checks, source: 'camera'|'upload' }
};

// ---------- Face model ----------
let filesetPromise, videoLandmarker, imageLandmarker;
const fileset = () => (filesetPromise ||= FilesetResolver.forVisionTasks(new URL('vendor/mediapipe/wasm', location.href).href));

async function createLandmarker(runningMode) {
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: new URL('models/face_landmarker.task', location.href).href, delegate },
    runningMode, numFaces: 2, outputFaceBlendshapes: true,
  });
  const fs = await fileset();
  try { return await FaceLandmarker.createFromOptions(fs, opts('GPU')); }
  catch (e) { console.warn('GPU delegate failed, using CPU', e); return FaceLandmarker.createFromOptions(fs, opts('CPU')); }
}
const getVideoLandmarker = async () => (videoLandmarker ||= await createLandmarker('VIDEO'));
const getImageLandmarker = async () => (imageLandmarker ||= await createLandmarker('IMAGE'));

// Hair/skin segmentation, used to find the exact top of the head on the final photo
let segmenterPromise;
function getSegmenter() {
  segmenterPromise ||= (async () => {
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: new URL('models/selfie_multiclass_256x256.tflite', location.href).href, delegate },
      runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: false,
    });
    const fs = await fileset();
    try { return await ImageSegmenter.createFromOptions(fs, opts('GPU')); }
    catch (e) { console.warn('Segmenter GPU failed, using CPU', e); return ImageSegmenter.createFromOptions(fs, opts('CPU')); }
  })().catch((e) => { console.warn('Segmenter unavailable', e); segmenterPromise = null; return null; });
  return segmenterPromise;
}

// ---------- Screens ----------
function show(screen) {
  for (const s of [el.home, el.camera, el.review]) s.hidden = s !== screen;
  window.scrollTo(0, 0);
}

// ---------- Home ----------
function renderSpec() {
  const s = state.spec;
  el.specList.replaceChildren();
  const rows = [
    ['Size', s.photo.label],
    ['Head height', `${s.head.label}, chin to top of hair`],
    ['Eye line', s.eyes.label],
    ['Background', s.background.label],
    ['Digital file', s.digital.label],
  ];
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    const wrap = document.createElement('div'); wrap.append(dt, dd);
    el.specList.append(wrap);
  }
  el.specSource.href = s.source;
  el.specSource.textContent = new URL(s.source).hostname.replace(/^www\./, '');

  // Diagram of the photo
  const g = specGeometry(s);
  const X = 8, Y = 8, S = 104;
  const cy = Y + g.eyeTarget * S, hT = g.headTarget * S;
  const css = getComputedStyle(document.documentElement);
  const accent = css.getPropertyValue('--accent').trim(), muted = css.getPropertyValue('--muted').trim();
  el.specDiagram.innerHTML = `
    <rect x="${X}" y="${Y}" width="${S}" height="${S}" fill="#fff" stroke="${muted}" stroke-width="1"/>
    <rect x="${X}" y="${Y + g.eyeTopMin * S}" width="${S}" height="${(g.eyeTopMax - g.eyeTopMin) * S}" fill="${accent}" opacity="0.18"/>
    <ellipse cx="${X + S / 2}" cy="${cy}" rx="${g.headMax * S * 0.37}" ry="${g.headMax * S / 2}" fill="none" stroke="${muted}" stroke-width="0.6" stroke-dasharray="2 2"/>
    <ellipse cx="${X + S / 2}" cy="${cy}" rx="${hT * 0.37}" ry="${hT / 2}" fill="#e9edf2" stroke="${accent}" stroke-width="1.2"/>
    <ellipse cx="${X + S / 2}" cy="${cy}" rx="${g.headMin * S * 0.37}" ry="${g.headMin * S / 2}" fill="none" stroke="${muted}" stroke-width="0.6" stroke-dasharray="2 2"/>
    <line x1="${X + S / 2 - hT * 0.2}" y1="${cy}" x2="${X + S / 2 + hT * 0.2}" y2="${cy}" stroke="${accent}" stroke-width="1.2"/>
    <path d="M${X + S * 0.18} ${Y + S} q${S * 0.32} -${S * 0.2} ${S * 0.64} 0" fill="#e9edf2" stroke="${accent}" stroke-width="1"/>`;
}

function initHome() {
  for (const s of Object.values(SPECS)) {
    const o = document.createElement('option');
    o.value = s.id; o.textContent = `${s.flag} ${s.country} · ${s.document}`;
    el.country.append(o);
  }
  el.country.value = state.spec.id;
  el.country.addEventListener('change', () => { state.spec = SPECS[el.country.value]; renderSpec(); });
  renderSpec();
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', renderSpec);

  el.btnCamera.addEventListener('click', openCamera);
  el.fileInput.addEventListener('change', async () => {
    const f = el.fileInput.files?.[0];
    el.fileInput.value = '';
    if (!f) return;
    try {
      busy('Reading photo…');
      const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close?.();
      await processStill(c, 'upload');
    } catch (e) {
      console.error(e);
      busy(false);
      el.modelStatus.textContent = 'Could not read that file. Try a JPEG or PNG photo.';
    }
  });

  // Warm up the model in the background
  el.modelStatus.textContent = 'Loading face model…';
  getVideoLandmarker().then(() => { el.modelStatus.textContent = ''; getSegmenter(); })
    .catch((e) => { console.error(e); el.modelStatus.textContent = 'The face model did not load. Check your connection and reload.'; });
}

// ---------- Camera ----------
async function openCamera() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    el.modelStatus.textContent = 'The camera only works when this app is opened over HTTPS.';
    return;
  }
  show(el.camera);
  setFeedback({ level: 'idle', text: 'Starting camera…' });
  state.autoArmed = state.autoCapture;
  try {
    await startStream();
  } catch (e) {
    console.error(e);
    const msg = e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow camera access for this site in your browser settings.'
      : e.name === 'NotFoundError' ? 'No camera was found on this device.' : 'The camera could not start.';
    setFeedback({ level: 'bad', text: msg });
    return;
  }
  try { state.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  getImageLandmarker().catch(() => {});
  getSegmenter();
  try { await getVideoLandmarker(); } catch { setFeedback({ level: 'bad', text: 'Face model failed to load' }); return; }
  state.running = true;
  requestAnimationFrame(loop);
}

async function startStream() {
  stopStream();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: state.facing }, width: { ideal: 1920 }, height: { ideal: 1920 } },
  });
  state.stream = stream;
  const settings = stream.getVideoTracks()[0]?.getSettings?.() || {};
  state.mirror = (settings.facingMode || state.facing) === 'user';
  el.video.classList.toggle('mirror', state.mirror);
  el.video.srcObject = stream;
  await new Promise((res) => { if (el.video.readyState >= 1) res(); else el.video.onloadedmetadata = res; });
  await el.video.play().catch(() => {});
  layoutStage();
}

function stopStream() {
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
}

function closeCamera() {
  state.running = false;
  stopStream();
  state.wakeLock?.release?.().catch(() => {});
  state.wakeLock = null;
  el.countdown.hidden = true;
}

function layoutStage() {
  const vw = el.video.videoWidth, vh = el.video.videoHeight;
  if (!vw || !vh) return;
  const box = el.stage.getBoundingClientRect();
  const scale = Math.min(box.width / vw, box.height / vh);
  const w = Math.round(vw * scale), h = Math.round(vh * scale);
  const left = Math.round((box.width - w) / 2), top = Math.round((box.height - h) / 2);
  for (const n of [el.video, el.overlay]) Object.assign(n.style, { width: `${w}px`, height: `${h}px`, left: `${left}px`, top: `${top}px` });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  el.overlay.width = Math.round(w * dpr); el.overlay.height = Math.round(h * dpr);
}
window.addEventListener('resize', layoutStage);

// Exponential smoothing so markers don't jitter
function smooth(prev, next, a = 0.45) {
  if (!prev || !prev.faces || !next.faces || next.faces !== prev.faces) return next;
  const mix = (p, n) => p + (n - p) * a;
  const out = { ...next };
  for (const k of ['crownY', 'chinY', 'eyeY', 'centerX', 'roll', 'yaw', 'pitch', 'headPx']) out[k] = mix(prev[k], next[k]);
  out.eyeA = { x: mix(prev.eyeA.x, next.eyeA.x), y: mix(prev.eyeA.y, next.eyeA.y) };
  out.eyeB = { x: mix(prev.eyeB.x, next.eyeB.x), y: mix(prev.eyeB.y, next.eyeB.y) };
  return out;
}

function loop(now) {
  if (!state.running) return;
  const v = el.video;
  const vw = v.videoWidth, vh = v.videoHeight;
  if (vw && vh && v.readyState >= 2 && now - state.lastDetect > 60 && !state.capturing) {
    state.lastDetect = now;
    try {
      let res = videoLandmarker.detectForVideo(v, now);
      let skip = false;
      if (!res.faceLandmarks?.length) {
        // Far-away faces: periodically retry on zoomed crops so we can say "move closer"
        if (imageLandmarker && now - state.lastFarScan > 400) {
          state.lastFarScan = now;
          res = detectAnyScale(imageLandmarker, v, vw, vh, (c) => (c === v ? res : imageLandmarker.detect(c)));
          if (res.faceLandmarks?.length) state.farHitAt = now;
        } else if (now - (state.farHitAt || 0) < 900) {
          skip = true; // keep the last far-face result between retries
        }
      }
      if (!skip) {
        const img = downsample(v, vw, vh, 360);
        state.metrics = smooth(state.metrics, measureFace(res, vw, vh, img));
        state.feedback = liveFeedback(state.metrics, state.spec, guideRect(vw, vh), state.mirror ? 'user' : 'environment');
        setFeedback(state.feedback);
        handleAuto(now);
      }
    } catch (e) { console.warn(e); }
  }
  if (el.overlay.width && vw) {
    drawOverlay(el.overlay, vw, vh, state.spec, { metrics: state.metrics, feedback: state.feedback, mirror: state.mirror, holdProgress: state.holdProgress });
  }
  requestAnimationFrame(loop);
}

const HOLD_MS = 1200;
function handleAuto(now) {
  const good = state.feedback?.level === 'good';
  el.btnShutter.classList.toggle('ready', good);
  if (!good) { state.goodSince = 0; state.holdProgress = 0; return; }
  if (!state.goodSince) state.goodSince = now;
  if (state.autoCapture && state.autoArmed && !state.capturing && el.countdown.hidden) {
    state.holdProgress = (now - state.goodSince) / HOLD_MS;
    if (state.holdProgress >= 1) { state.autoArmed = false; state.holdProgress = 0; capture(); }
  } else state.holdProgress = 0;
}

function setFeedback(f) {
  if (!f) return;
  if (el.feedback.textContent !== f.text) el.feedback.textContent = f.text;
  el.feedback.className = `feedback ${f.level}`;
}

let toastTimer;
function toast(msg, ms = 4500) {
  el.camToast.textContent = msg; el.camToast.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.camToast.hidden = true; }, ms);
}

async function shutterPressed() {
  if (state.capturing || !el.countdown.hidden) return;
  if (!state.timer) return capture();
  state.autoArmed = false;
  el.countdown.hidden = false;
  for (let i = 3; i > 0; i--) {
    el.countdown.textContent = String(i);
    await new Promise((r) => setTimeout(r, 1000));
    if (!state.running) { el.countdown.hidden = true; return; }
  }
  el.countdown.hidden = true;
  capture();
}

async function capture() {
  const v = el.video;
  if (!v.videoWidth || state.capturing) return;
  state.capturing = true;
  const c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0);
  el.stage.classList.remove('flash'); void el.stage.offsetWidth; el.stage.classList.add('flash');
  try {
    const ok = await processStill(c, 'camera');
    if (ok) closeCamera();
  } finally {
    state.capturing = false;
  }
}

// ---------- Processing a still (capture or upload) ----------
async function processStill(canvas, source) {
  busy('Checking photo…');
  const fail = (msg) => {
    busy(false);
    if (source === 'camera') { toast(msg); state.autoArmed = state.autoCapture; }
    else { show(el.home); el.modelStatus.textContent = msg; }
    return false;
  };
  let lm;
  try { lm = await getImageLandmarker(); } catch { return fail('The face model did not load. Reload the app and try again.'); }
  const W = canvas.width, H = canvas.height;
  const res = detectAnyScale(lm, canvas, W, H);
  const img = downsample(canvas, W, H, 640);
  const m = measureFace(res, W, H, img);
  if (!m.faces) return fail('No face found. Make sure the whole face is visible and well lit.');
  // Refine the top of the head with segmentation when the model is available
  const seg = await getSegmenter();
  if (seg) {
    try {
      const c = crownFromSegmentation(seg, canvas, W, H, m);
      if (c) { m.crownY = c.y; m.crownMethod = c.method; m.headPx = m.chinY - m.crownY; }
    } catch (e) { console.warn('Segmentation failed', e); }
  }
  const spec = state.spec;
  const solve = solveCrop(m, spec, W, H);
  if (!solve.ok) return fail(solve.message);

  const outPx = Math.max(spec.digital.minPx, Math.min(spec.digital.maxPx, Math.round(solve.crop.size)));
  const photo = renderCrop(canvas, solve.crop, outPx);
  const checks = runChecks(m, solve, spec, photo, solve.crop.size);
  if (m.faces > 1) checks.unshift({ id: 'faces', label: 'One person only', status: 'fail', detail: 'More than one face was found in the photo' });
  state.result = { photo, solve, checks, source, crownMethod: m.crownMethod };
  busy(false);
  showReview();
  return true;
}

// ---------- Review ----------
function showReview() {
  const { photo, solve, checks } = state.result;
  const spec = state.spec;
  el.result.width = el.result.height = photo.width;
  el.result.getContext('2d').drawImage(photo, 0, 0);
  el.measure.width = el.measure.height = photo.width;
  drawMeasurements(el.measure, spec, solve);
  el.measure.hidden = !el.showMeasure.checked;
  el.reviewSpec.textContent = `${spec.flag} ${spec.photo.label.split(' (')[0]}`;

  el.checks.replaceChildren();
  const glyph = { pass: '✓', warn: '!', fail: '✕' };
  for (const c of checks) {
    const li = document.createElement('li'); li.className = c.status;
    const mark = document.createElement('span'); mark.className = 'mark'; mark.textContent = glyph[c.status];
    mark.setAttribute('aria-label', c.status);
    const body = document.createElement('div');
    const b = document.createElement('b'); b.textContent = c.label;
    const d = document.createElement('span'); d.className = 'detail'; d.textContent = c.detail;
    body.append(b, d); li.append(mark, body); el.checks.append(li);
  }
  const fails = checks.filter((c) => c.status === 'fail').length;
  const warns = checks.filter((c) => c.status === 'warn').length;
  el.summary.className = `pill ${fails ? 'fail' : warns ? 'warn' : 'pass'}`;
  el.summary.textContent = fails ? `${fails} to fix` : warns ? `${warns} to review` : 'All passed';

  el.manual.replaceChildren();
  spec.manualChecks.forEach((text, i) => {
    const li = document.createElement('li');
    const label = document.createElement('label');
    const input = document.createElement('input'); input.type = 'checkbox'; input.id = `manual-${i}`;
    const span = document.createElement('span'); span.textContent = text;
    label.append(input, span); li.append(label); el.manual.append(li);
  });

  el.btnSaveDigital.textContent = `Save digital photo (${Math.max(spec.digital.minPx, Math.min(spec.digital.maxPx, photo.width))} px)`;
  el.saveStatus.textContent = '';
  show(el.review);
}

async function save(kind) {
  const { photo } = state.result;
  const spec = state.spec;
  el.saveStatus.textContent = 'Preparing file…';
  try {
    let blob, name;
    if (kind === 'digital') {
      const d = await digitalPhoto(photo, spec);
      blob = d.blob; name = `${spec.id}-passport-photo-${d.size}px.jpg`;
    } else {
      const s = await printSheet(photo, spec);
      blob = s.blob; name = `${spec.id}-passport-photo-4x6-print.jpg`;
    }
    const r = await saveBlob(blob, name);
    el.saveStatus.textContent = r === 'cancelled' ? '' : r === 'shared' ? 'Saved.' : `Downloaded ${name}`;
  } catch (e) {
    console.error(e);
    el.saveStatus.textContent = 'Saving failed. Try again.';
  }
}

function busy(textOrFalse) {
  if (textOrFalse === false) { el.busy.hidden = true; return; }
  el.busyText.textContent = textOrFalse; el.busy.hidden = false;
}

// ---------- Wire up ----------
el.btnClose.addEventListener('click', () => { closeCamera(); show(el.home); });
el.btnFlip.addEventListener('click', async () => {
  state.facing = state.facing === 'user' ? 'environment' : 'user';
  state.metrics = null;
  try { await startStream(); } catch (e) { setFeedback({ level: 'bad', text: 'Could not switch camera' }); }
});
el.btnShutter.addEventListener('click', shutterPressed);
el.btnTimer.addEventListener('click', () => { state.timer = !state.timer; el.btnTimer.setAttribute('aria-pressed', String(state.timer)); });
el.btnAuto.addEventListener('click', () => {
  state.autoCapture = !state.autoCapture; state.autoArmed = state.autoCapture;
  el.btnAuto.setAttribute('aria-pressed', String(state.autoCapture));
});
el.btnRetake.addEventListener('click', () => { if (state.result?.source === 'upload') show(el.home); else openCamera(); });
el.showMeasure.addEventListener('change', () => { el.measure.hidden = !el.showMeasure.checked; });
el.btnSaveDigital.addEventListener('click', () => save('digital'));
el.btnSaveSheet.addEventListener('click', () => save('sheet'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.running) { closeCamera(); show(el.home); }
});

initHome();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW registration failed', e));
}

// Exposed for automated tests
window.__ppa = { state, processStill };
