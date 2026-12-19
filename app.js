'use strict';
/* Folio – browser PDF editor. pdf.js renders & reads text; pdf-lib writes the edited file.
   All coordinates in S.objs are PDF points, measured from the page's top-left. */
pdfjsLib.GlobalWorkerOptions.workerSrc = window.WORKER_SRC || 'vendor/pdf.worker.min.js';
const $ = s => document.querySelector(s), uid = () => Math.random().toString(36).slice(2, 9);
const NS = 'http://www.w3.org/2000/svg';
const S = { pages: [], objs: [] };                       // undoable state
const P = { fam: 'Helvetica', size: 14, tcolor: '#111111', b: false, i: false, dcolor: '#e11d48', dw: 3, hcolor: '#ffe14d' };
const FF = { Helvetica: 'Helvetica,Arial,sans-serif', Times: '"Times New Roman",Times,serif', Courier: '"Courier New",Courier,monospace' };
const imgs = {}, meta = {}, pageEls = new Map();
let srcBytes = null, scale = 1.25, tool = 'select', sel = null, hist = [], hi = -1, fname = 'document';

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
function refresh() { syncPages(); renderObjs(); updUI(); }

/* ---------- opening documents ---------- */
async function openFile(file) {
  try {
    srcBytes = new Uint8Array(await file.arrayBuffer());
    const doc = await pdfjsLib.getDocument({ data: srcBytes.slice() }).promise;
    resetDoc(); S.pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const pg = await doc.getPage(n), vp = pg.getViewport({ scale: 1 }), id = uid();
      meta[id] = { page: pg, vp };
      S.pages.push({ id, src: n, w: vp.width, h: vp.height, rot: vp.rotation });
    }
    fname = file.name.replace(/\.pdf$/i, ''); $('#fname').textContent = file.name;
    hist = [snap()]; hi = 0; refresh();
  } catch (err) {
    alert('This file could not be opened. It may be damaged or password-protected.\n\n' + err.message);
  }
}
function newBlank() {
  srcBytes = null; resetDoc(); fname = 'blank'; $('#fname').textContent = 'Untitled.pdf';
  S.pages = [{ id: uid(), src: 0, w: 595, h: 842 }]; hist = [snap()]; hi = 0; refresh();
}
function resetDoc() {
  S.objs = []; sel = null; pageEls.forEach(e => e.remove()); pageEls.clear();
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
  });
  document.body.classList.toggle('nodoc', !S.pages.length);
}
function buildPage(p) {
  const el = document.createElement('section');
  el.className = 'pw'; el.dataset.id = p.id; el.style.width = p.w * scale + 'px';
  el.innerHTML = `<div class="ph"><span class="pn"></span><span><button class="icon-btn page-action" data-a="add" aria-label="Add blank page after" data-tip="Add blank page after"><svg viewBox="0 0 24 24"><path d="M6 3h8l5 5v13H6zM14 3v6h5M12 12v6m-3-3h6"/></svg></button><button class="icon-btn page-action" data-a="del" aria-label="Delete page" data-tip="Delete page"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"/></svg></button></span></div>
  <div class="page" style="width:${p.w * scale}px;height:${p.h * scale}px">${p.src ? '<canvas></canvas>' : ''}<div class="textLayer"></div><div class="ov"></div><div class="eb"></div><div class="cap"></div></div>`;
  el.querySelector('.ph').onclick = e => { const a = e.target.dataset.a; if (a === 'add') addBlank(p.id); if (a === 'del') delPage(p.id); };
  bindCap(el.querySelector('.cap'), p.id);
  if (p.src) io.observe(el);
  return el;
}
async function paint(id) {
  const el = pageEls.get(id), m = meta[id]; if (!el || !m) return;
  try {
    const vp = m.page.getViewport({ scale }), c = el.querySelector('canvas'), r = window.devicePixelRatio || 1;
    c.width = vp.width * r; c.height = vp.height * r; c.style.width = vp.width + 'px'; c.style.height = vp.height + 'px';
    await m.page.render({ canvasContext: c.getContext('2d'), viewport: vp, transform: r === 1 ? null : [r, 0, 0, r, 0, 0] }).promise;
    m.tc = m.tc || await m.page.getTextContent();
    const textTask = pdfjsLib.renderTextLayer({ textContent: m.tc, container: el.querySelector('.textLayer'), viewport: vp, textDivs: [] });
    if (textTask && textTask.promise) await textTask.promise;
    editBoxes(id, el);
  } catch (e) { console.warn('Page render failed', e); }
}

