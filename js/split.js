'use strict';
(() => {
  pdfjsLib.GlobalWorkerOptions.workerSrc = window.WORKER_SRC || '../vendor/pdf.worker.min.js';
  const $ = s => document.querySelector(s);

  const dropZone = $('#dropZone');
  const lockGate = $('#lockGate');
  const workArea = $('#workArea');
  const fileIn = $('#pdfFileIn');
  const thumbGrid = $('#thumbGrid');
  const rangeInput = $('#rangeInput');
  const rangeErr = $('#rangeErr');
  const exportBtn = $('#exportBtn');
  const progressWrap = $('#progressWrap');
  const doneBox = $('#doneBox');

  let rawBytes = null;      // Unlocked bytes used for splitting & rendering
  let pendingLocked = null; // Holds locked file until password unlocks it
  let pendingName = 'document.pdf';
  let pdfDoc = null;
  let pageCount = 0;
  let baseName = 'document';
  let selected = new Set(); // 1-based page numbers
  let cardEls = new Map();

  let outType = 'pdf';      // 'pdf' | 'image'
  let pdfMode = 'single';   // 'single' | 'split'
  let imgFmt = 'png';       // 'png' | 'jpg' | 'jpeg'
  let imgDpi = 150;
  let busy = false;
  let cancelled = false;

  const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }
  function sanitizeName(name, fallback) {
    const clean = (name || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\.pdf$/i, '');
    return clean || fallback;
  }
  function triggerDownload(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 6000);
  }
  function setProgress(pct, text) {
    const c = Math.max(0, Math.min(100, Math.round(pct)));
    $('#progressFill').style.width = `${c}%`;
    $('#progressPct').textContent = `${c}%`;
    $('#progressText').textContent = text;
  }
  function setBusy(state) {
    busy = state;
    progressWrap.hidden = !state;
    exportBtn.disabled = state || selected.size === 0;
    $('#changeBtn').disabled = state;
    $('#selectAllBtn').disabled = state;
    $('#clearBtn').disabled = state;
    $('#burstBtn').disabled = state;
    rangeInput.disabled = state;
  }

  /* ---------- range parsing & formatting ---------- */
  function formatRanges(nums) {
    const sorted = [...nums].sort((a, b) => a - b);
    if (!sorted.length) return '';
    const parts = [];
    let start = sorted[0], prev = sorted[0];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] === prev + 1) {
        prev = sorted[i];
      } else {
        parts.push(start === prev ? `${start}` : `${start}-${prev}`);
        start = prev = sorted[i];
      }
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    return parts.join(', ');
  }

  function parseRanges(text, maxPage) {
    const trimmed = text.trim();
    if (!trimmed) return { ok: true, set: new Set() };
    const result = new Set();
    const tokens = trimmed.split(',').map(t => t.trim()).filter(Boolean);
    for (const tok of tokens) {
      if (/^\d+$/.test(tok)) {
        const n = parseInt(tok, 10);
        if (n < 1 || n > maxPage) return { ok: false, error: `Page ${n} is out of range (1–${maxPage}).` };
        result.add(n);
      } else if (/^(\d+)\s*-\s*(\d+)$/.test(tok)) {
        const m = tok.match(/^(\d+)\s*-\s*(\d+)$/);
        let a = parseInt(m[1], 10), b = parseInt(m[2], 10);
        if (a < 1 || b < 1 || a > maxPage || b > maxPage) {
          return { ok: false, error: `Range ${tok} must be between 1 and ${maxPage}.` };
        }
        if (a > b) [a, b] = [b, a];
        for (let n = a; n <= b; n++) result.add(n);
      } else {
        return { ok: false, error: `Invalid range token: "${tok}". Use e.g. 1, 3-5, 8.` };
      }
    }
    return { ok: true, set: result };
  }

  function syncUI(updateRangeText = true) {
    for (const [n, el] of cardEls) {
      const isOn = selected.has(n);
      el.classList.toggle('selected', isOn);
      el.setAttribute('aria-checked', isOn ? 'true' : 'false');
      const cb = el.querySelector('input[type=checkbox]');
      if (cb) cb.checked = isOn;
    }
    if (updateRangeText) {
      rangeInput.value = formatRanges(selected);
      rangeErr.hidden = true;
    }
    $('#selCount').textContent = `${selected.size} / ${pageCount}`;

    if (selected.size === 0) {
      exportBtn.disabled = true;
      exportBtn.textContent = 'Select pages to export';
    } else if (outType === 'pdf') {
      exportBtn.disabled = busy;
      if (pdfMode === 'single') {
        exportBtn.textContent = `Export ${selected.size} ${selected.size === 1 ? 'page' : 'pages'} as PDF`;
      } else {
        exportBtn.textContent = selected.size === 1
          ? 'Export 1 page as PDF'
          : `Export ${selected.size} PDFs as .zip`;
      }
    } else {
      exportBtn.disabled = busy;
      exportBtn.textContent = selected.size === 1
        ? `Export 1 page as ${imgFmt.toUpperCase()}`
        : `Export ${selected.size} ${imgFmt.toUpperCase()} images as .zip`;
    }
    $('#pdfModeNote').innerHTML = pdfMode === 'single'
      ? 'Exports selected pages into one file ending in <code>_extracted.pdf</code>.'
      : 'Exports each selected page as its own PDF bundled into a <code>.zip</code> archive.';
  }

  /* ---------- lazy thumbnails ---------- */
  const thumbObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const el = entry.target;
      thumbObserver.unobserve(el);
      renderThumb(parseInt(el.dataset.page, 10), el.querySelector('canvas'));
    }
  }, { rootMargin: '400px' });

  async function renderThumb(pageNum, canvas) {
    if (!pdfDoc || !canvas) return;
    try {
      const pg = await pdfDoc.getPage(pageNum);
      const vp1 = pg.getViewport({ scale: 1 });
      const targetW = 160;
      const scale = targetW / vp1.width;
      const vp = pg.getViewport({ scale });
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    } catch (_) { /* ignore cancelled/destroyed doc */ }
  }

  function buildThumbGrid() {
    thumbObserver.disconnect();
    thumbGrid.innerHTML = '';
    cardEls.clear();
    for (let n = 1; n <= pageCount; n++) {
      const card = document.createElement('div');
      card.className = 'thumb-card';
      card.dataset.page = String(n);
      card.tabIndex = 0;
      card.setAttribute('role', 'checkbox');
      card.setAttribute('aria-checked', 'false');
      card.setAttribute('aria-label', `Page ${n}`);
      card.innerHTML = `
        <div class="thumb-canvas-wrap">
          <canvas></canvas>
          <input type="checkbox" class="thumb-check" aria-label="Select page ${n}">
        </div>
        <span class="thumb-label">Page ${n}</span>
      `;
      const toggle = () => {
        if (busy) return;
        if (selected.has(n)) selected.delete(n); else selected.add(n);
        card.setAttribute('aria-checked', selected.has(n) ? 'true' : 'false');
        doneBox.hidden = true;
        syncUI(true);
      };
      card.addEventListener('click', e => {
        if (e.target.tagName === 'INPUT') {
          if (e.target.checked) selected.add(n); else selected.delete(n);
          card.setAttribute('aria-checked', selected.has(n) ? 'true' : 'false');
          doneBox.hidden = true;
          syncUI(true);
          return;
        }
        toggle();
      });
      card.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
      });
      thumbGrid.appendChild(card);
      cardEls.set(n, card);
      thumbObserver.observe(card);
    }
  }

  /* ---------- loading & unlock ---------- */
  async function loadUnlockedBytes(bytes, name) {
    if (pdfDoc) { try { await pdfDoc.destroy(); } catch (_) {} }
    rawBytes = bytes;
    pdfDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    pageCount = pdfDoc.numPages;
    baseName = sanitizeName(name, 'document');
    selected = new Set();

    $('#pdfName').textContent = name || 'document.pdf';
    $('#pdfMeta').textContent = `${pageCount} ${pageCount === 1 ? 'page' : 'pages'} · ${fmtBytes(bytes.byteLength)}`;
    $('#outName').value = baseName;
    doneBox.hidden = true;

    dropZone.hidden = true;
    lockGate.hidden = true;
    workArea.hidden = false;

    buildThumbGrid();
    syncUI(true);
  }

  async function openFile(file) {
    if (!file || !/pdf$/i.test(file.type + file.name)) {
      return alert('Please choose a valid PDF file.');
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const locked = await window.FolioQpdf.checkLocked(bytes);
      if (locked) {
        pendingLocked = bytes;
        pendingName = file.name || 'document.pdf';
        $('#gatePw').value = '';
        $('#gateErr').hidden = true;
        dropZone.hidden = true;
        workArea.hidden = true;
        lockGate.hidden = false;
        $('#gatePw').focus();
        return;
      }
      await loadUnlockedBytes(bytes, file.name || 'document.pdf');
    } catch (err) {
      alert('This PDF could not be opened.\n\n' + err.message);
    }
  }

  async function submitGatePassword() {
    const pw = $('#gatePw').value;
    if (!pw || !pendingLocked) {
      $('#gateErr').textContent = 'Enter the password to continue.';
      $('#gateErr').hidden = false;
      return;
    }
    $('#gateUnlockBtn').disabled = true;
    $('#gateUnlockBtn').textContent = 'Unlocking…';
    $('#gateErr').hidden = true;
    try {
      const res = await window.FolioQpdf.decryptPdf(pendingLocked, pw);
      if (!res.ok) {
        $('#gateErr').textContent = res.message;
        $('#gateErr').hidden = false;
        return;
      }
      const name = pendingName;
      pendingLocked = null;
      await loadUnlockedBytes(res.bytes, name);
    } finally {
      $('#gateUnlockBtn').disabled = false;
      $('#gateUnlockBtn').textContent = 'Unlock & Continue';
    }
  }

  /* ---------- exporting ---------- */
  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Image encoding failed.'))), mime, quality);
    });
  }

  async function runExport() {
    if (busy || !selected.size || !rawBytes) return;
    const pages = [...selected].sort((a, b) => a - b);
    const outBase = sanitizeName($('#outName').value, baseName);
    const pad = String(pageCount).length;
    const fmtNum = n => String(n).padStart(pad, '0');

    cancelled = false;
    doneBox.hidden = true;
    setBusy(true);

    try {
      if (outType === 'pdf') {
        const { PDFDocument } = PDFLib;
        const src = await PDFDocument.load(rawBytes, { ignoreEncryption: true });

        if (pdfMode === 'single') {
          setProgress(25, `Extracting ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}…`);
          await nextFrame();
          const out = await PDFDocument.create();
          const copied = await out.copyPages(src, pages.map(p => p - 1));
          copied.forEach(p => out.addPage(p));
          const bytes = await out.save({ useObjectStreams: true });
          if (cancelled) return;
          const filename = `${outBase}_extracted.pdf`;
          triggerDownload(new Blob([bytes], { type: 'application/pdf' }), filename);
          setProgress(100, 'Done!');
          doneBox.textContent = `Downloaded ${filename} (${pages.length} ${pages.length === 1 ? 'page' : 'pages'}, ${fmtBytes(bytes.byteLength)}).`;
          doneBox.hidden = false;
        } else {
          if (pages.length === 1) {
            const out = await PDFDocument.create();
            const [pg] = await out.copyPages(src, [pages[0] - 1]);
            out.addPage(pg);
            const bytes = await out.save({ useObjectStreams: true });
            const filename = `${outBase}_page-${fmtNum(pages[0])}.pdf`;
            triggerDownload(new Blob([bytes], { type: 'application/pdf' }), filename);
            doneBox.textContent = `Downloaded ${filename} (${fmtBytes(bytes.byteLength)}).`;
            doneBox.hidden = false;
          } else {
            const zip = new JSZip();
            for (let i = 0; i < pages.length; i++) {
              if (cancelled) return;
              const pNum = pages[i];
              setProgress((i / pages.length) * 85, `Creating PDF for page ${pNum} (${i + 1}/${pages.length})…`);
              await nextFrame();
              const single = await PDFDocument.create();
              const [pg] = await single.copyPages(src, [pNum - 1]);
              single.addPage(pg);
              const bytes = await single.save({ useObjectStreams: true });
              zip.file(`${outBase}_page-${fmtNum(pNum)}.pdf`, bytes);
            }
            setProgress(92, 'Packing ZIP archive…');
            const zipBlob = await zip.generateAsync({ type: 'blob' });
            if (cancelled) return;
            const filename = `${outBase}_pages.zip`;
            triggerDownload(zipBlob, filename);
            setProgress(100, 'Done!');
            doneBox.textContent = `Downloaded ${filename} (${pages.length} PDFs, ${fmtBytes(zipBlob.size)}).`;
            doneBox.hidden = false;
          }
        }
      } else {
        const mime = imgFmt === 'png' ? 'image/png' : 'image/jpeg';
        const ext = imgFmt;
        const quality = imgFmt === 'png' ? undefined : (+$('#imgQualRange').value) / 100;
        const scale = imgDpi / 72;
        const work = document.createElement('canvas');
        const wctx = work.getContext('2d');

        if (pages.length === 1) {
          const pNum = pages[0];
          setProgress(35, `Rendering page ${pNum} at ${imgDpi} DPI…`);
          await nextFrame();
          const pg = await pdfDoc.getPage(pNum);
          const vp = pg.getViewport({ scale });
          work.width = Math.max(1, Math.round(vp.width));
          work.height = Math.max(1, Math.round(vp.height));
          wctx.fillStyle = '#fff';
          wctx.fillRect(0, 0, work.width, work.height);
          await pg.render({ canvasContext: wctx, viewport: vp }).promise;
          const blob = await canvasToBlob(work, mime, quality);
          work.width = 0; work.height = 0;
          if (cancelled) return;
          const filename = `${outBase}_page-${fmtNum(pNum)}.${ext}`;
          triggerDownload(blob, filename);
          doneBox.textContent = `Downloaded ${filename} (${fmtBytes(blob.size)}).`;
          doneBox.hidden = false;
        } else {
          const zip = new JSZip();
          for (let i = 0; i < pages.length; i++) {
            if (cancelled) { work.width = 0; work.height = 0; return; }
            const pNum = pages[i];
            setProgress((i / pages.length) * 85, `Rendering page ${pNum} (${i + 1}/${pages.length}) at ${imgDpi} DPI…`);
            await nextFrame();
            const pg = await pdfDoc.getPage(pNum);
            const vp = pg.getViewport({ scale });
            work.width = Math.max(1, Math.round(vp.width));
            work.height = Math.max(1, Math.round(vp.height));
            wctx.fillStyle = '#fff';
            wctx.fillRect(0, 0, work.width, work.height);
            await pg.render({ canvasContext: wctx, viewport: vp }).promise;
            const blob = await canvasToBlob(work, mime, quality);
            zip.file(`${outBase}_page-${fmtNum(pNum)}.${ext}`, blob);
          }
          work.width = 0; work.height = 0;
          setProgress(92, 'Packing ZIP archive…');
          const zipBlob = await zip.generateAsync({ type: 'blob' });
          if (cancelled) return;
          const filename = `${outBase}_images.zip`;
          triggerDownload(zipBlob, filename);
          setProgress(100, 'Done!');
          doneBox.textContent = `Downloaded ${filename} (${pages.length} ${ext.toUpperCase()} images, ${fmtBytes(zipBlob.size)}).`;
          doneBox.hidden = false;
        }
      }
    } catch (err) {
      alert('Export failed.\n\n' + err.message);
    } finally {
      setBusy(false);
    }
  }

  /* ---------- UI bindings ---------- */
  dropZone.addEventListener('click', () => fileIn.click());
  dropZone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } });
  $('#chooseBtn').addEventListener('click', e => { e.stopPropagation(); fileIn.click(); });
  $('#changeBtn').addEventListener('click', () => { if (!busy) fileIn.click(); });
  fileIn.addEventListener('change', e => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; });

  addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('dragover'); });
  addEventListener('dragleave', e => { if (e.relatedTarget === null) dropZone.classList.remove('dragover'); });
  addEventListener('drop', e => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (!busy && e.dataTransfer?.files[0]) openFile(e.dataTransfer.files[0]);
  });

  $('#gateToggle').addEventListener('click', () => {
    const inp = $('#gatePw');
    const isPw = inp.type === 'password';
    inp.type = isPw ? 'text' : 'password';
    $('#gateToggle').textContent = isPw ? 'Hide' : 'Show';
  });
  $('#gatePw').addEventListener('keydown', e => { if (e.key === 'Enter') submitGatePassword(); });
  $('#gateUnlockBtn').addEventListener('click', submitGatePassword);
  $('#gateCancelBtn').addEventListener('click', () => {
    pendingLocked = null;
    lockGate.hidden = true;
    dropZone.hidden = false;
  });

  rangeInput.addEventListener('input', () => {
    const parsed = parseRanges(rangeInput.value, pageCount);
    if (!parsed.ok) {
      rangeErr.textContent = parsed.error;
      rangeErr.hidden = false;
      return;
    }
    rangeErr.hidden = true;
    selected = parsed.set;
    doneBox.hidden = true;
    syncUI(false);
  });

  $('#selectAllBtn').addEventListener('click', () => {
    selected = new Set(Array.from({ length: pageCount }, (_, i) => i + 1));
    doneBox.hidden = true;
    syncUI(true);
  });
  $('#clearBtn').addEventListener('click', () => {
    selected.clear();
    doneBox.hidden = true;
    syncUI(true);
  });
  $('#burstBtn').addEventListener('click', () => {
    selected = new Set(Array.from({ length: pageCount }, (_, i) => i + 1));
    if (outType === 'pdf') {
      pdfMode = 'split';
      document.querySelectorAll('[data-pdfmode]').forEach(b => b.classList.toggle('on', b.dataset.pdfmode === 'split'));
    }
    doneBox.hidden = true;
    syncUI(true);
  });

  document.querySelectorAll('[data-out]').forEach(btn => btn.addEventListener('click', () => {
    outType = btn.dataset.out;
    document.querySelectorAll('[data-out]').forEach(b => b.classList.toggle('on', b === btn));
    $('#pdfOpts').hidden = outType !== 'pdf';
    $('#imgOpts').hidden = outType !== 'image';
    doneBox.hidden = true;
    syncUI(false);
  }));
  document.querySelectorAll('[data-pdfmode]').forEach(btn => btn.addEventListener('click', () => {
    pdfMode = btn.dataset.pdfmode;
    document.querySelectorAll('[data-pdfmode]').forEach(b => b.classList.toggle('on', b === btn));
    doneBox.hidden = true;
    syncUI(false);
  }));
  document.querySelectorAll('[data-imgfmt]').forEach(btn => btn.addEventListener('click', () => {
    imgFmt = btn.dataset.imgfmt;
    document.querySelectorAll('[data-imgfmt]').forEach(b => b.classList.toggle('on', b === btn));
    $('#imgQualWrap').hidden = imgFmt === 'png';
    doneBox.hidden = true;
    syncUI(false);
  }));
  document.querySelectorAll('[data-dpi]').forEach(btn => btn.addEventListener('click', () => {
    imgDpi = +btn.dataset.dpi;
    document.querySelectorAll('[data-dpi]').forEach(b => b.classList.toggle('on', b === btn));
  }));
  $('#imgQualRange').addEventListener('input', e => {
    $('#imgQualVal').textContent = `${e.target.value}%`;
  });

  exportBtn.addEventListener('click', runExport);
  $('#cancelBtn').addEventListener('click', () => {
    cancelled = true;
    $('#progressText').textContent = 'Cancelling…';
  });
})();
