'use strict';
(() => {
  const $ = s => document.querySelector(s);
  const uid = () => Math.random().toString(36).slice(2, 10);

  const dropZone = $('#dropZone');
  const workArea = $('#workArea');
  const fileIn = $('#pdfFileIn');
  const listEl = $('#pdfList');
  const mergeBtn = $('#mergeBtn');
  const progressWrap = $('#progressWrap');
  const progressText = $('#progressText');
  const progressPct = $('#progressPct');
  const progressFill = $('#progressFill');
  const resultCard = $('#resultCard');

  let items = [];        // { id, name, size, pages, bytes }
  let mergedBlob = null;
  let cancelled = false;
  let busy = false;
  let dragId = null;

  /* ---------- helpers ---------- */
  function fmtBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }
  function setProgress(pct, text) {
    const c = Math.max(0, Math.min(100, Math.round(pct)));
    progressFill.style.width = `${c}%`;
    progressPct.textContent = `${c}%`;
    progressText.textContent = text;
  }
  function setBusy(state) {
    busy = state;
    progressWrap.hidden = !state;
    $('#addMoreBtn').disabled = state;
    $('#clearBtn').disabled = state;
    mergeBtn.disabled = state || items.length < 2;
    listEl.querySelectorAll('button').forEach(b => b.disabled = state || b.dataset.locked === '1');
  }
  function invalidateResult() {
    mergedBlob = null;
    resultCard.hidden = true;
  }
  const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

  /* ---------- rendering queue ---------- */
  function renderList() {
    if (!items.length) {
      dropZone.hidden = false;
      workArea.hidden = true;
      invalidateResult();
      return;
    }
    dropZone.hidden = true;
    workArea.hidden = false;

    const totalPages = items.reduce((s, it) => s + it.pages, 0);
    const totalSize = items.reduce((s, it) => s + it.size, 0);
    $('#queueSummary').textContent = `${items.length} ${items.length === 1 ? 'PDF' : 'PDFs'} · ${totalPages} ${totalPages === 1 ? 'page' : 'pages'} · ${fmtBytes(totalSize)}`;

    if (items.length < 2) {
      mergeBtn.disabled = true;
      mergeBtn.textContent = 'Add at least 2 PDFs to merge';
    } else {
      mergeBtn.disabled = busy;
      mergeBtn.textContent = `Merge ${items.length} PDFs (${totalPages} pages)`;
    }

    listEl.innerHTML = '';
    items.forEach((it, idx) => {
      const li = document.createElement('li');
      li.className = 'merge-item';
      li.draggable = true;
      li.dataset.id = it.id;

      const isFirst = idx === 0;
      const isLast = idx === items.length - 1;

      li.innerHTML = `
        <span class="drag-handle" aria-hidden="true" title="Drag to reorder">⋮⋮</span>
        <span class="order-num">${idx + 1}</span>
        <div class="merge-meta">
          <strong class="merge-name"></strong>
          <span class="merge-sub">${it.pages} ${it.pages === 1 ? 'page' : 'pages'} · ${fmtBytes(it.size)}</span>
        </div>
        <div class="merge-actions">
          <button type="button" class="icon-btn" data-act="up" data-locked="${isFirst ? '1' : '0'}" ${isFirst ? 'disabled' : ''} aria-label="Move up" data-tip="Move up">
            <svg viewBox="0 0 24 24"><path d="m18 15-6-6-6 6"/></svg>
          </button>
          <button type="button" class="icon-btn" data-act="down" data-locked="${isLast ? '1' : '0'}" ${isLast ? 'disabled' : ''} aria-label="Move down" data-tip="Move down">
            <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <button type="button" class="icon-btn remove-btn" data-act="del" aria-label="Remove PDF" data-tip="Remove">
            <svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>
          </button>
        </div>
      `;
      li.querySelector('.merge-name').textContent = it.name;

      li.querySelector('[data-act="up"]').addEventListener('click', () => moveItem(idx, idx - 1));
      li.querySelector('[data-act="down"]').addEventListener('click', () => moveItem(idx, idx + 1));
      li.querySelector('[data-act="del"]').addEventListener('click', () => {
        if (busy) return;
        items.splice(idx, 1);
        invalidateResult();
        renderList();
      });

      // Desktop drag-and-drop reordering
      li.addEventListener('dragstart', e => {
        if (busy) { e.preventDefault(); return; }
        dragId = it.id;
        li.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', it.id);
      });
      li.addEventListener('dragend', () => {
        dragId = null;
        li.classList.remove('dragging');
        listEl.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target'));
      });
      li.addEventListener('dragover', e => {
        if (!dragId || dragId === it.id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        li.classList.add('drop-target');
      });
      li.addEventListener('dragleave', () => li.classList.remove('drop-target'));
      li.addEventListener('drop', e => {
        if (!dragId || dragId === it.id) return;
        e.preventDefault();
        e.stopPropagation();
        li.classList.remove('drop-target');
        const from = items.findIndex(x => x.id === dragId);
        const to = items.findIndex(x => x.id === it.id);
        if (from !== -1 && to !== -1) moveItem(from, to);
      });

      listEl.appendChild(li);
    });
  }

  function moveItem(from, to) {
    if (busy || to < 0 || to >= items.length || from === to) return;
    const [moved] = items.splice(from, 1);
    items.splice(to, 0, moved);
    invalidateResult();
    renderList();
  }

  /* ---------- adding PDFs ---------- */
  async function addFiles(fileList) {
    const files = [...fileList].filter(f => /pdf$/i.test(f.type + f.name));
    if (!files.length) {
      if (fileList.length) alert('Please choose valid PDF files.');
      return;
    }
    const { PDFDocument } = PDFLib;
    const failed = [];
    for (const f of files) {
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
        items.push({
          id: uid(),
          name: f.name || 'document.pdf',
          size: bytes.byteLength,
          pages: doc.getPageCount(),
          bytes
        });
      } catch (err) {
        failed.push(`${f.name}: ${err.message}`);
      }
    }
    if (failed.length) {
      alert('Some PDFs could not be opened (damaged or password-protected):\n\n' + failed.join('\n'));
    }
    if (!$('#outName').value && items.length) {
      const firstBase = items[0].name.replace(/\.pdf$/i, '');
      $('#outName').value = `${firstBase}-merged`;
    }
    invalidateResult();
    renderList();
  }

  /* ---------- lossless merge ---------- */
  async function runMerge() {
    if (items.length < 2 || busy) return;
    const { PDFDocument } = PDFLib;
    cancelled = false;
    invalidateResult();
    setBusy(true);

    try {
      const out = await PDFDocument.create();
      let totalCopied = 0;

      for (let i = 0; i < items.length; i++) {
        if (cancelled) return;
        const it = items[i];
        setProgress((i / items.length) * 90, `Merging ${i + 1} of ${items.length}: ${it.name}…`);
        await nextFrame();

        // copyPages preserves original vectors, fonts, selectable text & full image quality
        const src = await PDFDocument.load(it.bytes, { ignoreEncryption: true });
        const copiedPages = await out.copyPages(src, src.getPageIndices());
        copiedPages.forEach(p => out.addPage(p));
        totalCopied += copiedPages.length;
      }

      if (cancelled) return;
      setProgress(95, 'Saving merged PDF…');
      await nextFrame();

      const outBytes = await out.save({ useObjectStreams: true, addDefaultPage: false });
      if (cancelled) return;

      setProgress(100, 'Done!');
      mergedBlob = new Blob([outBytes], { type: 'application/pdf' });
      $('#statFiles').textContent = String(items.length);
      $('#statPages').textContent = String(totalCopied);
      $('#statSize').textContent = fmtBytes(mergedBlob.size);
      if (!$('#outName').value.trim()) $('#outName').value = 'merged';
      resultCard.hidden = false;
      resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      alert('Could not merge these PDFs.\n\n' + err.message);
    } finally {
      setBusy(false);
    }
  }

  /* ---------- UI bindings ---------- */
  dropZone.addEventListener('click', () => fileIn.click());
  dropZone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } });
  $('#chooseBtn').addEventListener('click', e => { e.stopPropagation(); fileIn.click(); });
  $('#addMoreBtn').addEventListener('click', () => { if (!busy) fileIn.click(); });
  $('#clearBtn').addEventListener('click', () => {
    if (busy) return;
    items = [];
    $('#outName').value = '';
    invalidateResult();
    renderList();
  });
  fileIn.addEventListener('change', e => {
    if (e.target.files.length) addFiles(e.target.files);
    e.target.value = '';
  });

  // External file drag-and-drop (ignores internal row dragging)
  addEventListener('dragover', e => {
    if (dragId) return;
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  addEventListener('dragleave', e => {
    if (e.relatedTarget === null) dropZone.classList.remove('dragover');
  });
  addEventListener('drop', e => {
    if (dragId) return;
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (busy) return;
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  mergeBtn.addEventListener('click', runMerge);
  $('#cancelBtn').addEventListener('click', () => {
    cancelled = true;
    progressText.textContent = 'Cancelling…';
  });

  $('#dlBtn').addEventListener('click', () => {
    if (!mergedBlob) return;
    const raw = ($('#outName').value || 'merged').trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-');
    const clean = raw.replace(/\.pdf$/i, '') || 'merged';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(mergedBlob);
    a.download = `${clean}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
})();
