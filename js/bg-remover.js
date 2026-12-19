'use strict';
(() => {
  const $ = s => document.querySelector(s);
  const MAX_DIM = 4096;
  const MAX_PIXELS = 12_000_000;
  const MAX_HIST = 20;

  const dropZone = $('#dropZone');
  const editor = $('#editor');
  const fileIn = $('#imgFileIn');
  const canvas = $('#bgCanvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const stageWrap = $('#stageWrap');
  const brushCursor = $('#brushCursor');
  const compareBtn = $('#compareBtn');
  const compareBadge = $('#compareBadge');
  const bgTransparentBtn = $('#bgTransparentBtn');
  const bgColorWrap = $('#bgColorWrap');
  const bgColorPicker = $('#bgColorPicker');

  let origData = null;     // Uint8ClampedArray of original RGBA
  let alphaMask = null;    // Uint8Array of current alpha (0..255)
  let displayBuf = null;   // Reusable ImageData for fast brush painting
  let baseName = 'image';
  let w = 0, h = 0;

  let mode = 'pick';       // 'pick' | 'erase' | 'restore'
  let tol = 20;
  let feather = 2;
  let brushSize = 24;
  let showOriginal = false;
  let hist = [];
  let hi = -1;
  let painting = false;
  let lastPt = null;
  let strokeDirty = false;

  /* ---------- helpers ---------- */
  // Perceptual weighted RGB distance normalized to 0..100
  function colorDist(r1, g1, b1, r2, g2, b2) {
    const rmean = (r1 + r2) * 0.5;
    const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
    const d = Math.sqrt(((512 + rmean) * dr * dr) / 256 + 4 * dg * dg + ((767 - rmean) * db * db) / 256);
    return (d / 764.83) * 100;
  }

  function pushHist() {
    hist = hist.slice(0, hi + 1);
    hist.push(alphaMask.slice());
    if (hist.length > MAX_HIST) hist.shift();
    hi = hist.length - 1;
    updateUndoUI();
  }
  function updateUndoUI() {
    $('#undoBtn').disabled = hi <= 0;
    $('#redoBtn').disabled = hi >= hist.length - 1;
  }
  function renderCanvas() {
    if (!origData) return;
    if (showOriginal) {
      ctx.putImageData(new ImageData(origData, w, h), 0, 0);
      compareBadge.hidden = false;
      compareBtn.classList.add('on');
      compareBtn.textContent = 'Show Result';
      return;
    }
    if (!displayBuf || displayBuf.width !== w || displayBuf.height !== h) {
      displayBuf = new ImageData(new Uint8ClampedArray(origData), w, h);
    } else {
      displayBuf.data.set(origData);
    }
    const out = displayBuf.data;
    for (let i = 0, p = 3; i < alphaMask.length; i++, p += 4) {
      out[p] = alphaMask[i];
    }
    ctx.putImageData(displayBuf, 0, 0);
    compareBadge.hidden = true;
    compareBtn.classList.remove('on');
    compareBtn.textContent = 'Show Original';
  }

  /* ---------- auto parameter tuning ---------- */
  function detectBorderProfile() {
    const bins = new Map();
    const borderPixels = [];
    const step = Math.max(1, Math.floor(Math.min(w, h) / 160));
    const sample = (x, y) => {
      const i = y * w + x;
      if (alphaMask[i] < 128) return;
      const p = i * 4;
      const r = origData[p], g = origData[p + 1], b = origData[p + 2];
      borderPixels.push([r, g, b]);
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      let entry = bins.get(key);
      if (!entry) { entry = [0, 0, 0, 0]; bins.set(key, entry); }
      entry[0]++; entry[1] += r; entry[2] += g; entry[3] += b;
    };
    for (let x = 0; x < w; x += step) { sample(x, 0); sample(x, h - 1); }
    for (let y = 0; y < h; y += step) { sample(0, y); sample(w - 1, y); }
    let best = null;
    for (const entry of bins.values()) {
      if (!best || entry[0] > best[0]) best = entry;
    }
    if (!best) return { rgb: [255, 255, 255], autoTol: 20, autoFeather: 2 };

    const rgb = [Math.round(best[1] / best[0]), Math.round(best[2] / best[0]), Math.round(best[3] / best[0])];
    // Measure slight gradient/noise spread among pixels belonging to the background side
    const nearDists = [];
    for (const px of borderPixels) {
      const d = colorDist(px[0], px[1], px[2], rgb[0], rgb[1], rgb[2]);
      if (d <= 26) nearDists.push(d);
    }
    let avgSpread = 0;
    if (nearDists.length) {
      nearDists.sort((a, b) => a - b);
      const p90 = nearDists[Math.floor(nearDists.length * 0.9)];
      avgSpread = p90;
    }
    // Set optimal beginner-friendly defaults based on border uniformity
    const autoTol = Math.max(14, Math.min(30, Math.round(14 + avgSpread * 0.95)));
    const autoFeather = avgSpread > 5 ? 3 : 2;
    return { rgb, autoTol, autoFeather };
  }

  function applyTolFeather(newTol, newFeather) {
    tol = newTol;
    feather = newFeather;
    $('#tolRange').value = tol;
    $('#tolVal').textContent = tol;
    $('#featherRange').value = feather;
    $('#featherVal').textContent = feather;
  }

  /* ---------- loading ---------- */
  function loadFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      alert('Please choose a valid image file (PNG, JPG, WebP, GIF, or BMP).');
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const nw = img.naturalWidth, nh = img.naturalHeight;
      if (!nw || !nh) return alert('Could not read image dimensions.');
      const scaleDim = Math.min(1, MAX_DIM / Math.max(nw, nh));
      const scalePx = Math.min(1, Math.sqrt(MAX_PIXELS / (nw * nh)));
      const s = Math.min(scaleDim, scalePx);
      w = Math.max(1, Math.round(nw * s));
      h = Math.max(1, Math.round(nh * s));

      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const id = ctx.getImageData(0, 0, w, h);
      origData = new Uint8ClampedArray(id.data);
      displayBuf = new ImageData(new Uint8ClampedArray(id.data), w, h);
      alphaMask = new Uint8Array(w * h);
      for (let i = 0, p = 3; i < alphaMask.length; i++, p += 4) alphaMask[i] = origData[p];

      baseName = (file.name || 'image').replace(/\.[^.]+$/, '');
      $('#imgName').textContent = file.name || 'pasted-image.png';
      $('#imgDims').textContent = s < 1 ? `${w} × ${h} (scaled from ${nw} × ${nh})` : `${w} × ${h}`;
      $('#outName').value = `${baseName}-no-bg`;
      showOriginal = false;

      const profile = detectBorderProfile();
      applyTolFeather(profile.autoTol, profile.autoFeather);

      hist = [];
      hi = -1;
      pushHist();
      renderCanvas();

      dropZone.hidden = true;
      editor.hidden = false;
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      alert('This image could not be opened.');
    };
    img.src = url;
  }

  /* ---------- background removal ---------- */
  function applySoftEdgeBlur(radius) {
    if (radius <= 0) return;
    const passes = Math.min(4, Math.ceil(radius / 2));
    let cur = new Uint8Array(alphaMask);
    for (let pass = 0; pass < passes; pass++) {
      const next = cur.slice();
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
          const idx = row + x;
          const a = cur[idx];
          const n1 = cur[idx - 1], n2 = cur[idx + 1], n3 = cur[idx - w], n4 = cur[idx + w];
          if (a === n1 && a === n2 && a === n3 && a === n4) continue;
          const avg = (a * 2 + n1 + n2 + n3 + n4 + cur[idx - w - 1] + cur[idx - w + 1] + cur[idx + w - 1] + cur[idx + w + 1]) / 10;
          if (avg < a) next[idx] = Math.round(avg);
        }
      }
      cur = next;
    }
    alphaMask = cur;
  }

  function removeByFlood(seeds, targetRgb, autoEdge) {
    const n = w * h;
    const visited = new Uint8Array(n);
    const queue = new Int32Array(n);
    let qh = 0, qt = 0;
    const softBand = feather * 1.9;
    const [tr, tg, tb] = targetRgb;
    let removed = 0;

    for (const sIdx of seeds) {
      if (sIdx < 0 || sIdx >= n || visited[sIdx]) continue;
      if (alphaMask[sIdx] === 0) { visited[sIdx] = 1; queue[qt++] = sIdx; continue; }
      const p = sIdx * 4;
      const dist = colorDist(origData[p], origData[p + 1], origData[p + 2], tr, tg, tb);
      if (dist <= tol + (autoEdge ? 4 : 0)) {
        visited[sIdx] = 1;
        queue[qt++] = sIdx;
      }
    }

    if (qt === 0) return 0;

    while (qh < qt) {
      const idx = queue[qh++];
      const p = idx * 4;
      const dist = colorDist(origData[p], origData[p + 1], origData[p + 2], tr, tg, tb);
      const nextAlpha = dist <= tol ? 0 : Math.round(((dist - tol) / Math.max(0.01, softBand)) * 255);
      if (nextAlpha < alphaMask[idx]) {
        alphaMask[idx] = nextAlpha;
        removed++;
      }
      if (dist > tol + (autoEdge ? 1 : 0)) continue;

      const x = idx % w;
      const y = (idx - x) / w;
      if (x > 0 && !visited[idx - 1]) {
        const np = (idx - 1) * 4;
        const d = colorDist(origData[np], origData[np + 1], origData[np + 2], tr, tg, tb);
        if (d <= tol + softBand) { visited[idx - 1] = 1; queue[qt++] = idx - 1; }
      }
      if (x < w - 1 && !visited[idx + 1]) {
        const np = (idx + 1) * 4;
        const d = colorDist(origData[np], origData[np + 1], origData[np + 2], tr, tg, tb);
        if (d <= tol + softBand) { visited[idx + 1] = 1; queue[qt++] = idx + 1; }
      }
      if (y > 0 && !visited[idx - w]) {
        const np = (idx - w) * 4;
        const d = colorDist(origData[np], origData[np + 1], origData[np + 2], tr, tg, tb);
        if (d <= tol + softBand) { visited[idx - w] = 1; queue[qt++] = idx - w; }
      }
      if (y < h - 1 && !visited[idx + w]) {
        const np = (idx + w) * 4;
        const d = colorDist(origData[np], origData[np + 1], origData[np + 2], tr, tg, tb);
        if (d <= tol + softBand) { visited[idx + w] = 1; queue[qt++] = idx + w; }
      }
    }

    if (removed > 0 && feather > 0) applySoftEdgeBlur(feather);
    return removed;
  }

  function runAutoRemove() {
    if (!origData) return;
    showOriginal = false;
    const { rgb } = detectBorderProfile();
    const seeds = [];
    for (let x = 0; x < w; x++) { seeds.push(x, (h - 1) * w + x); }
    for (let y = 1; y < h - 1; y++) { seeds.push(y * w, y * w + w - 1); }
    const count = removeByFlood(seeds, rgb, true);
    if (count > 0) {
      pushHist();
      renderCanvas();
    }
  }

  /* ---------- pointer interaction ---------- */
  function canvasPoint(e) {
    const r = canvas.getBoundingClientRect();
    const x = Math.round(((e.clientX - r.left) / r.width) * w);
    const y = Math.round(((e.clientY - r.top) / r.height) * h);
    return { x: Math.max(0, Math.min(w - 1, x)), y: Math.max(0, Math.min(h - 1, y)) };
  }

  function stampBrush(x, y, erase) {
    const rCss = brushSize / 2;
    const rect = canvas.getBoundingClientRect();
    const imgScale = rect.width ? (w / rect.width) : 1;
    // Allow genuine 1px precision even on high-DPI or downscaled preview images
    const radius = brushSize === 1 ? 0.5 : Math.max(0.5, rCss * imgScale);
    if (brushSize === 1) {
      const idx = y * w + x;
      if (erase) {
        if (alphaMask[idx] !== 0) { alphaMask[idx] = 0; displayBuf.data[idx * 4 + 3] = 0; strokeDirty = true; }
      } else {
        const origA = origData[idx * 4 + 3];
        if (alphaMask[idx] !== origA) { alphaMask[idx] = origA; displayBuf.data[idx * 4 + 3] = origA; strokeDirty = true; }
      }
      ctx.putImageData(displayBuf, 0, 0, x, y, 1, 1);
      return;
    }

    const rCeil = Math.ceil(radius);
    const inner = Math.max(0, radius * (1 - Math.min(0.6, feather * 0.08)));
    const x0 = Math.max(0, Math.floor(x - rCeil)), x1 = Math.min(w - 1, Math.ceil(x + rCeil));
    const y0 = Math.max(0, Math.floor(y - rCeil)), y1 = Math.min(h - 1, Math.ceil(y + rCeil));

    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy - y;
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - x;
        const d = Math.hypot(dx, dy);
        if (d > radius) continue;
        const idx = yy * w + xx;
        const t = d <= inner ? 1 : (radius - d) / Math.max(0.01, radius - inner);
        if (erase) {
          const target = Math.round(alphaMask[idx] * (1 - t));
          if (target < alphaMask[idx]) { alphaMask[idx] = target; displayBuf.data[idx * 4 + 3] = target; strokeDirty = true; }
        } else {
          const origA = origData[idx * 4 + 3];
          const target = Math.round(alphaMask[idx] + (origA - alphaMask[idx]) * t);
          if (target > alphaMask[idx]) { alphaMask[idx] = target; displayBuf.data[idx * 4 + 3] = target; strokeDirty = true; }
        }
      }
    }
    ctx.putImageData(displayBuf, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
  }

  function paintLine(p1, p2, erase) {
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const stepSize = brushSize <= 2 ? 1 : 3;
    const steps = Math.max(1, Math.ceil(dist / stepSize));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      stampBrush(Math.round(p1.x + (p2.x - p1.x) * t), Math.round(p1.y + (p2.y - p1.y) * t), erase);
    }
  }

  canvas.addEventListener('pointerdown', e => {
    if (!origData) return;
    if (showOriginal) { showOriginal = false; renderCanvas(); }
    const pt = canvasPoint(e);
    if (mode === 'pick') {
      const p = (pt.y * w + pt.x) * 4;
      const rgb = [origData[p], origData[p + 1], origData[p + 2]];
      const count = removeByFlood([pt.y * w + pt.x], rgb, false);
      if (count > 0) {
        pushHist();
        renderCanvas();
      }
      return;
    }
    painting = true;
    strokeDirty = false;
    lastPt = pt;
    canvas.setPointerCapture(e.pointerId);
    stampBrush(pt.x, pt.y, mode === 'erase');
  });

  canvas.addEventListener('pointermove', e => {
    if (mode !== 'pick' && e.pointerType === 'mouse') {
      const cursorDia = Math.max(6, brushSize);
      brushCursor.style.display = 'block';
      brushCursor.style.width = `${cursorDia}px`;
      brushCursor.style.height = `${cursorDia}px`;
      brushCursor.style.left = `${e.clientX}px`;
      brushCursor.style.top = `${e.clientY}px`;
      brushCursor.style.borderColor = mode === 'erase' ? '#e11d48' : '#126f68';
    } else {
      brushCursor.style.display = 'none';
    }
    if (!painting || !origData) return;
    const pt = canvasPoint(e);
    paintLine(lastPt, pt, mode === 'erase');
    lastPt = pt;
  });

  function endStroke() {
    if (!painting) return;
    painting = false;
    lastPt = null;
    if (strokeDirty) pushHist();
  }
  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);
  canvas.addEventListener('pointerleave', () => { brushCursor.style.display = 'none'; });

  /* ---------- backdrop selector ---------- */
  function setTransparentBackdrop() {
    stageWrap.classList.add('bg-check');
    stageWrap.style.backgroundColor = '';
    bgTransparentBtn.classList.add('on');
    bgColorWrap.classList.remove('on');
  }
  function setSolidBackdrop(color) {
    stageWrap.classList.remove('bg-check');
    stageWrap.style.backgroundColor = color;
    bgTransparentBtn.classList.remove('on');
    bgColorWrap.classList.add('on');
    bgColorWrap.style.backgroundColor = color;
  }
  bgTransparentBtn.addEventListener('click', setTransparentBackdrop);
  bgColorPicker.addEventListener('input', e => setSolidBackdrop(e.target.value));
  bgColorPicker.addEventListener('click', () => setSolidBackdrop(bgColorPicker.value));

  /* ---------- UI bindings ---------- */
  dropZone.addEventListener('click', () => fileIn.click());
  dropZone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } });
  $('#chooseBtn').addEventListener('click', e => { e.stopPropagation(); fileIn.click(); });
  $('#newImgBtn').addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', e => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; });

  addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('dragover'); });
  addEventListener('dragleave', e => { if (e.relatedTarget === null) dropZone.classList.remove('dragover'); });
  addEventListener('drop', e => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (f) loadFile(f);
  });
  addEventListener('paste', e => {
    const item = [...(e.clipboardData?.items || [])].find(it => it.type.startsWith('image/'));
    if (item) { const f = item.getAsFile(); if (f) loadFile(f); }
  });

  $('#autoBtn').addEventListener('click', runAutoRemove);
  $('#undoBtn').addEventListener('click', () => {
    if (hi > 0) { hi--; alphaMask = hist[hi].slice(); showOriginal = false; renderCanvas(); updateUndoUI(); }
  });
  $('#redoBtn').addEventListener('click', () => {
    if (hi < hist.length - 1) { hi++; alphaMask = hist[hi].slice(); showOriginal = false; renderCanvas(); updateUndoUI(); }
  });
  $('#resetBtn').addEventListener('click', () => {
    if (!origData) return;
    for (let i = 0, p = 3; i < alphaMask.length; i++, p += 4) alphaMask[i] = origData[p];
    showOriginal = false;
    pushHist();
    renderCanvas();
  });
  compareBtn.addEventListener('click', () => {
    showOriginal = !showOriginal;
    renderCanvas();
  });

  document.querySelectorAll('[data-mode]').forEach(btn => btn.addEventListener('click', () => {
    mode = btn.dataset.mode;
    document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b === btn));
    $('#brushOpts').hidden = mode === 'pick';
    canvas.classList.toggle('cursor-pick', mode === 'pick');
    canvas.classList.toggle('cursor-brush', mode !== 'pick');
    brushCursor.style.display = 'none';
  }));

  $('#tolRange').addEventListener('input', e => { tol = +e.target.value; $('#tolVal').textContent = tol; });
  $('#featherRange').addEventListener('input', e => { feather = +e.target.value; $('#featherVal').textContent = feather; });
  $('#brushSize').addEventListener('input', e => { brushSize = +e.target.value; $('#brushVal').textContent = `${brushSize} px`; });

  $('#outFmt').addEventListener('change', e => {
    $('#jpgNote').hidden = e.target.value !== 'jpeg';
  });

  $('#downloadBtn').addEventListener('click', () => {
    if (!origData) return;
    const fmt = $('#outFmt').value;
    const exp = document.createElement('canvas');
    exp.width = w; exp.height = h;
    const ectx = exp.getContext('2d');
    const out = new Uint8ClampedArray(origData);
    for (let i = 0, p = 3; i < alphaMask.length; i++, p += 4) out[p] = alphaMask[i];
    ectx.putImageData(new ImageData(out, w, h), 0, 0);

    const mime = fmt === 'webp' ? 'image/webp' : fmt === 'jpeg' ? 'image/jpeg' : 'image/png';
    const ext = fmt === 'jpeg' ? 'jpg' : fmt;
    const rawName = ($('#outName').value || `${baseName}-no-bg`).trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-');
    const cleanName = rawName.replace(/\.(png|webp|jpe?g)$/i, '') || `${baseName}-no-bg`;
    exp.toBlob(blob => {
      if (!blob) return alert('Could not export this image.');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${cleanName}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }, mime, fmt === 'png' ? undefined : 0.92);
  });

  addEventListener('keydown', e => {
    if (editor.hidden) return;
    const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '');
    if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      e.shiftKey ? $('#redoBtn').click() : $('#undoBtn').click();
    }
  });
})();
