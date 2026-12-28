// Face measurement, auto-crop solving and photo compliance checks.
// All coordinates are source-image pixels unless noted.

import { specGeometry } from './specs.js';

// MediaPipe FaceLandmarker indices
const L = {
  forehead: 10, chin: 152, noseTip: 1,
  faceLeft: 234, faceRight: 454,
  irisA: 468, irisB: 473,
  eyeOuterA: 33, eyeOuterB: 263,
};

const deg = (r) => (r * 180) / Math.PI;

// Reusable small canvas for pixel sampling
let sampleCanvas, sampleCtx;
function getSampler(w, h) {
  if (!sampleCanvas) {
    sampleCanvas = document.createElement('canvas');
    sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (sampleCanvas.width !== w || sampleCanvas.height !== h) {
    sampleCanvas.width = w; sampleCanvas.height = h;
  }
  return sampleCtx;
}

// Draw the source into a downscaled canvas and return pixel access helpers
export function downsample(source, srcW, srcH, maxW = 480) {
  const scale = Math.min(1, maxW / srcW);
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const ctx = getSampler(w, h);
  ctx.drawImage(source, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  return { data, w, h, scale };
}

function px(img, x, y) {
  const xi = Math.max(0, Math.min(img.w - 1, Math.round(x)));
  const yi = Math.max(0, Math.min(img.h - 1, Math.round(y)));
  const i = (yi * img.w + xi) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

const luma = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;

// Mean / spread of a rectangle (in downsampled coords)
function regionStats(img, x0, y0, x1, y1, step = 2) {
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(img.w, Math.ceil(x1)); y1 = Math.min(img.h, Math.ceil(y1));
  let n = 0, sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0, ssat = 0;
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      const i = (y * img.w + x) * 4;
      const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      sr += r; sg += g; sb += b; sl += l; sl2 += l * l;
      ssat += Math.max(r, g, b) - Math.min(r, g, b);
      n++;
    }
  }
  if (!n) return null;
  const mean = sl / n;
  return {
    n, rgb: [sr / n, sg / n, sb / n], luma: mean,
    std: Math.sqrt(Math.max(0, sl2 / n - mean * mean)), sat: ssat / n,
  };
}

const colorDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Find the top of the hair by scanning upward from the forehead landmark
// until pixels match the background. Falls back to a proportional estimate.
function estimateCrown(img, m) {
  const s = img.scale;
  const faceH = m.chinY - m.foreheadY;
  const faceW = m.faceRightX - m.faceLeftX;
  // When unsure, guess high: a head that comes out slightly small is still
  // inside the spec, while one that comes out too big gets its hair cut off.
  const fallback = m.foreheadY - FALLBACK_CROWN * faceH;

  // Background reference: a patch on each side of the head. Each side is kept
  // separately, so a wall lit unevenly from one side still works.
  const pad = faceW * 0.75;
  const bgY0 = (m.foreheadY - faceH * 0.6) * s, bgY1 = (m.foreheadY) * s;
  const left = regionStats(img, (m.faceLeftX - pad - faceW * 0.25) * s, bgY0, (m.faceLeftX - pad) * s, bgY1);
  const right = regionStats(img, (m.faceRightX + pad) * s, bgY0, (m.faceRightX + pad + faceW * 0.25) * s, bgY1);
  const refs = [left, right].filter((p) => p && p.n > 8 && p.std <= 22).map((p) => p.rgb);
  if (!refs.length) return { y: fallback, method: 'estimate' }; // busy background, can't trust a scan
  const isBg = (c) => refs.some((r) => colorDist(c, r) <= 38);

  const minY = Math.max(0, (m.foreheadY - faceH * 1.0) * s);
  const startY = m.foreheadY * s;
  const gapNeeded = Math.max(3, faceH * s * 0.04);
  let crown = Infinity;
  for (const f of [-0.25, -0.12, 0, 0.12, 0.25]) {
    const x = (m.centerX + f * faceW) * s;
    let lastHair = startY, gap = 0;
    for (let y = startY; y >= minY; y--) {
      if (!isBg(px(img, x, y))) { lastHair = y; gap = 0; }
      else if (++gap >= gapNeeded) break;
    }
    crown = Math.min(crown, lastHair);
  }
  let y = crown / s;
  // Sanity clamp to plausible head proportions
  const lo = m.foreheadY - 0.95 * faceH, hi = m.foreheadY - 0.06 * faceH;
  if (y < lo || y > hi) return { y: fallback, method: 'estimate' };
  return { y, method: 'scan' };
}

const FALLBACK_CROWN = 0.45;

// Most accurate: a hair/skin segmentation of the area around the head.
// Returns the top of the head in source pixels, or null if it can't tell.
let segCanvas;
export function crownFromSegmentation(segmenter, source, W, H, m) {
  const faceH = m.chinY - m.foreheadY;
  const faceW = m.faceRightX - m.faceLeftX;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const x0 = clamp(m.faceLeftX - 0.6 * faceW, 0, W), x1 = clamp(m.faceRightX + 0.6 * faceW, 0, W);
  const y0 = clamp(m.foreheadY - 1.2 * faceH, 0, H), y1 = clamp(m.chinY + 0.2 * faceH, 0, H);
  const bw = x1 - x0, bh = y1 - y0;
  if (bw < 8 || bh < 8) return null;
  const scale = Math.min(1, 512 / Math.max(bw, bh));
  segCanvas ||= document.createElement('canvas');
  segCanvas.width = Math.round(bw * scale); segCanvas.height = Math.round(bh * scale);
  segCanvas.getContext('2d').drawImage(source, x0, y0, bw, bh, 0, 0, segCanvas.width, segCanvas.height);

  const res = segmenter.segment(segCanvas);
  try {
    const mask = res.categoryMask;
    if (!mask) return null;
    const cats = mask.getAsUint8Array();
    const mw = mask.width, mh = mask.height;
    const labels = segmenter.getLabels().map((l) => l.toLowerCase());
    // Count hair, skin and accessories (e.g. a religious head covering) as head
    const head = new Set(labels.map((l, i) => (/hair|skin|other/.test(l) ? i : -1)).filter((i) => i >= 0));
    if (!head.size) return null;

    // Look only across the middle of the head, ignoring stray strands
    const cx = ((m.centerX - x0) / bw) * mw;
    const half = ((faceW * 0.38) / bw) * mw;
    const c0 = Math.max(0, Math.floor(cx - half)), c1 = Math.min(mw, Math.ceil(cx + half));
    const need = Math.max(2, (c1 - c0) * 0.06);
    const rowHas = (r) => { let n = 0; for (let c = c0; c < c1; c++) if (head.has(cats[r * mw + c])) n++; return n >= need; };
    let top = -1;
    for (let r = 0; r < mh - 2; r++) {
      if (rowHas(r) && rowHas(r + 1) && rowHas(r + 2)) { top = r; break; }
    }
    if (top < 0) return null;
    const touchesEdge = top === 0 && y0 === 0;
    const y = y0 + (top / mh) * bh;
    if (y > m.foreheadY - 0.04 * faceH) return null; // implausible: below the forehead
    return { y, method: 'segment', touchesEdge };
  } finally {
    res.close?.();
  }
}

// The face detector is short-range and misses faces that are small in the
// frame. Try the full image first, then zoomed crops, mapping landmarks back.
let cropCanvas;
export function detectAnyScale(landmarker, source, W, H, detectFn = (c) => landmarker.detect(c)) {
  const full = detectFn(source);
  if (full?.faceLandmarks?.length) return full;
  cropCanvas ||= document.createElement('canvas');
  const crops = [];
  for (const f of [0.6, 0.4]) {
    const cw = W * f, ch = H * f;
    const xs = f === 0.6 ? [0.5] : [0.25, 0.5, 0.75];
    const ys = f === 0.6 ? [0.4, 0.55] : [0.3, 0.5, 0.7];
    for (const yc of ys) for (const xc of xs) {
      crops.push({ x: Math.max(0, Math.min(W - cw, W * xc - cw / 2)), y: Math.max(0, Math.min(H - ch, H * yc - ch / 2)), w: cw, h: ch });
    }
  }
  for (const c of crops) {
    const scale = Math.min(1, 1024 / c.w);
    cropCanvas.width = Math.round(c.w * scale); cropCanvas.height = Math.round(c.h * scale);
    cropCanvas.getContext('2d').drawImage(source, c.x, c.y, c.w, c.h, 0, 0, cropCanvas.width, cropCanvas.height);
    const r = detectFn(cropCanvas);
    if (r?.faceLandmarks?.length) {
      r.faceLandmarks = r.faceLandmarks.map((lm) => lm.map((p) => ({
        x: (c.x + p.x * c.w) / W, y: (c.y + p.y * c.h) / H, z: (p.z * c.w) / W,
      })));
      return r;
    }
  }
  return full;
}

// Turn a FaceLandmarker result into head measurements
export function measureFace(result, srcW, srcH, img) {
  const faces = result?.faceLandmarks || [];
  if (!faces.length) return { faces: 0 };
  // Use the largest face
  let best = 0, bestArea = -1;
  faces.forEach((lm, i) => {
    const a = Math.abs((lm[L.faceRight].x - lm[L.faceLeft].x) * (lm[L.chin].y - lm[L.forehead].y));
    if (a > bestArea) { bestArea = a; best = i; }
  });
  const lm = faces[best];
  const P = (i) => ({ x: lm[i].x * srcW, y: lm[i].y * srcH, z: lm[i].z * srcW });

  const fh = P(L.forehead), ch = P(L.chin), nose = P(L.noseTip);
  const fl = P(L.faceLeft), fr = P(L.faceRight);
  const ia = P(L.irisA), ib = P(L.irisB);

  let minX = Infinity, maxX = -Infinity;
  for (const p of lm) { minX = Math.min(minX, p.x * srcW); maxX = Math.max(maxX, p.x * srcW); }

  const m = {
    faces: faces.length,
    landmarks: lm,
    foreheadY: fh.y, chinY: ch.y,
    eyeY: (ia.y + ib.y) / 2, eyeX: (ia.x + ib.x) / 2,
    eyeA: ia, eyeB: ib,
    faceLeftX: Math.min(fl.x, fr.x, minX), faceRightX: Math.max(fl.x, fr.x, maxX),
    noseX: nose.x,
  };
  m.centerX = (m.eyeX + (fl.x + fr.x) / 2) / 2;

  // Pose (degrees). Roll from the eye line, yaw from the cheek-to-cheek depth,
  // pitch from the forehead-to-chin depth.
  const a = ia.x < ib.x ? ia : ib, b = ia.x < ib.x ? ib : ia;
  m.roll = deg(Math.atan2(b.y - a.y, b.x - a.x));
  const lft = fl.x < fr.x ? fl : fr, rgt = fl.x < fr.x ? fr : fl;
  m.yaw = deg(Math.atan2(rgt.z - lft.z, rgt.x - lft.x));
  m.pitch = deg(Math.atan2(ch.z - fh.z, ch.y - fh.y));

  // Expression from blendshapes
  const bs = {};
  for (const c of result.faceBlendshapes?.[best]?.categories || []) bs[c.categoryName] = c.score;
  m.blink = Math.max(bs.eyeBlinkLeft || 0, bs.eyeBlinkRight || 0);
  m.jawOpen = bs.jawOpen || 0;
  m.smile = Math.max(bs.mouthSmileLeft || 0, bs.mouthSmileRight || 0);

  if (img) {
    const c = estimateCrown(img, m);
    m.crownY = c.y; m.crownMethod = c.method;
  } else {
    m.crownY = m.foreheadY - FALLBACK_CROWN * (m.chinY - m.foreheadY); m.crownMethod = 'estimate';
  }
  m.headPx = m.chinY - m.crownY;
  return m;
}

// Solve the crop square that puts the head and eyes inside the spec.
// Prefers the spec's target head size and eye height.
export function solveCrop(m, spec, srcW, srcH) {
  const g = specGeometry(spec);
  const eyeFromCrown = (m.eyeY - m.crownY) / m.headPx; // 0..1 within head
  let best = null;
  const headSteps = [];
  for (let h = g.headTarget; h >= g.headMin + 0.005; h -= 0.01) headSteps.push(h);
  for (let h = g.headTarget + 0.01; h <= g.headMax - 0.005; h += 0.01) headSteps.push(h);
  for (const hf of headSteps) {
    for (let k = 0; k <= 20; k++) {
      const ef = g.eyeTopMin + 0.005 + (g.eyeTopMax - g.eyeTopMin - 0.01) * (k / 20);
      const crownF = ef - eyeFromCrown * hf;
      const chinF = crownF + hf;
      if (crownF < 0.03 || chinF > 0.97) continue;
      const cost = Math.abs(hf - g.headTarget) * 2 + Math.abs(ef - g.eyeTarget);
      if (!best || cost < best.cost) best = { hf, ef, crownF, chinF, cost };
    }
  }
  if (!best) return { ok: false, reason: 'proportions', message: 'Could not fit the head and eye line inside the spec. Check that the top of the head is visible.' };

  const S = m.headPx / best.hf;
  const top = m.crownY - best.crownF * S;
  const left = m.centerX - S / 2;
  const crop = { x: left, y: top, size: S };
  const fr = { headFrac: best.hf, eyeFrac: best.ef, crownFrac: best.crownF, chinFrac: best.chinF };

  const tol = S * 0.005;
  const out = [];
  if (top < -tol) out.push('top');
  if (top + S > srcH + tol) out.push('bottom');
  if (left < -tol) out.push('left');
  if (left + S > srcW + tol) out.push('right');
  if (out.length) {
    return { ok: false, reason: 'bounds', edges: out, crop, ...fr,
      message: 'Not enough room around the head. Step back or zoom out so the shoulders and space above the hair are in view.' };
  }
  return { ok: true, crop, ...fr };
}

// Render the crop to an output canvas at the given pixel size
export function renderCrop(source, crop, sizePx) {
  const c = document.createElement('canvas');
  c.width = c.height = sizePx;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, crop.x, crop.y, crop.size, crop.size, 0, 0, sizePx, sizePx);
  return c;
}

