'use strict';
(() => {
  pdfjsLib.GlobalWorkerOptions.workerSrc = window.WORKER_SRC || '../vendor/pdf.worker.min.js';
  const $ = s => document.querySelector(s);

  const PRESETS = {
    lossless: { dpi: 108, quality: 78, raster: false },
    balanced: { dpi: 108, quality: 78, raster: true },  // ~1.5x scale, JPEG 0.78
    strong:   { dpi: 90,  quality: 62, raster: true },  // ~1.25x scale, JPEG 0.62
    custom:   { dpi: 108, quality: 78, raster: true }
  };

  const dropZone = $('#dropZone');
  const workArea = $('#workArea');
  const fileIn = $('#pdfFileIn');
  const customBox = $('#customBox');
  const grayBox = $('#grayBox');
  const qualRange = $('#qualRange');
  const dpiRange = $('#dpiRange');
  const grayCheck = $('#grayCheck');
  const compressBtn = $('#compressBtn');
  const progressWrap = $('#progressWrap');
  const progressText = $('#progressText');
  const progressPct = $('#progressPct');
  const progressFill = $('#progressFill');
  const resultCard = $('#resultCard');

  let srcBytes = null;
  let pdfDoc = null;
  let origByteLen = 0;
  let pageCount = 0;
  let baseName = 'document';
  let activePreset = 'balanced';
  let compressedBlob = null;
  let cancelled = false;
  let busy = false;

  /* ---------- helpers ---------- */
  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function updateSettingsUI() {
    const isLossless = activePreset === 'lossless';
    const isCustom = activePreset === 'custom';
    customBox.hidden = !isCustom;
    grayBox.hidden = isLossless;

    const dpi = +dpiRange.value;
    const scaleStr = (dpi / 72).toFixed(2);
    const qualDec = (+qualRange.value / 100).toFixed(2);

    $('#dpiVal').textContent = `${scaleStr}× (${dpi} DPI)`;
    $('#qualVal').textContent = `${qualDec} (${qualRange.value}%)`;
    $('#customCardStat').textContent = `Scale ~${scaleStr}x · JPEG quality ${qualDec}`;

    if (isLossless) {
      $('#activeSummary').textContent = 'Lossless · selectable text preserved';
    } else if (activePreset === 'balanced') {
      $('#activeSummary').textContent = `Scale ~1.5x · JPEG quality 0.78${grayCheck.checked ? ' · Grayscale' : ''}`;
    } else if (activePreset === 'strong') {
      $('#activeSummary').textContent = `Scale ~1.25x · JPEG quality 0.62${grayCheck.checked ? ' · Grayscale' : ''}`;
    } else {
      $('#activeSummary').textContent = `Scale ~${scaleStr}x · JPEG quality ${qualDec}${grayCheck.checked ? ' · Grayscale' : ''}`;
    }
  }

  function setProgress(pct, text) {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    progressFill.style.width = `${clamped}%`;
    progressPct.textContent = `${clamped}%`;
    progressText.textContent = text;
  }

  function setBusy(state) {
    busy = state;
    compressBtn.disabled = state;
    $('#changeBtn').disabled = state;
    progressWrap.hidden = !state;
    document.querySelectorAll('.preset-card').forEach(b => b.disabled = state);
    qualRange.disabled = state;
    dpiRange.disabled = state;
    grayCheck.disabled = state;
  }

  const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

  /* ---------- loading ---------- */
  async function openPdf(file) {
    if (!file) return;
    if (!/pdf$/i.test(file.type + file.name)) {
      return alert('Please select a valid PDF file.');
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const doc = await pdfjsLib.getDocument({ data: buf.slice() }).promise;
      srcBytes = buf;
      pdfDoc = doc;
      origByteLen = buf.byteLength;
      pageCount = doc.numPages;
      baseName = (file.name || 'document').replace(/\.pdf$/i, '');

      $('#pdfName').textContent = file.name || 'document.pdf';
      $('#pdfInfo').textContent = `${pageCount} ${pageCount === 1 ? 'page' : 'pages'} · ${fmtBytes(origByteLen)}`;
      $('#outName').value = `${baseName}-compressed`;
      compressedBlob = null;
      resultCard.hidden = true;
      dropZone.hidden = true;
      workArea.hidden = false;
      updateSettingsUI();

      const pg = await doc.getPage(1);
      const vp1 = pg.getViewport({ scale: 1 });
      const thumbScale = Math.min(220 / vp1.width, 280 / vp1.height);
      const vp = pg.getViewport({ scale: thumbScale });
      const tc = $('#thumbCanvas');
      tc.width = Math.round(vp.width);
      tc.height = Math.round(vp.height);
      const tctx = tc.getContext('2d');
      tctx.fillStyle = '#fff';
      tctx.fillRect(0, 0, tc.width, tc.height);
      await pg.render({ canvasContext: tctx, viewport: vp }).promise;
    } catch (err) {
      alert('This PDF could not be opened. It may be corrupted or password-protected.\n\n' + err.message);
    }
  }

  /* ---------- compression ---------- */
  function canvasToJpegBytes(canvas, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(async blob => {
        if (!blob) return reject(new Error('Failed to encode page image.'));
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, 'image/jpeg', quality);
    });
  }

  function applyGrayscale(ctx, w, h) {
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
      d[i] = d[i + 1] = d[i + 2] = y;
    }
    ctx.putImageData(img, 0, 0);
  }

  async function runCompression() {
    if (!srcBytes || !pdfDoc || busy) return;
    const { PDFDocument } = PDFLib;
    cancelled = false;
    compressedBlob = null;
    resultCard.hidden = true;
    setBusy(true);

    try {
      let outBytes;
      if (activePreset === 'lossless') {
        setProgress(20, 'Optimizing PDF structure…');
        await nextFrame();
        const src = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
        const out = await PDFDocument.create();
        const indices = src.getPageIndices();
        const copied = await out.copyPages(src, indices);
        copied.forEach(p => out.addPage(p));
        out.setTitle('');
        out.setAuthor('');
        out.setSubject('');
        out.setKeywords([]);
        out.setProducer('');
        out.setCreator('');
        setProgress(75, 'Saving optimized PDF…');
        await nextFrame();
        if (cancelled) return;
        outBytes = await out.save({ useObjectStreams: true, addDefaultPage: false });
      } else {
        const dpi = +dpiRange.value;
        const quality = (+qualRange.value) / 100;
        const grayscale = grayCheck.checked;
        const renderScale = dpi / 72;
        const out = await PDFDocument.create();
        const workCanvas = document.createElement('canvas');
        const wctx = workCanvas.getContext('2d', { willReadFrequently: grayscale });

        for (let i = 1; i <= pageCount; i++) {
          if (cancelled) {
            workCanvas.width = 0; workCanvas.height = 0;
            return;
          }
          setProgress(((i - 1) / pageCount) * 92, `Compressing page ${i} of ${pageCount}…`);
          await nextFrame();

          const pg = await pdfDoc.getPage(i);
          const vpPt = pg.getViewport({ scale: 1 });
          const vp = pg.getViewport({ scale: renderScale });

          workCanvas.width = Math.max(1, Math.round(vp.width));
          workCanvas.height = Math.max(1, Math.round(vp.height));
          wctx.fillStyle = '#ffffff';
          wctx.fillRect(0, 0, workCanvas.width, workCanvas.height);
          await pg.render({ canvasContext: wctx, viewport: vp }).promise;

          if (grayscale) applyGrayscale(wctx, workCanvas.width, workCanvas.height);

          const jpgBytes = await canvasToJpegBytes(workCanvas, quality);
          const jpgImg = await out.embedJpg(jpgBytes);
          const outPage = out.addPage([vpPt.width, vpPt.height]);
          outPage.drawImage(jpgImg, { x: 0, y: 0, width: vpPt.width, height: vpPt.height });
        }

        workCanvas.width = 0;
        workCanvas.height = 0;
        setProgress(95, 'Finalizing PDF…');
        await nextFrame();
        outBytes = await out.save({ useObjectStreams: true });
      }

      if (cancelled) return;
      setProgress(100, 'Done!');
      compressedBlob = new Blob([outBytes], { type: 'application/pdf' });
      const newLen = compressedBlob.size;
      const diff = origByteLen - newLen;
      const pct = origByteLen > 0 ? ((diff / origByteLen) * 100) : 0;

      $('#origSize').textContent = fmtBytes(origByteLen);
      $('#compSize').textContent = fmtBytes(newLen);
      if (diff >= 0) {
        resultCard.classList.remove('warn');
        $('#resultTitle').textContent = 'Compression complete';
        $('#resultNote').textContent = `Reduced by ${fmtBytes(diff)}`;
        $('#savedLabel').textContent = 'Saved';
        $('#savedPct').textContent = `${pct.toFixed(1)}%`;
      } else {
        resultCard.classList.add('warn');
        $('#resultTitle').textContent = 'Output is larger than original';
        $('#resultNote').textContent = 'Try Strong Compression, Custom, Grayscale, or Lossless mode.';
        $('#savedLabel').textContent = 'Change';
        $('#savedPct').textContent = `+${Math.abs(pct).toFixed(1)}%`;
      }
      resultCard.hidden = false;
      resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      alert('Could not compress this PDF.\n\n' + err.message);
    } finally {
      setBusy(false);
    }
  }

  /* ---------- UI bindings ---------- */
  dropZone.addEventListener('click', () => fileIn.click());
  dropZone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } });
  $('#chooseBtn').addEventListener('click', e => { e.stopPropagation(); fileIn.click(); });
  $('#changeBtn').addEventListener('click', () => { if (!busy) fileIn.click(); });
  fileIn.addEventListener('change', e => { if (e.target.files[0]) openPdf(e.target.files[0]); e.target.value = ''; });

  addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('dragover'); });
  addEventListener('dragleave', e => { if (e.relatedTarget === null) dropZone.classList.remove('dragover'); });
  addEventListener('drop', e => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (busy) return;
    const f = e.dataTransfer.files[0];
    if (f) openPdf(f);
  });

  document.querySelectorAll('.preset-card').forEach(btn => btn.addEventListener('click', () => {
    activePreset = btn.dataset.preset;
    const p = PRESETS[activePreset];
    if (activePreset === 'balanced' || activePreset === 'strong') {
      dpiRange.value = p.dpi;
      qualRange.value = p.quality;
    }
    document.querySelectorAll('.preset-card').forEach(b => b.classList.toggle('on', b === btn));
    updateSettingsUI();
  }));

  qualRange.addEventListener('input', updateSettingsUI);
  dpiRange.addEventListener('input', updateSettingsUI);
  grayCheck.addEventListener('change', updateSettingsUI);

  compressBtn.addEventListener('click', runCompression);
  $('#cancelBtn').addEventListener('click', () => {
    cancelled = true;
    progressText.textContent = 'Cancelling…';
  });

  $('#dlBtn').addEventListener('click', () => {
    if (!compressedBlob) return;
    const raw = ($('#outName').value || `${baseName}-compressed`).trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-');
    const clean = raw.replace(/\.pdf$/i, '') || `${baseName}-compressed`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(compressedBlob);
    a.download = `${clean}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
})();
