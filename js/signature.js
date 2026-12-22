'use strict';
/* Folio Signature Pad – draw or type signatures, persist up to 6 in localStorage,
   and insert as crisp transparent PNGs via FolioEditor.insertImageDataUrl(). */
(() => {
  const STORE_KEY = 'folio-signatures-v1';
  const MAX_SAVED = 6;
  const STYLES = [
    { label: 'Script', font: 'italic 54px "Brush Script MT", "Segoe Script", "Snell Roundhand", "Apple Chancery", cursive' },
    { label: 'Classic', font: 'italic 48px Georgia, "Times New Roman", serif' },
    { label: 'Modern', font: '600 44px "Helvetica Neue", Helvetica, Arial, sans-serif' }
  ];

  const $ = s => document.querySelector(s);
  const openBtn = $('#signBtn');
  const modal = $('#sigModal');
  if (!openBtn || !modal) return;

  const canvas = $('#sigCanvas');
  const ctx = canvas.getContext('2d');
  const tabDraw = $('#sigTabDraw');
  const tabType = $('#sigTabType');
  const paneDraw = $('#sigPaneDraw');
  const paneType = $('#sigPaneType');
  const clearBtn = $('#sigClearBtn');
  const typeInput = $('#sigTypeInput');
  const typePreview = $('#sigTypePreview');
  const saveCheck = $('#sigSaveCheck');
  const savedWrap = $('#sigSavedWrap');
  const savedList = $('#sigSavedList');
  const cancelBtn = $('#sigCancelBtn');
  const insertBtn = $('#sigInsertBtn');
  const styleBtns = Array.from(modal.querySelectorAll('[data-sig-style]'));
  const inkBtns = Array.from(modal.querySelectorAll('[data-sig-ink]'));

  let activeTab = 'draw';
  let ink = '#111827';
  let styleIdx = 0;
  let hasDrawn = false;
  let drawing = false;
  let lastPt = null;
  let activePointer = null;

  /* ---------- localStorage persistence ---------- */
  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter(x => x && typeof x.url === 'string' && x.url.startsWith('data:image/png')) : [];
    } catch (_) { return []; }
  }
  function writeSaved(list) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(list.slice(0, MAX_SAVED))); } catch (_) { /* quota */ }
  }
  function saveSignature(item) {
    const list = loadSaved().filter(x => x.url !== item.url);
    list.unshift(item);
    writeSaved(list);
  }
  function renderSaved() {
    const list = loadSaved();
    savedWrap.hidden = !list.length;
    savedList.innerHTML = '';
    list.forEach((sig, i) => {
      const card = document.createElement('div');
      card.className = 'sig-saved-item';
      card.title = 'Click to insert this signature';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      const img = document.createElement('img');
      img.src = sig.url;
      img.alt = `Saved signature ${i + 1}`;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'sig-saved-del';
      del.setAttribute('aria-label', 'Delete saved signature');
      del.textContent = '×';
      del.addEventListener('click', e => {
        e.stopPropagation();
        const next = loadSaved();
        next.splice(i, 1);
        writeSaved(next);
        renderSaved();
      });
      const pick = () => {
        if (!window.FolioEditor?.insertImageDataUrl) return;
        window.FolioEditor.insertImageDataUrl(sig.url, 'png', sig.w || 320, sig.h || 110, 175);
        closeModal();
        if (window.FolioToast) window.FolioToast('Signature placed on page. Drag or resize as needed.', 'ok', 2600);
      };
      card.addEventListener('click', pick);
      card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      card.append(img, del);
      savedList.append(card);
    });
  }

  /* ---------- canvas sizing & drawing ---------- */
  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(260, Math.round(rect.width || 440));
    const cssH = 170;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    hasDrawn = false;
  }
  function clearCanvas() {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    hasDrawn = false;
  }
  function getPos(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }
  canvas.addEventListener('pointerdown', e => {
    if (drawing) return;
    e.preventDefault();
    drawing = true;
    activePointer = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { }
    lastPt = getPos(e);
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.arc(lastPt.x, lastPt.y, 1.5, 0, Math.PI * 2);
    ctx.fill();
    hasDrawn = true;
  });
  canvas.addEventListener('pointermove', e => {
    if (!drawing || e.pointerId !== activePointer) return;
    e.preventDefault();
    const samples = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    ctx.strokeStyle = ink;
    ctx.lineWidth = e.pointerType === 'pen' && e.pressure ? Math.max(1.4, Math.min(4.8, e.pressure * 4.5)) : 2.6;
    for (const s of samples) {
      const pt = getPos(s);
      ctx.beginPath();
      ctx.moveTo(lastPt.x, lastPt.y);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      lastPt = pt;
    }
    hasDrawn = true;
  });
  const endStroke = e => {
    if (!drawing || (e && e.pointerId !== activePointer)) return;
    drawing = false;
    activePointer = null;
    lastPt = null;
  };
  canvas.addEventListener('pointerup', endStroke);
  canvas.addEventListener('pointercancel', endStroke);
  canvas.addEventListener('lostpointercapture', endStroke);

  /* ---------- tabs, ink & style controls ---------- */
  function setTab(tab) {
    activeTab = tab;
    const isDraw = tab === 'draw';
    tabDraw.classList.toggle('on', isDraw);
    tabType.classList.toggle('on', !isDraw);
    tabDraw.setAttribute('aria-selected', isDraw ? 'true' : 'false');
    tabType.setAttribute('aria-selected', !isDraw ? 'true' : 'false');
    paneDraw.hidden = !isDraw;
    paneType.hidden = isDraw;
    if (isDraw) requestAnimationFrame(() => { if (!hasDrawn) resizeCanvas(); });
    else setTimeout(() => typeInput.focus(), 20);
  }
  function updateTypePreview() {
    typePreview.textContent = typeInput.value.trim() || 'Your Name';
    typePreview.style.color = ink;
    typePreview.style.font = STYLES[styleIdx].font;
    typePreview.style.opacity = typeInput.value.trim() ? '1' : '0.35';
  }

  tabDraw.addEventListener('click', () => setTab('draw'));
  tabType.addEventListener('click', () => setTab('type'));
  clearBtn.addEventListener('click', clearCanvas);
  typeInput.addEventListener('input', updateTypePreview);
  styleBtns.forEach((btn, idx) => btn.addEventListener('click', () => {
    styleIdx = idx;
    styleBtns.forEach((b, j) => b.classList.toggle('on', j === idx));
    updateTypePreview();
  }));
  inkBtns.forEach(btn => btn.addEventListener('click', () => {
    ink = btn.dataset.sigInk;
    inkBtns.forEach(b => b.classList.toggle('on', b === btn));
    updateTypePreview();
  }));

  /* ---------- trim transparent canvas to tight PNG ---------- */
  function trimCanvasToPng(src) {
    const w = src.width, h = src.height;
    const sctx = src.getContext('2d');
    const data = sctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > 12) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    const pad = 12;
    const sx = Math.max(0, minX - pad), sy = Math.max(0, minY - pad);
    const sw = Math.min(w - sx, maxX - minX + 1 + pad * 2);
    const sh = Math.min(h - sy, maxY - minY + 1 + pad * 2);
    const out = document.createElement('canvas');
    out.width = sw; out.height = sh;
    out.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
    return { url: out.toDataURL('image/png'), w: sw, h: sh };
  }

  function renderTypedToPng() {
    const text = typeInput.value.trim();
    if (!text) return null;
    const off = document.createElement('canvas');
    off.width = 960;
    off.height = 240;
    const octx = off.getContext('2d');
    octx.font = STYLES[styleIdx].font.replace(/(\d+)px/, (_, n) => `${Math.round(+n * 1.9)}px`);
    octx.fillStyle = ink;
    octx.textBaseline = 'middle';
    octx.textAlign = 'center';
    octx.fillText(text, off.width / 2, off.height / 2);
    return trimCanvasToPng(off);
  }

  /* ---------- open / close / insert ---------- */
  function openModal() {
    modal.hidden = false;
    renderSaved();
    setTab(activeTab);
    updateTypePreview();
    if (activeTab === 'draw') requestAnimationFrame(resizeCanvas);
  }
  function closeModal() {
    modal.hidden = true;
    drawing = false;
    activePointer = null;
  }

  openBtn.addEventListener('click', openModal);
  cancelBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) closeModal(); });

  insertBtn.addEventListener('click', () => {
    const asset = activeTab === 'draw'
      ? (hasDrawn ? trimCanvasToPng(canvas) : null)
      : renderTypedToPng();
    if (!asset) {
      if (window.FolioToast) window.FolioToast(activeTab === 'draw' ? 'Draw your signature first.' : 'Type your name first.', 'warn');
      return;
    }
    if (saveCheck.checked) saveSignature(asset);
    if (window.FolioEditor?.insertImageDataUrl) {
      window.FolioEditor.insertImageDataUrl(asset.url, 'png', asset.w, asset.h, 175);
      closeModal();
      if (window.FolioToast) window.FolioToast('Signature placed on page. Drag or resize as needed.', 'ok', 2600);
    }
  });
})();