// Laplacian variance on a grayscale region: a simple sharpness score
function sharpness(img, x0, y0, x1, y1) {
  x0 = Math.max(1, Math.floor(x0)); y0 = Math.max(1, Math.floor(y0));
  x1 = Math.min(img.w - 1, Math.floor(x1)); y1 = Math.min(img.h - 1, Math.floor(y1));
  const g = (x, y) => { const i = (y * img.w + x) * 4; return 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]; };
  let n = 0, s = 0, s2 = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const v = 4 * g(x, y) - g(x - 1, y) - g(x + 1, y) - g(x, y - 1) - g(x, y + 1);
    s += v; s2 += v * v; n++;
  }
  if (!n) return 0;
  const mu = s / n;
  return s2 / n - mu * mu;
}

// Run every automatic check. `m` and `solve` are from the full-res source.
export function runChecks(m, solve, spec, outCanvas, srcPx) {
  const checks = [];
  const add = (id, label, status, detail) => checks.push({ id, label, status, detail });
  const H = spec.photo.heightMm;
  const mmFmt = (mm) => `${mm.toFixed(1)} mm`;

  // Geometry
  const headMm = solve.headFrac * H;
  const eyeMm = (1 - solve.eyeFrac) * H;
  add('head', 'Head height', headMm >= spec.head.minMm && headMm <= spec.head.maxMm ? 'pass' : 'fail',
    `${mmFmt(headMm)} (spec ${spec.head.label})${m.crownMethod === 'estimate' ? '. Top of hair was estimated, so check it' : ''}`);
  add('eyes', 'Eye height', eyeMm >= spec.eyes.fromBottomMinMm && eyeMm <= spec.eyes.fromBottomMaxMm ? 'pass' : 'fail',
    `${mmFmt(eyeMm)} from bottom (spec ${spec.eyes.label})`);

  // Resolution
  const px = Math.floor(srcPx);
  add('resolution', 'Resolution', px >= spec.digital.minPx ? 'pass' : 'warn',
    px >= spec.digital.minPx ? `${px} px of real detail across the photo` : `Only ${px} px across the photo. Move closer or use the rear camera for a sharper result`);

  // Pose
  const r = spec.rules;
  const poseIssues = [];
  if (Math.abs(m.roll) > r.maxRollDeg) poseIssues.push(`head tilted ${Math.abs(m.roll).toFixed(0)}°`);
  if (Math.abs(m.yaw) > r.maxYawDeg) poseIssues.push(`turned ${Math.abs(m.yaw).toFixed(0)}° to the side`);
  if (Math.abs(m.pitch) > r.maxPitchDeg) poseIssues.push(`chin ${m.pitch > 0 ? 'down' : 'up'} ${Math.abs(m.pitch).toFixed(0)}°`);
  add('pose', 'Facing the camera', poseIssues.length ? 'warn' : 'pass', poseIssues.length ? poseIssues.join(', ') : 'Head straight and level');

  // Expression
  const expr = [];
  if (m.blink > 0.5) expr.push('eyes look closed');
  if (m.jawOpen > 0.3) expr.push('mouth open');
  add('expression', 'Eyes open, neutral expression', expr.length ? 'warn' : 'pass', expr.length ? expr.join(', ') : 'Both eyes open, mouth closed');

  // Pixel checks on the finished crop
  const img = downsample(outCanvas, outCanvas.width, outCanvas.height, 400);
  const W = img.w;
  const k = W / outCanvas.width;
  const scaleToOut = outCanvas.width / solve.crop.size;
  const toOut = (x, y) => [(x - solve.crop.x) * scaleToOut * k, (y - solve.crop.y) * scaleToOut * k];

  // Background: top corners plus strips beside the head
  const [fl] = toOut(m.faceLeftX, 0), [fr] = toOut(m.faceRightX, 0);
  const [, crownY] = toOut(0, m.crownY);
  const regions = [
    regionStats(img, 0, 0, W * 0.18, Math.max(W * 0.1, crownY * 0.9)),
    regionStats(img, W * 0.82, 0, W, Math.max(W * 0.1, crownY * 0.9)),
    regionStats(img, 0, W * 0.2, Math.max(2, fl - W * 0.1), W * 0.45),
    regionStats(img, Math.min(W - 2, fr + W * 0.1), W * 0.2, W, W * 0.45),
  ].filter((s) => s && s.n > 10);
  if (regions.length) {
    const lum = regions.reduce((a, s) => a + s.luma, 0) / regions.length;
    const sat = Math.max(...regions.map((s) => s.sat));
    const std = Math.max(...regions.map((s) => s.std));
    const spread = Math.max(...regions.map((s) => s.luma)) - Math.min(...regions.map((s) => s.luma));
    let status = 'pass', detail = 'Plain and light';
    if (lum < 150 || sat > 45) { status = 'fail'; detail = 'Background is not white. Stand in front of a plain white wall or sheet'; }
    else if (lum < 195 || sat > 25 || std > 18 || spread > 35) {
      status = 'warn';
      detail = std > 18 || spread > 35 ? 'Background has shadows or texture. Move away from the wall and light it evenly' : 'Background looks grey or tinted. Add light or use a whiter backdrop';
    }
    add('background', 'White background', status, detail);
  }

  // Face lighting and exposure
  const [fx0, fy0] = toOut(m.faceLeftX, m.eyeY);
  const [fx1, fy1] = toOut(m.faceRightX, m.chinY);
  const fw = fx1 - fx0;
  const leftHalf = regionStats(img, fx0 + fw * 0.12, fy0, fx0 + fw * 0.42, fy1 - (fy1 - fy0) * 0.25, 1);
  const rightHalf = regionStats(img, fx0 + fw * 0.58, fy0, fx1 - fw * 0.12, fy1 - (fy1 - fy0) * 0.25, 1);
  if (leftHalf && rightHalf) {
    const faceL = (leftHalf.luma + rightHalf.luma) / 2;
    const diff = Math.abs(leftHalf.luma - rightHalf.luma) / Math.max(1, faceL);
    add('lighting', 'Even lighting', diff > 0.22 ? 'warn' : 'pass',
      diff > 0.22 ? 'One side of the face is darker. Face a window or add light from the darker side' : 'No strong shadows on the face');
    add('exposure', 'Exposure', faceL < 70 ? 'warn' : faceL > 230 ? 'warn' : 'pass',
      faceL < 70 ? 'Face is too dark. Add light in front of the person' : faceL > 230 ? 'Face is washed out. Reduce direct light' : 'Face is well exposed');
  }

  // Sharpness on the face region
  const sharp = sharpness(img, fx0, fy0 - (fy1 - fy0) * 0.6, fx1, fy1);
  add('sharpness', 'In focus', sharp < 25 ? 'warn' : 'pass', sharp < 25 ? 'Photo may be blurry. Hold the phone steady and tap to focus' : 'Sharp enough');

  return checks;
}