/* ---------- page operations ---------- */
function addBlank(afterId) {
  if (!S.pages.length) return;
  const ref = S.pages.find(p => p.id === afterId) || S.pages[S.pages.length - 1];
  const np = { id: uid(), src: 0, w: ref.w, h: ref.h };
  const i = afterId ? S.pages.findIndex(p => p.id === afterId) + 1 : S.pages.length;
  S.pages.splice(i, 0, np); commit();
  pageEls.get(np.id).scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function delPage(id) {
  if (S.pages.length < 2) return alert('A PDF needs at least one page.');
  S.pages = S.pages.filter(p => p.id !== id); S.objs = S.objs.filter(o => o.pg !== id); commit();
}
function currentPage() {
  const mid = innerHeight / 2; let best = S.pages[0].id, bd = 1e9;
  for (const [id, el] of pageEls) { const r = el.getBoundingClientRect(), d = Math.abs((r.top + r.bottom) / 2 - mid); if (d < bd) { bd = d; best = id; } }
  return best;
}

/* ---------- objects: render ---------- */
function renderObjs() {
  for (const [id, el] of pageEls) {
    const ov = el.querySelector('.ov'), pg = S.pages.find(p => p.id === id); if (!pg) continue;
    ov.innerHTML = '';
    const os = S.objs.filter(o => o.pg === id), svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${pg.w} ${pg.h}`);
    svg.innerHTML = os.map(o =>
      o.type === 'hl' ? `<rect data-id="${o.id}" x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${o.color}" fill-opacity=".45" style="mix-blend-mode:multiply"/>` :
      o.type === 'draw' ? `<polyline data-id="${o.id}" points="${o.points.map(q => q.join(',')).join(' ')}" fill="none" stroke="${o.color}" stroke-width="${o.width}" stroke-linecap="round" stroke-linejoin="round"/>` : '').join('');
    svg.onpointerdown = e => { const sid = e.target.dataset && e.target.dataset.id; if (sid) { e.stopPropagation(); select(sid); } };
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
    if (e.target.closest('[data-rotate]')) { e.preventDefault(); rotateSel(); return; }
    if (e.target.dataset.c) return startResize(e, o, d);
    const x0 = o.x, y0 = o.y;
    drag(e, (dx, dy) => { o.x = x0 + dx; o.y = y0 + dy; place(o, d); }, commit);
  };
  return d;
}
function drag(e, move, done) {
  const sx = e.clientX, sy = e.clientY; let moved = false;
  const mv = ev => { const dx = (ev.clientX - sx) / scale, dy = (ev.clientY - sy) / scale; if (Math.abs(dx) + Math.abs(dy) > .5) moved = true; move(dx, dy); };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) done(); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function startResize(e, o, d) {
  e.preventDefault();
  const c = e.target.dataset.c, { x, y, w, h } = o, r = w / h;
  drag(e, dx => {
    const nw = Math.max(20, c.includes('e') ? w + dx : w - dx), nh = nw / r;
    o.w = nw; o.h = nh; o.x = c.includes('w') ? x + w - nw : x; o.y = c.includes('n') ? y + h - nh : y; place(o, d);
  }, commit);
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
    const st = m.tc.styles[it.fontName] || {}; let fn = '';
    try { fn = m.page.commonObjs.get(it.fontName).name || ''; } catch (e) { }
    o = {
      id: uid(), type: 'text', pg: id, key, x, y, text: it.str, orig: it.str, size: +sz.toFixed(1), color: '#000000', bg: '#ffffff', cw: it.width, ch: sz * 1.25,
      fam: /mono|courier/i.test(fn) || st.fontFamily === 'monospace' ? 'Courier' : (/times|georgia|garamond|palatino|roman|minion/i.test(fn) || st.fontFamily === 'serif') ? 'Times' : 'Helvetica',
      b: /bold|black|heavy/i.test(fn), i: /italic|oblique/i.test(fn), _fresh: true
    };
    S.objs.push(o); renderObjs();
  }
  select(o.id); beginEdit(o, document.querySelector(`.ob[data-id="${o.id}"]`));
}

