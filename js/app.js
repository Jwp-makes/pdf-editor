'use strict';
/* Folio – browser PDF editor. pdf.js renders & reads text; pdf-lib writes the edited file.
   All coordinates in S.objs are PDF points, measured from the page's top-left. */
pdfjsLib.GlobalWorkerOptions.workerSrc = window.WORKER_SRC || '../vendor/pdf.worker.min.js';
const $ = s => document.querySelector(s), uid = () => Math.random().toString(36).slice(2, 9);
const NS = 'http://www.w3.org/2000/svg';
const S = { pages: [], objs: [] };                       // undoable state
const P = { fam: 'Helvetica', size: 14, tcolor: '#111111', b: false, i: false, dcolor: '#e11d48', dw: 3 };
const FF = { Helvetica: 'Helvetica,Arial,sans-serif', Times: '"Times New Roman",Times,serif', Courier: '"Courier New",Courier,monospace' };
const imgs = {}, meta = {}, pageEls = new Map();
let srcBytes = null, scale = 1.25, tool = 'select', sel = null, hist = [], hi = -1, fname = 'document', clipboardObj = null, lastPointer = null, fitToViewport = true, sessionLockPw = null;

/* ---------- history ---------- */
const snap = () => JSON.stringify(S);
function commit() {
  S.objs.forEach(o => delete o._fresh);
  hist = hist.slice(0, hi + 1); hist.push(snap());
  if (hist.length > 150) hist.shift();
  hi = hist.length - 1; refresh();
}
function load(s) {
  const o = JSON.parse(s); S.pages = o.pages; S.objs = o.objs;
  if (!S.objs.some(x => x.id === sel)) sel = null;
  refresh();
}
const undo = () => { if (hi > 0) load(hist[--hi]); };
const redo = () => { if (hi < hist.length - 1) load(hist[++hi]); };
function refresh() { syncPages(); renderObjs(); updUI(); dispatchEvent(new CustomEvent('folio:refresh')); }

/* ---------- opening documents ---------- */
async function loadPdfBytes(bytes, fileName, lockPw = null) {
  srcBytes = bytes;
  sessionLockPw = lockPw;
  const doc = await pdfjsLib.getDocument({ data: srcBytes.slice() }).promise;
  resetDoc(); S.pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1 }), id = uid();
    meta[id] = { page: pg, vp };
    S.pages.push({ id, src: n, w: vp.width, h: vp.height, rot: vp.rotation, vrot: 0 });
  }
  fitToViewport = true; scale = fittedScale(S.pages[0]);
  fname = (fileName || 'document.pdf').replace(/\.pdf$/i, ''); $('#fname').textContent = fileName || 'document.pdf';
  hist = [snap()]; hi = 0; refresh();
  dispatchEvent(new CustomEvent('folio:docloaded', { detail: { locked: !!lockPw, name: fileName } }));
}
const notify = (msg, kind = 'info', ms = 3200) => {
  if (typeof window.FolioToast === 'function') window.FolioToast(msg, kind, ms);
  else alert(msg);
};
async function openFile(file) {
  let bytes = null;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
    if (window.FolioQpdf) {
      const isLocked = await window.FolioQpdf.checkLocked(bytes);
      if (isLocked && typeof window.FolioPromptUnlock === 'function') {
        window.FolioPromptUnlock(bytes, file.name || 'document.pdf');
        return;
      }
    }
    await loadPdfBytes(bytes, file.name, null);
  } catch (err) {
    if (err && err.name === 'PasswordException' && bytes && typeof window.FolioPromptUnlock === 'function') {
      window.FolioPromptUnlock(bytes, file.name || 'document.pdf');
      return;
    }
    notify('Could not open file. It may be damaged or password-protected.', 'err', 4200);
  }
}
function newBlank() {
  srcBytes = null; sessionLockPw = null; resetDoc(); fname = 'Untitled'; $('#fname').textContent = 'Untitled.pdf';
  S.pages = [{ id: uid(), src: 0, w: 595, h: 842, baseW: 595, baseH: 842, vrot: 0 }]; fitToViewport = true; scale = fittedScale(S.pages[0]); hist = [snap()]; hi = 0; refresh();
  dispatchEvent(new CustomEvent('folio:docloaded', { detail: { locked: false, name: 'Untitled.pdf' } }));
}
function fittedScale(page) {
  return innerWidth <= 760 ? Math.max(.5, Math.min(1.25, (innerWidth - 20) / page.w)) : 1.25;
}
function resetDoc() {
  S.objs = []; sel = null; clipboardObj = null; pageEls.forEach(e => e.remove()); pageEls.clear();
  for (const k in meta) delete meta[k];
}

/* ---------- page DOM ---------- */
const io = new IntersectionObserver(es => es.forEach(e => {
  if (e.isIntersecting) { io.unobserve(e.target); paint(e.target.dataset.id); }
}), { rootMargin: '800px' });

