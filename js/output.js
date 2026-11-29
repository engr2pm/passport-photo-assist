// Builds the files the user saves: the digital photo and the 4 × 6 print sheet.

const toBlob = (canvas, type = 'image/jpeg', q = 0.93) =>
  new Promise((res) => canvas.toBlob(res, type, q));

export async function digitalPhoto(photoCanvas, spec) {
  const size = Math.max(spec.digital.minPx, Math.min(spec.digital.maxPx, photoCanvas.width));
  let c = photoCanvas;
  if (c.width !== size) {
    c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(photoCanvas, 0, 0, size, size);
  }
  return { blob: await toBlob(c), size };
}

// A 4 × 6 in sheet at 300 dpi with copies of the photo and cut marks.
export async function printSheet(photoCanvas, spec) {
  const { sheetWIn, sheetHIn, dpi, copies } = spec.print;
  const W = Math.round(sheetWIn * dpi), H = Math.round(sheetHIn * dpi);
  const pw = Math.round((spec.photo.widthMm / 25.4) * dpi);
  const ph = Math.round((spec.photo.heightMm / 25.4) * dpi);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';

  const gap = Math.round(dpi * 0.3);
  const total = copies * pw + (copies - 1) * gap;
  const x0 = Math.round((W - total) / 2);
  const y0 = Math.round((H - ph) / 2) - Math.round(dpi * 0.1);
  ctx.strokeStyle = '#9aa3ad';
  ctx.lineWidth = 2;
  const mark = Math.round(dpi * 0.12);
  for (let i = 0; i < copies; i++) {
    const x = x0 + i * (pw + gap);
    ctx.drawImage(photoCanvas, x, y0, pw, ph);
    // Corner cut marks just outside the photo
    for (const [cx, cy, dx, dy] of [[x, y0, -1, -1], [x + pw, y0, 1, -1], [x, y0 + ph, -1, 1], [x + pw, y0 + ph, 1, 1]]) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * 6, cy); ctx.lineTo(cx + dx * (6 + mark), cy);
      ctx.moveTo(cx, cy + dy * 6); ctx.lineTo(cx, cy + dy * (6 + mark));
      ctx.stroke();
    }
  }
  ctx.fillStyle = '#6b7480';
  ctx.font = `${Math.round(dpi * 0.11)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(`${spec.country} ${spec.document.toLowerCase()} photo · ${spec.photo.label} · Print as 4 × 6 in at 100%, no borders or cropping`,
    W / 2, y0 + ph + Math.round(dpi * 0.32));
  return { blob: await toBlob(c, 'image/jpeg', 0.95), width: W, height: H };
}

// Share sheet on phones (lets people save to Photos); download elsewhere
export async function saveBlob(blob, filename) {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    } catch (e) {
      if (e.name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'downloaded';
}
