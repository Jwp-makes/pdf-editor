'use strict';
(() => {
  pdfjsLib.GlobalWorkerOptions.workerSrc = window.WORKER_SRC || '../vendor/pdf.worker.min.js';
  const $ = s => document.querySelector(s);

  const dropZone = $('#dropZone');
  const lockPanel = $('#lockPanel');
  const unlockGate = $('#unlockGate');
  const unlockedPanel = $('#unlockedPanel');
  const fileIn = $('#pdfFileIn');

  let origBytes = null;
  let decryptedBytes = null;
  let lockedOutBlob = null;
  let lockedOutName = 'document_locked.pdf';
  let origFilename = 'document.pdf';
  let baseName = 'document';
  let previewDoc = null;

  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }
  function sanitizeBase(name, fallback) {
    return (name || '').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\.pdf$/i, '') || fallback;
  }
  function downloadBlob(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 6000);
  }
  function showOnly(section) {
    [dropZone, lockPanel, unlockGate, unlockedPanel].forEach(el => { el.hidden = el !== section; });
  }
  async function destroyPreview() {
    if (previewDoc) { try { await previewDoc.destroy(); } catch (_) {} previewDoc = null; }
    $('#sessionPages').innerHTML = '';
    $('#sessionPreview').hidden = true;
  }
  async function renderThumb(doc, canvas) {
    const pg = await doc.getPage(1);
    const vp1 = pg.getViewport({ scale: 1 });
    const s = Math.min(220 / vp1.width, 280 / vp1.height);
    const vp = pg.getViewport({ scale: s });
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
  }

  /* ---------- password UI helpers ---------- */
  document.querySelectorAll('[data-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById(btn.dataset.toggle);
      const isPw = inp.type === 'password';
      inp.type = isPw ? 'text' : 'password';
      btn.textContent = isPw ? 'Hide' : 'Show';
    });
  });

  function updateLockFormValidity() {
    const pw = $('#userPw').value;
    const cf = $('#confirmPw').value;
    const st = window.FolioQpdf.scorePassword(pw);
    const bar = $('#strBar');
    bar.style.width = `${(st.score / 4) * 100}%`;
    bar.className = 'strength-bar ' + st.cls;
    $('#strLabel').textContent = st.label;

    const mismatch = cf.length > 0 && pw !== cf;
    $('#matchErr').hidden = !mismatch;
    $('#encryptBtn').disabled = !(pw.length > 0 && pw === cf);
  }
  $('#userPw').addEventListener('input', updateLockFormValidity);
  $('#confirmPw').addEventListener('input', updateLockFormValidity);

  /* ---------- open file ---------- */
  async function openFile(file) {
    if (!file || !/pdf$/i.test(file.type + file.name)) {
      return alert('Please choose a valid PDF file.');
    }
    await destroyPreview();
    origBytes = null;
    decryptedBytes = null;
    lockedOutBlob = null;
    $('#lockResult').hidden = true;
    $('#lockStatus').hidden = true;

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const isLocked = await window.FolioQpdf.checkLocked(bytes);
      origBytes = bytes;
      origFilename = file.name || 'document.pdf';
      baseName = sanitizeBase(origFilename, 'document').replace(/_(locked|unlocked)$/i, '');

      if (isLocked) {
        $('#unlockGateTitle').textContent = `"${origFilename}" is locked`;
        $('#unlockPw').value = '';
        $('#unlockErr').hidden = true;
        showOnly(unlockGate);
        $('#unlockPw').focus();
        return;
      }

      // Unprotected PDF -> show Lock panel with thumbnail
      previewDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
      $('#lockPdfName').textContent = origFilename;
      $('#lockPdfInfo').textContent = `${previewDoc.numPages} ${previewDoc.numPages === 1 ? 'page' : 'pages'} · ${fmtBytes(bytes.byteLength)} · Currently unprotected`;
      $('#lockOutName').value = `${baseName}_locked`;
      $('#userPw').value = '';
      $('#confirmPw').value = '';
      $('#ownerPw').value = '';
      updateLockFormValidity();
      showOnly(lockPanel);
      await renderThumb(previewDoc, $('#lockThumb'));
    } catch (err) {
      alert('This PDF could not be opened.\n\n' + err.message);
    }
  }

  /* ---------- encrypt (AES-256 R6) ---------- */
  async function handleEncrypt() {
    if (!origBytes) return;
    const userPw = $('#userPw').value;
    const confirmPw = $('#confirmPw').value;
    const ownerPw = $('#ownerPw').value;
    if (!userPw || userPw !== confirmPw) return;

    const btn = $('#encryptBtn');
    const status = $('#lockStatus');
    status.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Encrypting with AES-256 (WASM)…';

    try {
      const encBytes = await window.FolioQpdf.encryptPdf(origBytes, userPw, ownerPw, {
        print: $('#permPrint').checked,
        extract: $('#permExtract').checked,
        modify: $('#permModify').checked
      });
      lockedOutBlob = new Blob([encBytes], { type: 'application/pdf' });
      const rawOut = sanitizeBase($('#lockOutName').value, `${baseName}_locked`);
      lockedOutName = `${rawOut}.pdf`;
      $('#lockResultMeta').textContent = `${lockedOutName} · ${fmtBytes(encBytes.byteLength)}`;
      $('#lockResult').hidden = false;
      $('#lockResult').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      status.textContent = 'Encryption failed: ' + err.message;
      status.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Encrypt & Lock PDF (AES-256)';
    }
  }

  /* ---------- decrypt (qpdf-wasm) ---------- */
  async function handleUnlock() {
    if (!origBytes) return;
    const pw = $('#unlockPw').value;
    const errEl = $('#unlockErr');
    if (!pw) {
      errEl.textContent = 'Please enter the PDF password.';
      errEl.hidden = false;
      return;
    }
    const btn = $('#unlockBtn');
    btn.disabled = true;
    btn.textContent = 'Verifying…';
    errEl.hidden = true;

    try {
      const res = await window.FolioQpdf.decryptPdf(origBytes, pw);
      if (!res.ok) {
        errEl.textContent = res.message;
        errEl.hidden = false;
        $('#unlockPw').select();
        return;
      }
      decryptedBytes = res.bytes;
      previewDoc = await pdfjsLib.getDocument({ data: decryptedBytes.slice() }).promise;
      $('#unlockedName').textContent = origFilename;
      $('#unlockedInfo').textContent = `${previewDoc.numPages} ${previewDoc.numPages === 1 ? 'page' : 'pages'} · ${fmtBytes(origBytes.byteLength)} original`;
      $('#unlockOutName').value = `${baseName}_unlocked`;
      showOnly(unlockedPanel);
      await renderThumb(previewDoc, $('#unlockThumb'));
    } catch (err) {
      errEl.textContent = 'Could not unlock PDF: ' + err.message;
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Unlock PDF';
    }
  }

  /* ---------- session preview ---------- */
  async function renderSessionPreview() {
    if (!previewDoc) return;
    const wrap = $('#sessionPages');
    const sec = $('#sessionPreview');
    sec.hidden = false;
    if (wrap.childElementCount > 0) {
      sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    for (let i = 1; i <= previewDoc.numPages; i++) {
      const pg = await previewDoc.getPage(i);
      const vp1 = pg.getViewport({ scale: 1 });
      const targetW = Math.min(720, Math.max(260, wrap.clientWidth - 16 || 680));
      const vp = pg.getViewport({ scale: targetW / vp1.width });
      const item = document.createElement('div');
      item.className = 'session-page-item';
      const label = document.createElement('span');
      label.className = 'panel-sub';
      label.textContent = `Page ${i} of ${previewDoc.numPages}`;
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      item.append(label, c);
      wrap.appendChild(item);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    }
    sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------- bindings ---------- */
  dropZone.addEventListener('click', () => fileIn.click());
  dropZone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } });
  $('#chooseBtn').addEventListener('click', e => { e.stopPropagation(); fileIn.click(); });
  $('#lockChangeBtn').addEventListener('click', () => fileIn.click());
  $('#unlockChangeBtn').addEventListener('click', () => fileIn.click());
  $('#unlockedChangeBtn').addEventListener('click', () => fileIn.click());
  fileIn.addEventListener('change', e => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; });

  addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('dragover'); });
  addEventListener('dragleave', e => { if (e.relatedTarget === null) dropZone.classList.remove('dragover'); });
  addEventListener('drop', e => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer?.files[0]) openFile(e.dataTransfer.files[0]);
  });

  $('#encryptBtn').addEventListener('click', handleEncrypt);
  $('#dlLockedBtn').addEventListener('click', () => {
    if (!lockedOutBlob) return;
    const rawOut = sanitizeBase($('#lockOutName').value, `${baseName}_locked`);
    downloadBlob(lockedOutBlob, `${rawOut}.pdf`);
  });

  $('#unlockBtn').addEventListener('click', handleUnlock);
  $('#unlockPw').addEventListener('keydown', e => { if (e.key === 'Enter') handleUnlock(); });

  $('#previewKeepBtn').addEventListener('click', renderSessionPreview);
  $('#closePreviewBtn').addEventListener('click', () => { $('#sessionPreview').hidden = true; });
  $('#dlKeepLockedBtn').addEventListener('click', () => {
    if (!origBytes) return;
    downloadBlob(new Blob([origBytes], { type: 'application/pdf' }), origFilename);
  });
  $('#dlUnlockedBtn').addEventListener('click', () => {
    if (!decryptedBytes) return;
    const raw = sanitizeBase($('#unlockOutName').value, `${baseName}_unlocked`);
    downloadBlob(new Blob([decryptedBytes], { type: 'application/pdf' }), `${raw}.pdf`);
  });
})();
