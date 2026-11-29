// Draws the framing guide and live markers over the camera preview.
// Everything is computed in video pixel space and scaled to the canvas.

import { specGeometry } from './specs.js';

const COLORS = {
  good: '#3ddc84',
  warn: '#ffb020',
  bad: '#ff5a5a',
  idle: 'rgba(255,255,255,0.9)',
  guide: 'rgba(255,255,255,0.92)',
  faint: 'rgba(255,255,255,0.35)',
  band: 'rgba(120,190,255,0.20)',
  bandLine: 'rgba(150,205,255,0.85)',
  ring: 'rgba(255,255,255,0.16)',
};

// The on-screen guide square, in video pixels
export function guideRect(vw, vh) {
  const size = Math.min(vw, vh) * (vw < vh ? 0.9 : 0.78);
  return { x: (vw - size) / 2, y: (vh - size) / 2 - (vw < vh ? vh * 0.03 : 0), size };
}

export function drawOverlay(canvas, vw, vh, spec, state) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const k = W / vw; // video px -> canvas px
  ctx.clearRect(0, 0, W, H);
  if (!vw || !vh) return;

  const g = specGeometry(spec);
  const r = guideRect(vw, vh);
  const X = r.x * k, Y = r.y * k, S = r.size * k;
  const level = state?.feedback?.level || 'idle';
  const accent = COLORS[level];
  const lw = Math.max(1.5, S / 260);

  // Dim everything outside the photo area
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.rect(X, Y, S, S);
  ctx.fill('evenodd');
  ctx.restore();

  // Photo border
  ctx.strokeStyle = level === 'good' ? accent : COLORS.guide;
  ctx.lineWidth = lw * (level === 'good' ? 2 : 1.2);
  ctx.strokeRect(X, Y, S, S);

  // Centre line
  ctx.setLineDash([lw * 3, lw * 4]);
  ctx.strokeStyle = COLORS.faint;
  ctx.lineWidth = lw;
  ctx.beginPath(); ctx.moveTo(X + S / 2, Y); ctx.lineTo(X + S / 2, Y + S); ctx.stroke();
  ctx.setLineDash([]);

  // Eye band
  const eyeTop = Y + g.eyeTopMin * S, eyeBot = Y + g.eyeTopMax * S;
  ctx.fillStyle = COLORS.band;
  ctx.fillRect(X, eyeTop, S, eyeBot - eyeTop);
  ctx.strokeStyle = COLORS.bandLine;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.moveTo(X, eyeTop); ctx.lineTo(X + S, eyeTop);
  ctx.moveTo(X, eyeBot); ctx.lineTo(X + S, eyeBot);
  ctx.stroke();

  // Head-size ring: the outline of the head should fall between these ovals
  const cx = X + S / 2, cy = Y + g.eyeTarget * S;
  const oval = (hf) => { const h = hf * S; ctx.ellipse(cx, cy, h * 0.37, h / 2, 0, 0, Math.PI * 2); };
  ctx.fillStyle = COLORS.ring;
  ctx.beginPath(); oval(g.headMax); oval(g.headMin); ctx.fill('evenodd');
  ctx.strokeStyle = COLORS.faint; ctx.lineWidth = lw;
  ctx.beginPath(); oval(g.headMax); ctx.stroke();
  ctx.beginPath(); oval(g.headMin); ctx.stroke();
  ctx.setLineDash([lw * 4, lw * 3]);
  ctx.strokeStyle = COLORS.guide;
  ctx.beginPath(); oval(g.headTarget); ctx.stroke();
  ctx.setLineDash([]);

  // Inch ruler on the left edge (1/8 in ticks)
  const inches = spec.photo.heightMm / 25.4;
  const ticks = Math.round(inches * 8);
  ctx.strokeStyle = COLORS.guide; ctx.fillStyle = COLORS.guide;
  ctx.lineWidth = Math.max(1, lw * 0.8);
  const fs = Math.max(10, S / 34);
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= ticks; i++) {
    const y = Y + S - (i / ticks) * S;
    const len = i % 8 === 0 ? S * 0.05 : i % 4 === 0 ? S * 0.035 : S * 0.018;
    ctx.beginPath(); ctx.moveTo(X, y); ctx.lineTo(X + len, y); ctx.stroke();
    if (i % 8 === 0 && i > 0 && i < ticks) ctx.fillText(`${i / 8}″`, X + len + fs * 0.3, y);
  }

  // Labels for the guide
  ctx.textAlign = 'right';
  ctx.fillStyle = COLORS.bandLine;
  ctx.fillText('EYES', X + S - fs * 0.5, (eyeTop + eyeBot) / 2);
  ctx.textAlign = 'left';

  // Live markers from face detection
  const m = state?.metrics;
  if (m && m.faces) {
    const sx = (x) => (state.mirror ? vw - x : x) * k;
    const line = (y, label) => {
      const yy = y * k;
      ctx.strokeStyle = accent; ctx.lineWidth = lw * 1.6;
      ctx.beginPath(); ctx.moveTo(X + S * 0.22, yy); ctx.lineTo(X + S * 0.78, yy); ctx.stroke();
      ctx.fillStyle = accent;
      ctx.fillText(label, X + S * 0.8, yy);
    };
    line(m.crownY, 'TOP');
    line(m.chinY, 'CHIN');
    // Eye dots
    ctx.fillStyle = accent;
    for (const e of [m.eyeA, m.eyeB]) {
      ctx.beginPath(); ctx.arc(sx(e.x), e.y * k, Math.max(3, lw * 2.2), 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = accent; ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(sx(m.eyeA.x), m.eyeA.y * k); ctx.lineTo(sx(m.eyeB.x), m.eyeB.y * k); ctx.stroke();
  }

  // Hold-still progress for auto capture
  if (state?.holdProgress > 0) {
    ctx.strokeStyle = COLORS.good; ctx.lineWidth = lw * 3;
    ctx.beginPath();
    ctx.moveTo(X, Y + S + lw * 4);
    ctx.lineTo(X + S * Math.min(1, state.holdProgress), Y + S + lw * 4);
    ctx.stroke();
  }
}

// Measurement overlay on the finished photo (review screen)
export function drawMeasurements(canvas, spec, solve) {
  const ctx = canvas.getContext('2d');
  const S = canvas.width;
  const g = specGeometry(spec);
  const H = spec.photo.heightMm;
  ctx.clearRect(0, 0, S, S);
  const lw = Math.max(1.5, S / 300);
  const fs = Math.max(11, S / 30);
  ctx.font = `600 ${fs}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';

  // Allowed eye band
  ctx.fillStyle = 'rgba(40,140,255,0.18)';
  ctx.fillRect(0, g.eyeTopMin * S, S, (g.eyeTopMax - g.eyeTopMin) * S);

  const hl = (frac, color, label) => {
    const y = frac * S;
    ctx.strokeStyle = color; ctx.lineWidth = lw;
    ctx.setLineDash([lw * 4, lw * 3]);
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(S, y); ctx.stroke();
    ctx.setLineDash([]);
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(S - tw - fs * 1.2, y - fs * 0.75, tw + fs * 0.9, fs * 1.5);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, S - tw - fs * 0.75, y);
  };
  hl(solve.crownFrac, '#3ddc84', 'Top of head');
  hl(solve.chinFrac, '#3ddc84', 'Chin');
  hl(solve.eyeFrac, '#5fb0ff', `Eyes ${((1 - solve.eyeFrac) * H).toFixed(1)} mm`);

  // Head height bracket
  const x = S * 0.07;
  ctx.strokeStyle = '#3ddc84'; ctx.lineWidth = lw * 1.5;
  ctx.beginPath();
  ctx.moveTo(x - fs * 0.4, solve.crownFrac * S); ctx.lineTo(x + fs * 0.4, solve.crownFrac * S);
  ctx.moveTo(x, solve.crownFrac * S); ctx.lineTo(x, solve.chinFrac * S);
  ctx.moveTo(x - fs * 0.4, solve.chinFrac * S); ctx.lineTo(x + fs * 0.4, solve.chinFrac * S);
  ctx.stroke();
  const label = `${(solve.headFrac * H).toFixed(1)} mm`;
  ctx.save();
  ctx.translate(x + fs * 0.9, (solve.crownFrac + solve.chinFrac) / 2 * S);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  const tw = ctx.measureText(label).width;
  ctx.fillRect(-tw / 2 - fs * 0.4, -fs * 0.75, tw + fs * 0.8, fs * 1.5);
  ctx.fillStyle = '#fff';
  ctx.fillText(label, 0, 0);
  ctx.restore();
}