// Live framing feedback for the viewfinder.
// `guide` is the on-screen square in source pixels: {x, y, size}
export function liveFeedback(m, spec, guide, facing) {
  if (!m || !m.faces) return { level: 'idle', text: 'Point the camera at the person’s face' };
  if (m.faces > 1) return { level: 'bad', text: 'Only one person should be in the frame' };
  const g = specGeometry(spec);
  const headFrac = m.headPx / guide.size;
  const eyeFrac = (m.eyeY - guide.y) / guide.size;
  const cx = (m.centerX - guide.x) / guide.size - 0.5;
  const front = facing === 'user';

  // Distance
  if (headFrac < g.headMin * 0.92) return { level: 'bad', text: front ? 'Bring the phone closer' : 'Move closer' };
  if (headFrac > g.headMax * 1.04) return { level: 'bad', text: front ? 'Hold the phone farther away' : 'Move back' };
  // Horizontal (screen space; front camera preview is mirrored)
  const screenDx = front ? -cx : cx;
  if (Math.abs(cx) > 0.06) {
    if (front) return { level: 'warn', text: `Move a little to your ${screenDx < 0 ? 'right' : 'left'}` };
    return { level: 'warn', text: `Aim the camera a little ${screenDx < 0 ? 'left' : 'right'}` };
  }
  // Vertical
  const eyeMid = (g.eyeTopMin + g.eyeTopMax) / 2;
  if (eyeFrac < g.eyeTopMin - 0.04 || eyeFrac > g.eyeTopMax + 0.04) {
    const high = eyeFrac < eyeMid;
    if (front) return { level: 'warn', text: high ? 'Raise the phone slightly' : 'Lower the phone slightly' };
    return { level: 'warn', text: high ? 'Tilt the camera up slightly' : 'Tilt the camera down slightly' };
  }
  const r = spec.rules;
  if (Math.abs(m.roll) > r.maxRollDeg) return { level: 'warn', text: 'Straighten the head. It’s tilted' };
  if (Math.abs(m.yaw) > r.maxYawDeg) return { level: 'warn', text: 'Face the camera straight on' };
  if (Math.abs(m.pitch) > r.maxPitchDeg) return { level: 'warn', text: m.pitch > 0 ? 'Lift the chin a little' : 'Lower the chin a little' };
  if (m.blink > 0.5) return { level: 'warn', text: 'Keep both eyes open' };
  if (m.jawOpen > 0.3) return { level: 'warn', text: 'Close the mouth. Neutral expression' };
  return { level: 'good', text: 'Looks good. Hold still' };
}