/* ---------- capture layer: text & draw tools ---------- */
function bindCap(cap, pid) {
  cap.onmousedown = e => e.preventDefault();               // keep focus on the new text box
  cap.onpointerdown = e => {
    const r = cap.getBoundingClientRect(), pos = ev => [+((ev.clientX - r.left) / scale).toFixed(1), +((ev.clientY - r.top) / scale).toFixed(1)];
    if (tool === 'text') return addText(pid, ...pos(e));
    if (tool !== 'draw') return;
    e.preventDefault(); cap.setPointerCapture(e.pointerId);
    const pg = S.pages.find(p => p.id === pid), pts = [pos(e)];
    const svg = document.createElementNS(NS, 'svg'), pl = document.createElementNS(NS, 'polyline');
    svg.setAttribute('viewBox', `0 0 ${pg.w} ${pg.h}`);
    pl.setAttribute('fill', 'none'); pl.setAttribute('stroke', P.dcolor); pl.setAttribute('stroke-width', P.dw);
    pl.setAttribute('stroke-linecap', 'round'); pl.setAttribute('stroke-linejoin', 'round');
    svg.append(pl); cap.append(svg);
    const draw = () => pl.setAttribute('points', pts.map(q => q.join(',')).join(' ')); draw();
    const mv = ev => { pts.push(pos(ev)); draw(); };
    const up = () => {
      cap.removeEventListener('pointermove', mv); cap.removeEventListener('pointerup', up); svg.remove();
      if (pts.length < 2) pts.push([pts[0][0] + .1, pts[0][1]]);
      const o = { id: uid(), type: 'draw', pg: pid, points: pts, color: P.dcolor, width: P.dw };
      S.objs.push(o); sel = o.id; commit();
    };
    cap.addEventListener('pointermove', mv); cap.addEventListener('pointerup', up);
  };
}

/* ---------- highlight: turn a text selection into highlight boxes ---------- */
document.addEventListener('mouseup', () => {
  if (tool !== 'hl') return;
  setTimeout(() => {
    const s = getSelection(); if (!s || s.isCollapsed || !s.rangeCount) return;
    const anchor = s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement);
    const focus = s.focusNode && (s.focusNode.nodeType === 1 ? s.focusNode : s.focusNode.parentElement);
    if (!(anchor && anchor.closest('.textLayer')) && !(focus && focus.closest('.textLayer'))) return;
    const out = [];
    for (let k = 0; k < s.rangeCount; k++) {
      const rng = s.getRangeAt(k);
      document.querySelectorAll('.textLayer span').forEach(sp => {
        const tn = sp.firstChild; if (!tn || tn.nodeType !== 3 || !rng.intersectsNode(sp)) return;
        const r2 = document.createRange(); r2.selectNodeContents(tn);
        if (tn === rng.startContainer) r2.setStart(tn, rng.startOffset);
        if (tn === rng.endContainer) r2.setEnd(tn, rng.endOffset);
        const pw = sp.closest('.pw'), pr = pw.querySelector('.page').getBoundingClientRect();
        for (const b of r2.getClientRects()) {
          if (b.width < 1 || b.height < 1) continue;
          out.push({ id: uid(), type: 'hl', pg: pw.dataset.id, x: (b.left - pr.left) / scale, y: (b.top - pr.top) / scale, w: b.width / scale, h: b.height / scale, color: P.hcolor });
        }
      });
    }
    s.removeAllRanges(); if (out.length) { S.objs.push(...out); commit(); }
  }, 0);
});

