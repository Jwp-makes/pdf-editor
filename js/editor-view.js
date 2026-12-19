'use strict';
/* View Mode, thumbnail sidebar, fit-to-width/page & inline password unlock for editor.html */
(() => {
  const $ = s => document.querySelector(s);

  const modeViewBtn = $('#modeViewBtn');
  const modeEditBtn = $('#modeEditBtn');
  const thumbsToggle = $('#thumbsToggle');
  const thumbSidebar = $('#thumbSidebar');
  const thumbCloseBtn = $('#thumbCloseBtn');
  const sideBackdrop = $('#sideBackdrop');
  const sideThumbList = $('#sideThumbList');
  const lockBadgeBtn = $('#lockBadgeBtn');

  const unlockModal = $('#unlockModal');
  const modalPw = $('#modalPw');
  const modalErr = $('#modalErr');

  let sidebarOpen = false;
  let pendingBytes = null;
  let pendingName = 'document.pdf';
  let dlLockMode = 'keep'; // 'keep' | 'remove'
  let thumbObserver = null;

  window.FolioDownloadMode = () => dlLockMode;

  /* ---------- View | Edit mode toggle ---------- */
  function setMode(mode) {
    const isView = mode === 'view';
    document.body.classList.toggle('mode-view', isView);
    document.body.classList.toggle('mode-edit', !isView);
    modeViewBtn.classList.toggle('on', isView);
    modeEditBtn.classList.toggle('on', !isView);
    modeViewBtn.setAttribute('aria-pressed', isView ? 'true' : 'false');
    modeEditBtn.setAttribute('aria-pressed', isView ? 'false' : 'true');
  }
  modeViewBtn.addEventListener('click', () => setMode('view'));
  modeEditBtn.addEventListener('click', () => setMode('edit'));

  /* ---------- Fit Width / Fit Page ---------- */
  $('#fitWidthBtn').addEventListener('click', () => window.FolioEditor?.fitWidth());
  $('#fitPageBtn').addEventListener('click', () => window.FolioEditor?.fitPage());

  /* ---------- Thumbnail sidebar ---------- */
  function setSidebar(open) {
    sidebarOpen = open;
    thumbSidebar.hidden = !open;
    sideBackdrop.hidden = !open;
    thumbsToggle.classList.toggle('on', open);
    thumbsToggle.setAttribute('aria-pressed', open ? 'true' : 'false');
    if (open) rebuildSidebarThumbs();
  }
  thumbsToggle.addEventListener('click', () => setSidebar(!sidebarOpen));
  thumbCloseBtn.addEventListener('click', () => setSidebar(false));
  sideBackdrop.addEventListener('click', () => setSidebar(false));

  function ensureObserver() {
    if (thumbObserver) thumbObserver.disconnect();
    thumbObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const card = entry.target;
        thumbObserver.unobserve(card);
        paintSidebarThumb(card.dataset.id, +card.dataset.rot, card.querySelector('canvas'));
      });
    }, { root: thumbSidebar, rootMargin: '240px' });
  }

  async function paintSidebarThumb(id, rot, canvas) {
    const page = window.FolioEditor?.getPageObj(id);
    if (!page || !canvas) {
      if (canvas) { canvas.width = 120; canvas.height = 160; }
      return;
    }
    try {
      const vp1 = page.getViewport({ scale: 1, rotation: rot });
      const vp = page.getViewport({ scale: 152 / vp1.width, rotation: rot });
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    } catch (_) { /* ignore */ }
  }

  function rebuildSidebarThumbs() {
    if (!sidebarOpen || !window.FolioEditor) return;
    const st = window.FolioEditor.getState();
    sideThumbList.innerHTML = '';
    ensureObserver();
    st.pages.forEach((p, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'side-thumb' + (p.id === st.currentId ? ' active' : '');
      btn.dataset.id = p.id;
      btn.dataset.rot = String(p.rot || 0);
      btn.innerHTML = `<canvas></canvas><span>Page ${idx + 1}</span>`;
      btn.addEventListener('click', () => {
        window.FolioEditor.jumpToPage(idx + 1);
        if (innerWidth <= 760) setSidebar(false);
      });
      sideThumbList.appendChild(btn);
      thumbObserver.observe(btn);
    });
  }

  function syncActiveThumb() {
    if (!sidebarOpen || !window.FolioEditor) return;
    const { currentId } = window.FolioEditor.getState();
    sideThumbList.querySelectorAll('.side-thumb').forEach(el => {
      const isActive = el.dataset.id === currentId;
      el.classList.toggle('active', isActive);
    });
  }

  addEventListener('folio:refresh', () => {
    if (sidebarOpen) rebuildSidebarThumbs();
  });
  addEventListener('folio:scroll', syncActiveThumb);

  /* ---------- Lock badge toggle (Keep locked vs Remove lock on export) ---------- */
  function updateLockBadge(isLocked) {
    lockBadgeBtn.hidden = !isLocked;
    if (!isLocked) return;
    const keep = dlLockMode === 'keep';
    lockBadgeBtn.classList.toggle('is-unlocked', !keep);
    lockBadgeBtn.textContent = keep ? 'Save: Keep Locked' : 'Save: Unlocked Copy';
  }
  lockBadgeBtn.addEventListener('click', () => {
    dlLockMode = dlLockMode === 'keep' ? 'remove' : 'keep';
    updateLockBadge(true);
  });
  addEventListener('folio:docloaded', e => {
    updateLockBadge(!!e.detail?.locked);
  });

  /* ---------- Inline password unlock modal ---------- */
  window.FolioPromptUnlock = (bytes, name) => {
    pendingBytes = bytes;
    pendingName = name || 'document.pdf';
    $('#unlockModalSub').textContent = `"${pendingName}" is password-protected. Enter its password to unlock and open it in this session.`;
    modalPw.value = '';
    modalPw.type = 'password';
    $('#modalTogglePw').textContent = 'Show';
    modalErr.hidden = true;
    const keepRadio = document.querySelector('input[name="dlLockMode"][value="keep"]');
    if (keepRadio) keepRadio.checked = true;
    unlockModal.hidden = false;
    setTimeout(() => modalPw.focus(), 40);
  };

  $('#modalTogglePw').addEventListener('click', () => {
    const isPw = modalPw.type === 'password';
    modalPw.type = isPw ? 'text' : 'password';
    $('#modalTogglePw').textContent = isPw ? 'Hide' : 'Show';
  });
  $('#modalCancel').addEventListener('click', () => {
    pendingBytes = null;
    unlockModal.hidden = true;
  });

  async function submitModalUnlock() {
    if (!pendingBytes) return;
    const pw = modalPw.value;
    if (!pw) {
      modalErr.textContent = 'Please enter the PDF password.';
      modalErr.hidden = false;
      return;
    }
    const submitBtn = $('#modalSubmit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Unlocking…';
    modalErr.hidden = true;
    try {
      const res = await window.FolioQpdf.decryptPdf(pendingBytes, pw);
      if (!res.ok) {
        modalErr.textContent = res.message;
        modalErr.hidden = false;
        modalPw.select();
        return;
      }
      const chosen = document.querySelector('input[name="dlLockMode"]:checked')?.value || 'keep';
      dlLockMode = chosen;
      unlockModal.hidden = true;
      const bytesToOpen = res.bytes;
      const nameToOpen = pendingName;
      pendingBytes = null;
      await window.FolioEditor.loadUnlockedBytes(bytesToOpen, nameToOpen, pw);
      updateLockBadge(true);
    } catch (err) {
      modalErr.textContent = 'Could not unlock PDF: ' + err.message;
      modalErr.hidden = false;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Unlock & Open';
    }
  }
  $('#modalSubmit').addEventListener('click', submitModalUnlock);
  modalPw.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); submitModalUnlock(); }
    if (e.key === 'Escape') { pendingBytes = null; unlockModal.hidden = true; }
  });
})();