function syncPages() {
  const box = $('#doc'), ids = new Set(S.pages.map(p => p.id));
  for (const [id, el] of pageEls) if (!ids.has(id)) { io.unobserve(el); el.remove(); pageEls.delete(id); }
  S.pages.forEach((p, i) => {
    let el = pageEls.get(p.id);
    if (!el) { el = buildPage(p); pageEls.set(p.id, el); }
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
    el.querySelector('.pn').textContent = 'Page ' + (i + 1) + ' of ' + S.pages.length;
    const rb = el.querySelector('[data-a="rot-reset"]');
    if (rb) rb.hidden = !((p.vrot || 0) % 360);
  });
  document.body.classList.toggle('nodoc', !S.pages.length);
  updatePageNav();
}
function buildPage(p) {
  const el = document.createElement('section');
  el.className = 'pw'; el.dataset.id = p.id; el.style.width = p.w * scale + 'px';
  el.innerHTML = `<div class="ph"><span class="pn"></span><span class="ph-edit"><button class="icon-btn page-action" data-a="add" aria-label="Add blank page after" data-tip="Add blank page after" data-label="Add page"><svg viewBox="0 0 24 24"><path d="M6 3h8l5 5v13H6zM14 3v6h5M12 12v6m-3-3h6"/></svg></button><button class="icon-btn page-action" data-a="del" aria-label="Delete page" data-tip="Delete page" data-label="Delete"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"/></svg></button></span><span class="ph-rotate"><button class="icon-btn page-action" data-a="rot-ccw" aria-label="Rotate 90° left" data-tip="Rotate 90° left" data-label="Left"><svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg></button><button class="icon-btn page-action" data-a="rot-cw" aria-label="Rotate 90° right" data-tip="Rotate 90° right" data-label="Right"><svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg></button><button class="icon-btn page-action" data-a="rot-180" aria-label="Rotate 180°" data-tip="Rotate 180°" data-label="180°"><svg viewBox="0 0 24 24"><path d="M7 10V5m0 0-3 3m3-3 3 3M17 14v5m0 0-3-3m3 3 3-3"/></svg></button><button class="icon-btn page-action" data-a="rot-reset" aria-label="Reset rotation" data-tip="Reset rotation" data-label="Reset" hidden><svg viewBox="0 0 24 24"><path d="M4 12h16M12 4v16"/></svg></button></span></div>
  <div class="page" style="width:${p.w * scale}px;height:${p.h * scale}px">${p.src ? '<canvas></canvas>' : ''}<div class="textLayer"></div><div class="ov"></div><div class="eb"></div><div class="cap"></div></div>`;
  el.querySelector('.ph').onclick = e => {
    const btn = e.target.closest('button'); if (!btn) return;
    const a = btn.dataset.a;
    if (a === 'add') addBlank(p.id);
    else if (a === 'del') delPage(p.id);
    else if (a === 'rot-ccw') rotatePageBy(p.id, -90);
    else if (a === 'rot-cw') rotatePageBy(p.id, 90);
    else if (a === 'rot-180') rotatePageBy(p.id, 180);
    else if (a === 'rot-reset') rotatePageBy(p.id, 0, true);
  };
  bindCap(el.querySelector('.cap'), p.id);
  if (p.src) io.observe(el);
  return el;
}
async function paint(id) {
  const el = pageEls.get(id), m = meta[id], pgState = S.pages.find(x => x.id === id); if (!el || !m || !pgState) return;
  try {
    const totalRot = ((pgState.rot || 0) + (pgState.vrot || 0) + 360) % 360;
    const vp = m.page.getViewport({ scale, rotation: totalRot }), c = el.querySelector('canvas'), r = window.devicePixelRatio || 1;
    c.width = vp.width * r; c.height = vp.height * r; c.style.width = vp.width + 'px'; c.style.height = vp.height + 'px';
    await m.page.render({ canvasContext: c.getContext('2d'), viewport: vp, transform: r === 1 ? null : [r, 0, 0, r, 0, 0] }).promise;
    m.tc = m.tc || await m.page.getTextContent();
    const tl = el.querySelector('.textLayer'); tl.innerHTML = '';
    const textTask = pdfjsLib.renderTextLayer({ textContent: m.tc, container: tl, viewport: vp, textDivs: [] });
    if (textTask && textTask.promise) await textTask.promise;
    editBoxes(id, el);
  } catch (e) { console.warn('Page render failed', e); }
}
function rotatePageBy(id, deg, absolute = false) {
  const pg = S.pages.find(p => p.id === id); if (!pg) return;
  pg.vrot = absolute ? ((deg % 360) + 360) % 360 : (((pg.vrot || 0) + deg) % 360 + 360) % 360;
  const m = meta[id];
  if (m && m.page) {
    const totalRot = ((pg.rot || 0) + pg.vrot + 360) % 360;
    const vp = m.page.getViewport({ scale: 1, rotation: totalRot });
    pg.w = vp.width; pg.h = vp.height; m.vp = vp;
  } else {
    const oddQuarterTurn = Math.abs(pg.vrot % 180) === 90;
    if (oddQuarterTurn) { pg.w = pg.baseH || pg.h; pg.h = pg.baseW || pg.w; }
    else { pg.w = pg.baseW || pg.w; pg.h = pg.baseH || pg.h; }
  }
  const old = pageEls.get(id);
  if (old) { io.unobserve(old); old.remove(); pageEls.delete(id); }
  commit();
}