/* ---------- images ---------- */
async function addImage(file) {
  if (!S.pages.length) return;
  const url = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(file); });
  const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; }).catch(() => null);
  if (!im) return alert('That image could not be read.');
  let u = url, kind = /jpe?g/.test(file.type) ? 'jpg' : 'png';
  if (!/image\/(png|jpe?g)$/.test(file.type)) {            // gif/webp/svg/… → png
    const c = document.createElement('canvas'); c.width = im.naturalWidth || 400; c.height = im.naturalHeight || 300;
    c.getContext('2d').drawImage(im, 0, 0); u = c.toDataURL('image/png'); kind = 'png';
  }
  const key = uid(); imgs[key] = { url: u, kind };
  const pid = currentPage(), pg = S.pages.find(p => p.id === pid), el = pageEls.get(pid).getBoundingClientRect();
  const w = Math.min(220, pg.w * .5), h = w * (im.naturalHeight || 1) / (im.naturalWidth || 1);
  const y = Math.min(Math.max(20, (innerHeight * .3 - el.top) / scale), Math.max(20, pg.h - h - 20));
  const o = { id: uid(), type: 'image', pg: pid, key, x: (pg.w - w) / 2, y, w, h, rotation: 0 };
  S.objs.push(o); sel = o.id; setTool('select'); commit();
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
  if (o && o.type === 'hl') $('#hcolor').value = o.color;
}
const MAP = { text: { fam: 'fam', size: 'size', tcolor: 'color', b: 'b', i: 'i' }, draw: { dcolor: 'color', dw: 'width' }, hl: { hcolor: 'color' } };
function setProp(k, v) {
  P[k] = v; const o = S.objs.find(x => x.id === sel);
  if (o && MAP[o.type] && MAP[o.type][k]) { o[MAP[o.type][k]] = v; commit(); } else updUI();
}
function delSel() { if (!sel) return; S.objs = S.objs.filter(o => o.id !== sel); sel = null; commit(); }
function rotateSel() {
  const o = S.objs.find(x => x.id === sel && x.type === 'image'); if (!o) return;
  o.rotation = ((o.rotation || 0) + 90) % 360; commit();
}
function setScale(s) {
  scale = Math.min(2.5, Math.max(.5, s)); pageEls.forEach(e => { io.unobserve(e); e.remove(); }); pageEls.clear(); refresh();
}
$('#open').onclick = $('#open2').onclick = () => $('#fileIn').click();
$('#new').onclick = $('#new2').onclick = newBlank;
$('#fileIn').onchange = e => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; };
$('#img').onclick = () => $('#imgIn').click();
$('#imgIn').onchange = e => { if (e.target.files[0]) addImage(e.target.files[0]); e.target.value = ''; };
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
$('#hcolor').onchange = e => setProp('hcolor', e.target.value);
$('#doc').addEventListener('pointerdown', e => { if (!e.target.closest('.ob') && !(e.target.dataset && e.target.dataset.id)) { sel = null; markSel(); updUI(); } });
addEventListener('keydown', e => {
  const a = document.activeElement, typing = a && (a.isContentEditable || /INPUT|SELECT|TEXTAREA/.test(a.tagName));
  if ((e.ctrlKey || e.metaKey) && !typing && /^[zy]$/i.test(e.key)) { e.preventDefault(); (e.key.toLowerCase() === 'y' || e.shiftKey) ? redo() : undo(); }
  else if (!typing && sel && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); delSel(); }
  else if (e.key === 'Escape' && !typing) { sel = null; markSel(); updUI(); setTool('select'); }
});
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f && /pdf$/i.test(f.type + f.name)) openFile(f); });
addEventListener('beforeunload', e => { if (hi > 0) { e.preventDefault(); e.returnValue = ''; } });

/* ---------- export ---------- */
async function exportPdf() {
  const { PDFDocument, StandardFonts, rgb, LineCapStyle, BlendMode, degrees } = PDFLib;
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
      const os = S.objs.filter(o => o.pg === p.id); if (!os.length) continue;
      if (p.rot) { skipped++; continue; }
      const m = meta[p.id], conv = (x, y) => p.src && m ? m.vp.convertToPdfPoint(x, y) : [x, p.h - y];
      for (const o of os) {
        if (o.type === 'hl') {
          const [a, b] = conv(o.x, o.y + o.h);
          page.drawRectangle({ x: a, y: b, width: o.w, height: o.h, color: col(o.color), opacity: .7, blendMode: BlendMode.Multiply });
        } else if (o.type === 'draw') {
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
    const blob = new Blob([await out.save()], { type: 'application/pdf' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = fname + '-edited.pdf'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    if (skipped) alert(skipped + ' rotated page(s) were saved without your edits (rotated pages are not supported yet).');
  } catch (err) { alert('Could not save the PDF.\n\n' + err.message); }
  btn.disabled = false; btn.setAttribute('aria-label', 'Download PDF'); btn.dataset.tip = 'Download PDF';
}
updUI();
