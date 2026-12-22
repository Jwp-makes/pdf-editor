'use strict';
/* Folio shared theme toggle (persisted in localStorage) & toast notification helper */
(() => {
  const KEY = 'folio-theme';
  const root = document.documentElement;

  const getPreferred = () => {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (_) { /* ignore storage restrictions */ }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  };

  function applyTheme(theme, persist = false) {
    const t = theme === 'dark' ? 'dark' : 'light';
    root.dataset.theme = t;
    if (persist) {
      try { localStorage.setItem(KEY, t); } catch (_) { /* ignore */ }
    }
    document.querySelectorAll('.theme-toggle').forEach(btn => {
      const next = t === 'dark' ? 'light' : 'dark';
      btn.setAttribute('aria-label', `Switch to ${next} mode`);
      btn.setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
      if (btn.hasAttribute('data-tip')) btn.setAttribute('data-tip', t === 'dark' ? 'Light mode' : 'Dark mode');
      btn.title = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
    });
    window.dispatchEvent(new CustomEvent('folio:themechange', { detail: { theme: t } }));
  }

  // Ensure initial theme matches persisted / OS preference
  applyTheme(root.dataset.theme || getPreferred(), false);

  // Enable smooth transitions only after first frame
  requestAnimationFrame(() => root.classList.add('theme-ready'));

  // Inject crisp SVG favicon if absent
  if (!document.querySelector('link[rel="icon"]')) {
    const link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    link.href = 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
      '<rect x="2" y="2" width="28" height="28" rx="8" fill="#126f68"/>' +
      '<path d="M10 8h8l5 5v11a1.5 1.5 0 0 1-1.5 1.5h-11.5A1.5 1.5 0 0 1 8.5 24V9.5A1.5 1.5 0 0 1 10 8Z" fill="#fff"/>' +
      '<path d="M18 8v5h5" fill="#cce8e4"/>' +
      '<path d="M12 17h8M12 21h5.5" stroke="#126f68" stroke-width="2" stroke-linecap="round"/>' +
      '</svg>'
    );
    document.head.appendChild(link);
  }

  // Bind all theme toggle buttons (existing or added later)
  document.addEventListener('click', e => {
    const btn = e.target.closest && e.target.closest('.theme-toggle');
    if (!btn) return;
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
  });

  // React to theme changes from other open Folio tabs
  window.addEventListener('storage', e => {
    if (e.key === KEY && (e.newValue === 'dark' || e.newValue === 'light')) {
      applyTheme(e.newValue, false);
    }
  });

  // Shared non-blocking toast notifications
  let stack = null;
  function ensureStack() {
    if (stack && document.body.contains(stack)) return stack;
    stack = document.createElement('div');
    stack.className = 'folio-toasts';
    stack.setAttribute('role', 'status');
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
    return stack;
  }

  window.FolioToast = (message, kind = 'info', duration = 2800) => {
    const box = ensureStack();
    const el = document.createElement('div');
    el.className = 'folio-toast' + (kind === 'ok' ? ' is-ok' : kind === 'warn' ? ' is-warn' : kind === 'err' ? ' is-err' : '');
    el.textContent = message;
    box.appendChild(el);
    const remove = () => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 200);
    };
    const timer = setTimeout(remove, duration);
    el.addEventListener('click', () => { clearTimeout(timer); remove(); });
    while (box.children.length > 3) box.firstChild.remove();
  };

  window.FolioTheme = {
    get: () => root.dataset.theme || 'light',
    set: t => applyTheme(t, true),
    toggle: () => applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', true)
  };
})();