/* ---------- page operations ---------- */
function addBlank(afterId) {
  if (!S.pages.length) return;
  const ref = S.pages.find(p => p.id === afterId) || S.pages[S.pages.length - 1];
  const np = { id: uid(), src: 0, w: ref.w, h: ref.h, baseW: ref.w, baseH: ref.h, vrot: 0 };
  const i = afterId ? S.pages.findIndex(p => p.id === afterId) + 1 : S.pages.length;
  S.pages.splice(i, 0, np); commit();
  pageEls.get(np.id).scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function delPage(id) {
  if (S.pages.length < 2) return notify('A PDF needs at least one page.', 'warn');
  S.pages = S.pages.filter(p => p.id !== id); S.objs = S.objs.filter(o => o.pg !== id); commit();
  notify('Page deleted. Press Ctrl+Z to undo.', 'info');
}
function currentPage() {
  const mid = innerHeight / 2; let best = S.pages[0].id, bd = 1e9;
  for (const [id, el] of pageEls) { const r = el.getBoundingClientRect(), d = Math.abs((r.top + r.bottom) / 2 - mid); if (d < bd) { bd = d; best = id; } }
  return best;
}
function updatePageNav() {
  const input = $('#pageJump'), total = $('#pageTotal');
  const prevBtn = $('#prevPageBtn'), nextBtn = $('#nextPageBtn');
  total.textContent = S.pages.length;
  input.max = Math.max(1, S.pages.length);
  if (!S.pages.length) {
    input.value = 1;
    if (prevBtn) prevBtn.disabled = true;
    if (nextBtn) nextBtn.disabled = true;
    return;
  }
  const idx = Math.max(0, S.pages.findIndex(p => p.id === currentPage()));
  if (document.activeElement !== input) input.value = idx + 1;
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx >= S.pages.length - 1;
}
function goToPage() {
  if (!S.pages.length) return;
  const input = $('#pageJump'), n = Math.max(1, Math.min(S.pages.length, parseInt(input.value, 10) || 1));
  input.value = n;
  const page = pageEls.get(S.pages[n - 1].id);
  if (page) {
    const top = $('#top'), sticky = getComputedStyle(top).position === 'sticky';
    page.style.scrollMarginTop = `${sticky ? top.getBoundingClientRect().height + 12 : 12}px`;
    page.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}
let pageNavFrame = false;
addEventListener('scroll', () => {
  if (pageNavFrame) return;
  pageNavFrame = true;
  requestAnimationFrame(() => { pageNavFrame = false; updatePageNav(); dispatchEvent(new CustomEvent('folio:scroll')); });
}, { passive: true });

/* ---------- objects: render ---------- */
function renderObjs() {
  for (const [id, el] of pageEls) {
    const ov = el.querySelector('.ov'), pg = S.pages.find(p => p.id === id); if (!pg) continue;
    ov.innerHTML = '';
    const os = S.objs.filter(o => o.pg === id), svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${pg.w} ${pg.h}`);
    svg.innerHTML = os.map(o => {
      if (o.type !== 'draw') return '';
      const pts = o.points.map(q => q.join(',')).join(' '), hitWidth = Math.max(18, o.width + 12, 44 / scale);
      return `<g data-id="${o.id}"><polyline class="draw-hit" points="${pts}" fill="none" stroke="transparent" stroke-width="${hitWidth}" stroke-linecap="round" stroke-linejoin="round"/><polyline class="draw-line" points="${pts}" fill="none" stroke="${o.color}" stroke-width="${o.width}" stroke-linecap="round" stroke-linejoin="round"/></g>`;
    }).join('');
    svg.onpointerdown = e => {
      const hit = e.target.closest && e.target.closest('[data-id]'), sid = hit && hit.dataset.id;
      if (!sid) return;
      e.preventDefault(); e.stopPropagation(); select(sid);
      const o = S.objs.find(q => q.id === sid);
      if (!o || o.type !== 'draw') return;
      let dxNow = 0, dyNow = 0;
      drag(e, (dx, dy) => {
        dxNow = dx; dyNow = dy;
        hit.setAttribute('transform', `translate(${dx} ${dy})`);
      }, () => {
        if (Math.abs(dxNow) + Math.abs(dyNow) > .5) o.points = o.points.map(([x, y]) => [x + dxNow, y + dyNow]);
        commit();
      });
    };
    ov.append(svg);
    os.filter(o => o.type === 'text' || o.type === 'image').forEach(o => ov.append(objEl(o)));
  }
  markSel();
}
function place(o, d) {
  d.style.left = o.x * scale + 'px'; d.style.top = o.y * scale + 'px';
  if (o.type === 'image') { d.style.width = o.w * scale + 'px'; d.style.height = o.h * scale + 'px'; }
}
function objEl(o) {
  const d = document.createElement('div'); d.className = 'ob ' + o.type; d.dataset.id = o.id; place(o, d);
  if (o.type === 'image') {
    d.innerHTML = `<img src="${imgs[o.key].url}" alt=""><button class="rotate-handle" type="button" data-rotate="1" aria-label="Rotate image 90 degrees" title="Rotate image 90°"><svg viewBox="0 0 48 48"><path d="M17 39A18 18 0 1 1 39 24M30 15 39 24 48 16"/></svg></button>` + ['nw', 'ne', 'sw', 'se'].map(c => `<i class="h ${c}" data-c="${c}"></i>`).join('');
    d.style.setProperty('--object-rotation', `${o.rotation || 0}deg`);
    d.style.setProperty('--counter-rotation', `${-(o.rotation || 0)}deg`);
    d.style.transform = `rotate(${o.rotation || 0}deg)`;
  } else {
    d.textContent = o.text;
    Object.assign(d.style, { fontSize: o.size * scale + 'px', color: o.color, fontFamily: FF[o.fam], fontWeight: o.b ? 700 : 400, fontStyle: o.i ? 'italic' : 'normal' });
    if (o.bg) Object.assign(d.style, { background: o.bg, boxShadow: '0 0 0 1.5px ' + o.bg, minWidth: (o.cw || 0) * scale + 'px', minHeight: (o.ch || 0) * scale + 'px' });
    d.ondblclick = () => beginEdit(o, d);
    d.addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
    d.addEventListener('keydown', e => { if (e.key === 'Escape') d.blur(); });
  }
  d.onpointerdown = e => {
    if (d.isContentEditable) return;
    e.stopPropagation(); select(o.id);
    if (e.target.closest('[data-rotate]')) { startRotate(e, o, d); return; }
    if (e.target.dataset.c) return startResize(e, o, d);
    const x0 = o.x, y0 = o.y;
    drag(e, (dx, dy) => { o.x = x0 + dx; o.y = y0 + dy; place(o, d); }, commit);
  };
  return d;
}
function drag(e, move, done) {
  e.preventDefault();
  const captureTarget = e.currentTarget;
  try { if (captureTarget && captureTarget.setPointerCapture) captureTarget.setPointerCapture(e.pointerId); } catch (err) { }
  const pageEl = e.target.closest && e.target.closest('.page');
  const pageBox = pageEl && pageEl.getBoundingClientRect();
  const pageWrap = pageEl && pageEl.closest('.pw');
  const pageInfo = pageWrap && S.pages.find(p => p.id === pageWrap.dataset.id);
  const unitX = pageBox && pageInfo ? pageBox.width / pageInfo.w : scale;
  const unitY = pageBox && pageInfo ? pageBox.height / pageInfo.h : scale;
  const x0 = e.clientX, y0 = e.clientY; let moved = false;
  const mv = ev => { if (ev.pointerId !== e.pointerId) return; const dx = (ev.clientX - x0) / unitX, dy = (ev.clientY - y0) / unitY; if (Math.abs(dx) + Math.abs(dy) > .5) moved = true; move(dx, dy); };
  const cleanup = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel); };
  const cancel = ev => { if (ev.pointerId !== e.pointerId) return; cleanup(); if (moved) done(); };
  const up = ev => { if (ev.pointerId !== e.pointerId) return; cleanup(); if (moved) done(); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', cancel);
}
function startResize(e, o, d) {
  e.preventDefault();
  const c = e.target.dataset.c, { x, y, w, h } = o, r = w / h;
  drag(e, dx => {
    const nw = Math.max(20, c.includes('e') ? w + dx : w - dx), nh = nw / r;
    o.w = nw; o.h = nh; o.x = c.includes('w') ? x + w - nw : x; o.y = c.includes('n') ? y + h - nh : y; place(o, d);
  }, commit);
}
function startRotate(e, o, d) {
  e.preventDefault(); e.stopPropagation();
  const handle = e.target.closest && e.target.closest('[data-rotate]');
  try { if (handle && handle.setPointerCapture) handle.setPointerCapture(e.pointerId); } catch (_) { }
  const box = d.getBoundingClientRect(), cx = box.left + box.width / 2, cy = box.top + box.height / 2;
  const angle = ev => Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI;
  const startRotation = o.rotation || 0; let previous = angle(e), accumulated = 0, moved = false;
  const mv = ev => {
    if (ev.pointerId !== e.pointerId) return;
    const current = angle(ev), delta = ((current - previous + 540) % 360) - 180;
    accumulated += delta; previous = current;
    if (Math.abs(accumulated) > 3) moved = true;
    if (moved) {
      o.rotation = ((startRotation + accumulated) % 360 + 360) % 360;
      d.style.setProperty('--object-rotation', `${o.rotation}deg`);
      d.style.setProperty('--counter-rotation', `${-o.rotation}deg`);
      d.style.transform = `rotate(${o.rotation}deg)`;
    }
  };
  const cleanup = () => {
    removeEventListener('pointermove', mv);
    removeEventListener('pointerup', up);
    removeEventListener('pointercancel', cancel);
    if (handle) handle.removeEventListener('lostpointercapture', cancel);
  };
  const cancel = ev => {
    if (ev.pointerId !== e.pointerId) return;
    cleanup();
    if (moved) commit();
  };
  const up = ev => {
    if (ev.pointerId !== e.pointerId) return;
    cleanup();
    if (moved) commit(); else { o.rotation = (startRotation + 90) % 360; commit(); }
  };
  addEventListener('pointermove', mv);
  addEventListener('pointerup', up);
  addEventListener('pointercancel', cancel);
  if (handle) handle.addEventListener('lostpointercapture', cancel);
}
function select(id) { sel = id; markSel(); updUI(); }
function markSel() {
  document.querySelectorAll('.sel,.s-sel').forEach(x => x.classList.remove('sel', 's-sel'));
  if (sel) document.querySelectorAll(`[data-id="${sel}"]`).forEach(x => x.classList.add(x.closest('svg') ? 's-sel' : 'sel'));
}

/* ---------- text objects ---------- */
function beginEdit(o, d) {
  if (!d) return;
  d.contentEditable = 'true'; d.focus();
  const r = document.createRange(); r.selectNodeContents(d); r.collapse(false);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  d.onblur = () => endEdit(o, d);
}
function endEdit(o, d) {
  d.onblur = null; d.contentEditable = 'false';
  const t = d.innerText.replace(/\u00a0/g, ' ').replace(/\n+$/, ''), changed = t !== o.text; o.text = t;
  const drop = () => { S.objs = S.objs.filter(x => x !== o); sel = null; };
  if (o._fresh) {
    if ((!o.bg && !t.trim()) || (o.bg && t === o.orig)) { drop(); refresh(); } else commit();
  } else if (changed) { if (!o.bg && !t.trim()) drop(); commit(); }
}
function addText(pid, x, y) {
  if (document.activeElement && document.activeElement.isContentEditable) document.activeElement.blur();
  const o = { id: uid(), type: 'text', pg: pid, x, y: y - P.size * .6, text: '', size: P.size, color: P.tcolor, fam: P.fam, b: P.b, i: P.i, _fresh: true };
  S.objs.push(o); sel = o.id; setTool('select'); renderObjs();
  beginEdit(o, document.querySelector(`.ob[data-id="${o.id}"]`));
}
/* Existing text: one clickable box per text run; clicking swaps it for an editable overlay in a matching standard font. */
function editBoxes(id, el) {
  const m = meta[id], box = el.querySelector('.eb'); box.innerHTML = '';
  m.tc.items.forEach((it, k) => {
    if (!it.str.trim()) return;
    const t = pdfjsLib.Util.transform(m.vp.transform, it.transform), sz = Math.hypot(t[2], t[3]);
    const x = t[4], y = t[5] - sz * .95, b = document.createElement('div'); b.className = 'ei';
    Object.assign(b.style, { left: x * scale + 'px', top: y * scale + 'px', width: it.width * scale + 'px', height: sz * 1.25 * scale + 'px' });
    b.onclick = () => startEdit(id, k, it, x, y, sz);
    box.append(b);
  });
}
function startEdit(id, k, it, x, y, sz) {
  const key = id + ':' + k, m = meta[id]; let o = S.objs.find(q => q.key === key);
  if (!o) {
    const st = m.tc.styles[it.fontName] || {}; let fo = {}, fn = '';
    try { fo = m.page.commonObjs.get(it.fontName) || {}; fn = fo.name || fo.loadedName || ''; } catch (e) { }
    const face = `${fn} ${it.fontName} ${st.fontFamily || ''}`;
    o = {
      id: uid(), type: 'text', pg: id, key, x, y, text: it.str, orig: it.str, size: +sz.toFixed(1), color: '#000000', bg: '#ffffff', cw: it.width, ch: sz * 1.25,
      fam: /mono|courier/i.test(face) || st.fontFamily === 'monospace' ? 'Courier' : (/times|georgia|garamond|palatino|roman|minion/i.test(face) || st.fontFamily === 'serif') ? 'Times' : 'Helvetica',
      b: !!(fo.bold || fo.black || fo.isBold) || /bold|black|heavy|demi|semibold/i.test(face),
      i: !!(fo.italic || fo.isItalic || fo.italicAngle) || /italic|oblique/i.test(face), _fresh: true
    };
    S.objs.push(o); renderObjs();
  }
  select(o.id); beginEdit(o, document.querySelector(`.ob[data-id="${o.id}"]`));
}

/* ---------- capture layer: text & draw tools ---------- */
function bindCap(cap, pid) {
  cap.onmousedown = e => e.preventDefault();               // keep focus on the new text box
  cap.onpointerdown = e => {
    if (cap.dataset.drawing === 'true') return;
    const r = cap.getBoundingClientRect(), pos = ev => [+((ev.clientX - r.left) / scale).toFixed(1), +((ev.clientY - r.top) / scale).toFixed(1)];
    if (tool === 'text') return addText(pid, ...pos(e));
    if (tool !== 'draw') return;
    e.preventDefault(); cap.dataset.drawing = 'true';
    try { cap.setPointerCapture(e.pointerId); } catch (err) { }
    const pg = S.pages.find(p => p.id === pid), pts = [pos(e)];
    const svg = document.createElementNS(NS, 'svg'), pl = document.createElementNS(NS, 'polyline');
    svg.setAttribute('viewBox', `0 0 ${pg.w} ${pg.h}`);
    pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', P.dcolor); pl.setAttribute('stroke-width', P.dw);
    pl.setAttribute('stroke-linecap', 'round'); pl.setAttribute('stroke-linejoin', 'round');
    svg.append(pl); cap.append(svg);
    const draw = () => pl.setAttribute('points', pts.map(q => q.join(',')).join(' ')); draw();
    const mv = ev => {
      if (ev.pointerId !== e.pointerId) return;
      const samples = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
      samples.forEach(sample => pts.push(pos(sample))); draw();
    };
    const cleanup = () => {
      cap.removeEventListener('pointermove', mv); cap.removeEventListener('pointerup', up);
      cap.removeEventListener('pointercancel', cancel); cap.removeEventListener('lostpointercapture', cancel);
      delete cap.dataset.drawing;
    };
    const cancel = ev => {
      if (ev.pointerId !== e.pointerId) return;
      cleanup(); svg.remove();
    };
    const up = ev => {
      if (ev.pointerId !== e.pointerId) return;
      cleanup(); svg.remove();
      if (pts.length < 2) pts.push([pts[0][0] + .1, pts[0][1]]);
      const o = { id: uid(), type: 'draw', pg: pid, points: pts, color: P.dcolor, width: P.dw };
      S.objs.push(o); sel = o.id; commit();
    };
    cap.addEventListener('pointermove', mv); cap.addEventListener('pointerup', up);
    cap.addEventListener('pointercancel', cancel); cap.addEventListener('lostpointercapture', cancel);
  };
}

/* ---------- images ---------- */
async function loadImageAsset(file) {
  const url = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(file); });
  const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; }).catch(() => null);
  if (!im) throw new Error('That image could not be read.');
  let u = url, kind = /jpe?g/.test(file.type) ? 'jpg' : 'png';
  if (!/image\/(png|jpe?g)$/.test(file.type)) {            // gif/webp/svg/… → png
    const c = document.createElement('canvas'); c.width = im.naturalWidth || 400; c.height = im.naturalHeight || 300;
    c.getContext('2d').drawImage(im, 0, 0); u = c.toDataURL('image/png'); kind = 'png';
  }
  return { url: u, kind, width: im.naturalWidth || 400, height: im.naturalHeight || 300 };
}
function insertImageDataUrl(url, kind, naturalWidth, naturalHeight, preferredWidth = 180) {
  if (!S.pages.length) return;
  const key = uid(); imgs[key] = { url, kind: kind || 'png' };
  const pid = currentPage(), pg = S.pages.find(p => p.id === pid), el = pageEls.get(pid).getBoundingClientRect();
  const w = Math.min(preferredWidth, pg.w * .5), h = w * naturalHeight / naturalWidth;
  const y = Math.min(Math.max(20, (innerHeight * .32 - el.top) / scale), Math.max(20, pg.h - h - 20));
  const o = { id: uid(), type: 'image', pg: pid, key, x: (pg.w - w) / 2, y, w, h, rotation: 0 };
  S.objs.push(o); sel = o.id; setTool('select'); commit();
}
async function addImage(file) {
  if (!S.pages.length) return;
  let asset;
  try { asset = await loadImageAsset(file); } catch (err) { return notify(err.message, 'err'); }
  insertImageDataUrl(asset.url, asset.kind, asset.width, asset.height, 220);
}
async function addImagePage(file) {
  let asset;
  try { asset = await loadImageAsset(file); } catch (err) { return notify(err.message, 'err'); }
  const { url, kind, width: naturalWidth, height: naturalHeight } = asset;
  const fit = Math.min(595 / naturalWidth, 842 / naturalHeight);
  const w = naturalWidth * fit, h = naturalHeight * fit;
  const page = { id: uid(), src: 0, w, h, baseW: w, baseH: h, vrot: 0 };
  const key = uid(); imgs[key] = { url, kind };
  S.pages.push(page);
  const o = { id: uid(), type: 'image', pg: page.id, key, x: 0, y: 0, w, h, rotation: 0 };
  S.objs.push(o); sel = o.id; setTool('select'); commit();
  requestAnimationFrame(() => pageEls.get(page.id)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  notify('Image added as a new page.', 'ok');
}

/* ---------- toolbar / UI ---------- */
function setTool(t) {
  tool = t; document.body.dataset.tool = t;
  document.querySelectorAll('[data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === t));
}
function updUI() {
  $('#undo').disabled = hi <= 0; $('#redo').disabled = hi >= hist.length - 1;
  $('#del').disabled = !sel; $('#zl').textContent = Math.round(scale * 80) + '%';
  const o = S.objs.find(x => x.id === sel);
  if (o && o.type === 'text') {
    $('#fam').value = o.fam; $('#size').value = Math.round(o.size); $('#tcolor').value = o.color;
    $('#bold').classList.toggle('on', o.b); $('#ital').classList.toggle('on', o.i);
  } else { $('#bold').classList.toggle('on', P.b); $('#ital').classList.toggle('on', P.i); }
  if (o && o.type === 'draw') { $('#dcolor').value = o.color; $('#dw').value = o.width; }
}
const MAP = { text: { fam: 'fam', size: 'size', tcolor: 'color', b: 'b', i: 'i' }, draw: { dcolor: 'color', dw: 'width' } };
function setProp(k, v) {
  P[k] = v; const o = S.objs.find(x => x.id === sel);
  if (o && MAP[o.type] && MAP[o.type][k]) { o[MAP[o.type][k]] = v; commit(); } else updUI();
}
function delSel() { if (!sel) return; S.objs = S.objs.filter(o => o.id !== sel); sel = null; commit(); }
function copySel() {
  const o = S.objs.find(x => x.id === sel); if (o) clipboardObj = JSON.parse(JSON.stringify(o));
}
function pasteCopy() {
  if (!clipboardObj) return;
  const o = JSON.parse(JSON.stringify(clipboardObj)); o.id = uid();
  const target = lastPointer && pagePointAt(lastPointer.x, lastPointer.y);
  if (target) {
    o.pg = target.pg;
    if (o.type === 'draw') {
      const xs = o.points.map(p => p[0]), ys = o.points.map(p => p[1]);
      const dx = target.x - (Math.min(...xs) + Math.max(...xs)) / 2;
      const dy = target.y - (Math.min(...ys) + Math.max(...ys)) / 2;
      o.points = o.points.map(([x, y]) => [x + dx, y + dy]);
    } else if (o.type === 'image') { o.x = target.x - o.w / 2; o.y = target.y - o.h / 2; }
    else { o.x = target.x; o.y = target.y; }
  } else if (o.type === 'draw') o.points = o.points.map(([x, y]) => [x + 18, y + 18]);
  else { o.x += 18; o.y += 18; }
  S.objs.push(o); sel = o.id; commit();
}
function pagePointAt(clientX, clientY) {
  for (const [id, el] of pageEls) {
    const page = el.querySelector('.page'), r = page.getBoundingClientRect();
    if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom)
      return { pg: id, x: (clientX - r.left) / scale, y: (clientY - r.top) / scale };
  }
  return null;
}
function applyRename(value) {
  const name = (value || '').trim().replace(/\.pdf$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/g, '').slice(0, 120);
  if (!name) { notify('Enter a valid PDF name.', 'warn'); return false; }
  fname = name; $('#fname').textContent = `${name}.pdf`;
  notify(`Renamed to ${name}.pdf`, 'ok', 2200);
  return true;
}
function renamePdf() {
  if (typeof window.FolioOpenRename === 'function') {
    window.FolioOpenRename(fname, applyRename);
    return;
  }
  const value = prompt('Name for downloaded PDF', fname); if (value === null) return;
  applyRename(value);
}
function setScale(s, manual = true) {
  if (manual) fitToViewport = false;
  scale = Math.min(2.5, Math.max(.5, s)); pageEls.forEach(e => { io.unobserve(e); e.remove(); }); pageEls.clear(); refresh();
}
let resizeTimer;
addEventListener('resize', () => {
  if (!fitToViewport || !S.pages.length) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const next = fittedScale(S.pages[0]);
    if (Math.abs(next - scale) > .01) setScale(next, false);
  }, 120);
});
$('#open').onclick = $('#open2').onclick = () => $('#fileIn').click();
$('#new').onclick = $('#new2').onclick = newBlank;
$('#rename').onclick = renamePdf;
$('#pageJump').addEventListener('change', goToPage);
$('#pageJump').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); goToPage(); }
});
$('#pageJump').addEventListener('blur', updatePageNav);
if ($('#prevPageBtn')) $('#prevPageBtn').addEventListener('click', () => {
  if (!S.pages.length) return;
  const idx = Math.max(0, S.pages.findIndex(p => p.id === currentPage()));
  if (idx > 0) { $('#pageJump').value = idx; goToPage(); }
});
if ($('#nextPageBtn')) $('#nextPageBtn').addEventListener('click', () => {
  if (!S.pages.length) return;
  const idx = Math.max(0, S.pages.findIndex(p => p.id === currentPage()));
  if (idx < S.pages.length - 1) { $('#pageJump').value = idx + 2; goToPage(); }
});
$('#fileIn').onchange = e => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; };
$('#img').onclick = () => $('#imgIn').click();
$('#imgIn').onchange = e => { if (e.target.files[0]) addImage(e.target.files[0]); e.target.value = ''; };
$('#imgPage').onclick = () => $('#imgPageIn').click();
$('#imgPageIn').onchange = e => { if (e.target.files[0]) addImagePage(e.target.files[0]); e.target.value = ''; };
$('#blank').onclick = () => addBlank(null);
$('#del').onclick = delSel; $('#undo').onclick = undo; $('#redo').onclick = redo;
$('#zin').onclick = () => setScale(scale + .25); $('#zout').onclick = () => setScale(scale - .25);
$('#dl').onclick = exportPdf;
document.querySelectorAll('[data-t]').forEach(b => b.onclick = () => setTool(b.dataset.t));
$('#fam').onchange = e => setProp('fam', e.target.value);
$('#size').onchange = e => setProp('size', Math.min(200, Math.max(4, +e.target.value || 14)));
$('#bold').onclick = () => setProp('b', !(S.objs.find(x => x.id === sel && x.type === 'text') || P).b);
$('#ital').onclick = () => setProp('i', !(S.objs.find(x => x.id === sel && x.type === 'text') || P).i);
$('#tcolor').onchange = e => setProp('tcolor', e.target.value);
$('#dcolor').onchange = e => setProp('dcolor', e.target.value);
$('#dw').onchange = e => setProp('dw', +e.target.value);
$('#doc').addEventListener('pointerdown', e => { if (!e.target.closest('.ob') && !(e.target.dataset && e.target.dataset.id)) { sel = null; markSel(); updUI(); } });
addEventListener('keydown', e => {
  const a = document.activeElement, typing = a && (a.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(a.tagName));
  const inModal = !!document.querySelector('.modal-backdrop:not([hidden])');
  if (inModal) return;
  const isView = document.body.classList.contains('mode-view');
  const mod = e.ctrlKey || e.metaKey;

  if (mod && !typing && (e.key === '=' || e.key === '+') && S.pages.length) { e.preventDefault(); setScale(scale + .25); return; }
  if (mod && !typing && e.key === '-' && S.pages.length) { e.preventDefault(); setScale(scale - .25); return; }
  if (mod && !typing && e.key === '0' && S.pages.length) { e.preventDefault(); setScale(1.25); return; }
  if (!typing && !mod && (e.key === '[' || e.key === ']') && S.pages.length) {
    const idx = Math.max(0, S.pages.findIndex(p => p.id === currentPage()));
    const next = e.key === '[' ? idx - 1 : idx + 1;
    if (next >= 0 && next < S.pages.length) { e.preventDefault(); $('#pageJump').value = next + 1; goToPage(); }
    return;
  }

  if (isView) return;
  if (mod && !typing && e.key.toLowerCase() === 'c' && sel && getSelection().isCollapsed) { copySel(); if (clipboardObj) { e.preventDefault(); notify('Copied selection.', 'info', 1400); } }
  else if (mod && !typing && e.key.toLowerCase() === 'v' && clipboardObj) { e.preventDefault(); pasteCopy(); }
  else if (mod && !typing && /^[zy]$/i.test(e.key)) { e.preventDefault(); (e.key.toLowerCase() === 'y' || e.shiftKey) ? redo() : undo(); }
  else if (!typing && sel && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); delSel(); }
  else if (e.key === 'Escape' && !typing) { sel = null; markSel(); updUI(); setTool('select'); }
});
let dragDepth = 0;
const dropOverlay = $('#dropOverlay');
addEventListener('dragenter', e => {
  if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
  dragDepth++;
  if (dropOverlay) dropOverlay.classList.add('show');
});
addEventListener('dragover', e => e.preventDefault());
addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth && dropOverlay) dropOverlay.classList.remove('show');
});
addEventListener('drop', e => {
  e.preventDefault();
  dragDepth = 0;
  if (dropOverlay) dropOverlay.classList.remove('show');
  const f = e.dataTransfer.files[0];
  if (f && /pdf$/i.test(f.type + f.name)) openFile(f);
  else if (f && /^image\//i.test(f.type) && S.pages.length) {
    addImage(f);
    notify('Image placed on current page.', 'ok', 2000);
  }
});
addEventListener('pointermove', e => { lastPointer = { x: e.clientX, y: e.clientY }; });
addEventListener('pointerdown', e => { lastPointer = { x: e.clientX, y: e.clientY }; });
addEventListener('beforeunload', e => { if (hi > 0) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- export ---------- */
async function exportPdf() {
  const { PDFDocument, StandardFonts, rgb, LineCapStyle, degrees } = PDFLib;
  const btn = $('#dl'); btn.disabled = true; btn.setAttribute('aria-label', 'Saving PDF'); btn.dataset.tip = 'Saving PDF…';
  try {
    const out = await PDFDocument.create(), src = srcBytes ? await PDFDocument.load(srcBytes, { ignoreEncryption: true }) : null;
    const need = [...new Set(S.pages.filter(p => p.src).map(p => p.src - 1))], copied = {};
    if (src && need.length) (await out.copyPages(src, need)).forEach((pg, i) => copied[need[i]] = pg);
    const fonts = {}, FN = { Helvetica: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'], Times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'], Courier: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'] };
    const font = async o => { const n = FN[o.fam][(o.b ? 1 : 0) + (o.i ? 2 : 0)]; return fonts[n] || (fonts[n] = await out.embedFont(StandardFonts[n])); };
    const col = h => { const n = parseInt(h.slice(1), 16); return rgb((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255); };
    const embedded = {}; let skipped = 0;
    for (const p of S.pages) {
      const page = p.src && copied[p.src - 1] ? out.addPage(copied[p.src - 1]) : out.addPage([p.w, p.h]);
      if (p.vrot) {
        const curRot = page.getRotation ? page.getRotation().angle : 0;
        page.setRotation(degrees(((curRot + p.vrot) % 360 + 360) % 360));
      }
      const os = S.objs.filter(o => o.pg === p.id); if (!os.length) continue;
      if (p.rot) { skipped++; continue; }
      const m = meta[p.id], conv = (x, y) => p.src && m ? m.vp.convertToPdfPoint(x, y) : [x, p.h - y];
      for (const o of os) {
        if (o.type === 'draw') {
          for (let k = 1; k < o.points.length; k++) {
            const [x1, y1] = conv(...o.points[k - 1]), [x2, y2] = conv(...o.points[k]);
            page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: o.width, color: col(o.color), lineCap: LineCapStyle.Round });
          }
        } else if (o.type === 'image') {
          const im = imgs[o.key];
          if (!embedded[o.key]) {
            const bytes = Uint8Array.from(atob(im.url.split(',')[1]), c => c.charCodeAt(0));
            embedded[o.key] = im.kind === 'jpg' ? await out.embedJpg(bytes) : await out.embedPng(bytes);
          }
          const [a, b] = conv(o.x, o.y + o.h);
          page.drawImage(embedded[o.key], { x: a, y: b, width: o.w, height: o.h, rotate: degrees(o.rotation || 0) });
        } else if (o.type === 'text') {
          const f = await font(o);
          const lines = o.text.split('\n').map(l => [...l].map(c => { try { f.encodeText(c); return c; } catch (e) { return '?'; } }).join(''));
          if (o.bg) {
            const w = Math.max(o.cw || 0, ...lines.map(l => f.widthOfTextAtSize(l, o.size))), h = Math.max(o.ch || 0, lines.length * o.size * 1.2);
            const [a, b] = conv(o.x, o.y + h);
            page.drawRectangle({ x: a - 1.5, y: b - 1.5, width: w + 3, height: h + 3, color: col(o.bg) });
          }
          lines.forEach((l, k) => {
            if (!l) return; const [a, b] = conv(o.x, o.y + o.size * .95 + k * o.size * 1.2);
            page.drawText(l, { x: a, y: b, size: o.size, font: f, color: col(o.color) });
          });
        }
      }
    }
    let outBytes = new Uint8Array(await out.save());
    let suffix = '';
    if (sessionLockPw && window.FolioQpdf) {
      const keep = window.FolioDownloadMode ? window.FolioDownloadMode() : 'keep';
      if (keep === 'keep') {
        outBytes = await window.FolioQpdf.encryptPdf(outBytes, sessionLockPw, sessionLockPw, { print: true, modify: true, extract: true });
      } else {
        suffix = '_unlocked';
      }
    }
    const blob = new Blob([outBytes], { type: 'application/pdf' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = fname + suffix + '.pdf'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    if (skipped) notify(`${skipped} rotated page(s) were saved without your edits.`, 'warn', 4500);
    else notify(`Saved ${fname}${suffix}.pdf`, 'ok', 2600);
  } catch (err) { notify('Could not save the PDF: ' + err.message, 'err', 4500); }
  btn.disabled = false; btn.setAttribute('aria-label', 'Download PDF'); btn.dataset.tip = 'Download PDF';
}
updUI();
window.FolioEditor = {
  getState: () => ({
    pages: S.pages.map(p => ({ id: p.id, w: p.w, h: p.h, rot: ((p.rot || 0) + (p.vrot || 0) + 360) % 360, vrot: p.vrot || 0, src: p.src })),
    currentId: S.pages.length ? currentPage() : null,
    scale,
    hasDoc: S.pages.length > 0,
    locked: !!sessionLockPw
  }),
  getPageObj: id => meta[id]?.page || null,
  loadUnlockedBytes: (bytes, name, lockPw) => loadPdfBytes(bytes, name, lockPw),
  rotatePage: (id, deg, abs) => rotatePageBy(id, deg, abs),
  insertImageDataUrl: (url, kind, w, h, prefW) => insertImageDataUrl(url, kind, w, h, prefW),
  fitWidth: () => {
    if (!S.pages.length) return;
    const p = S.pages.find(x => x.id === currentPage()) || S.pages[0];
    const docEl = $('#doc');
    const avail = Math.max(240, (docEl ? docEl.clientWidth : innerWidth) - 36);
    setScale(Math.min(2.5, Math.max(0.5, avail / p.w)), true);
  },
  fitPage: () => {
    if (!S.pages.length) return;
    const p = S.pages.find(x => x.id === currentPage()) || S.pages[0];
    const topH = $('#top') ? $('#top').getBoundingClientRect().height : 64;
    const docEl = $('#doc');
    const availW = Math.max(240, (docEl ? docEl.clientWidth : innerWidth) - 36);
    const availH = Math.max(240, innerHeight - topH - 56);
    setScale(Math.min(2.5, Math.max(0.5, Math.min(availW / p.w, availH / p.h))), true);
  },
  jumpToPage: n => {
    const input = $('#pageJump');
    if (!input || !S.pages.length) return;
    input.value = Math.max(1, Math.min(S.pages.length, n));
    goToPage();
  }
};
