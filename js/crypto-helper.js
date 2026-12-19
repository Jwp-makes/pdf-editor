'use strict';
/* Shared client-side AES-256 (PDF R6 / AESv3) helper powered by qpdf-wasm.
   Works offline with vendor/qpdf.js + vendor/qpdf.wasm, with CDN fallback. */
(function () {
  const CDN_BASE = 'https://cdn.jsdelivr.net/npm/@neslinesli93/qpdf-wasm@0.3.0/dist/';
  let loadPromise = null;
  let wasmUrl = '../vendor/qpdf.wasm';

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  function ensureModuleFactory() {
    if (typeof window.Module === 'function') return Promise.resolve(window.Module);
    if (loadPromise) return loadPromise;
    loadPromise = loadScript('../vendor/qpdf.js')
      .then(() => { wasmUrl = '../vendor/qpdf.wasm'; return window.Module; })
      .catch(() => loadScript(CDN_BASE + 'qpdf.js').then(() => {
        wasmUrl = CDN_BASE + 'qpdf.wasm';
        return window.Module;
      }));
    return loadPromise;
  }

  async function createInstance() {
    const factory = await ensureModuleFactory();
    const stderr = [];
    const stdout = [];
    const inst = await factory({
      locateFile: (p) => (p.endsWith('.wasm') ? wasmUrl : p),
      print: (m) => stdout.push(m),
      printErr: (m) => stderr.push(m),
    });
    return { inst, stdout, stderr };
  }

  function safeUnlink(inst, path) {
    try { inst.FS.unlink(path); } catch (_) { /* ignore */ }
  }

  function safeRead(inst, path) {
    try {
      const data = inst.FS.readFile(path);
      return data && data.length > 0 ? new Uint8Array(data) : null;
    } catch (_) {
      return null;
    }
  }

  /**
   * Encrypts PDF bytes with genuine AES-256 (PDF R6 / AESv3).
   * @param {Uint8Array} bytes - Input PDF bytes (unencrypted)
   * @param {string} userPassword - Password required to open the PDF
   * @param {string} [ownerPassword] - Optional owner password for permissions
   * @param {{print?:boolean, modify?:boolean, extract?:boolean}} [perms]
   */
  async function encryptPdf(bytes, userPassword, ownerPassword, perms) {
    if (!userPassword) throw new Error('A user password is required to lock the PDF.');
    const effectiveOwner = ownerPassword && ownerPassword.length ? ownerPassword : userPassword;
    const p = perms || { print: true, modify: true, extract: true };

    const { inst, stderr } = await createInstance();
    const inPath = '/in.pdf';
    const outPath = '/out.pdf';
    inst.FS.writeFile(inPath, bytes);

    const args = ['--encrypt', userPassword, effectiveOwner, '256'];
    if (p.print === false) args.push('--print=none');
    if (p.modify === false) args.push('--modify=none');
    if (p.extract === false) args.push('--extract=n');
    args.push('--', inPath, outPath);

    let rc = 0;
    try {
      rc = inst.callMain(args);
    } catch (err) {
      rc = err && typeof err.status === 'number' ? err.status : 2;
    }

    const out = safeRead(inst, outPath);
    safeUnlink(inst, inPath);
    safeUnlink(inst, outPath);

    // qpdf returns 0 on clean success, 3 on success with minor warnings
    if ((rc === 0 || rc === 3) && out) return out;
    throw new Error(stderr.join('\n') || 'Encryption failed (code ' + rc + ').');
  }

  /**
   * Decrypts a password-protected PDF using qpdf-wasm.
   * Rejects wrong passwords cleanly; never attempts bypass or brute force.
   */
  async function decryptPdf(bytes, password) {
    const { inst, stderr } = await createInstance();
    const inPath = '/enc.pdf';
    const outPath = '/dec.pdf';
    inst.FS.writeFile(inPath, bytes);

    let rc = 0;
    try {
      rc = inst.callMain([`--password=${password}`, '--decrypt', inPath, outPath]);
    } catch (err) {
      rc = err && typeof err.status === 'number' ? err.status : 2;
    }

    const out = safeRead(inst, outPath);
    safeUnlink(inst, inPath);
    safeUnlink(inst, outPath);

    if ((rc === 0 || rc === 3) && out) {
      return { ok: true, bytes: out };
    }
    const errMsg = stderr.join(' ').toLowerCase();
    if (errMsg.includes('invalid password') || rc === 2) {
      return { ok: false, reason: 'password', message: 'Incorrect password. Please try again.' };
    }
    return { ok: false, reason: 'error', message: stderr.join('\n') || 'Could not decrypt this PDF.' };
  }

  /**
   * Checks password protection using pdf.js (cleanly distinguishes
   * unencrypted PDFs from password-protected PDFs with no stderr noise).
   */
  async function checkLocked(bytes) {
    if (!window.pdfjsLib) throw new Error('pdf.js is required to inspect encryption.');
    let task;
    try {
      task = pdfjsLib.getDocument({ data: bytes.slice() });
      const doc = await task.promise;
      await doc.destroy();
      return false;
    } catch (err) {
      if (err && err.name === 'PasswordException') return true;
      throw err;
    }
  }

  /** Password strength evaluator (0..4). */
  function scorePassword(pw) {
    if (!pw) return { score: 0, label: 'Enter password', cls: '' };
    let score = 0;
    if (pw.length >= 8) score++;
    if (pw.length >= 12) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    if (pw.length < 6) return { score: 1, label: 'Weak (too short)', cls: 'str-weak' };
    if (score <= 2) return { score: 1, label: 'Weak', cls: 'str-weak' };
    if (score === 3) return { score: 2, label: 'Fair', cls: 'str-fair' };
    if (score === 4) return { score: 3, label: 'Good', cls: 'str-good' };
    return { score: 4, label: 'Strong', cls: 'str-strong' };
  }

  window.FolioQpdf = { encryptPdf, decryptPdf, checkLocked, scorePassword };
})();
