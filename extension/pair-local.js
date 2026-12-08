(() => {
  'use strict';
  const assistants = ['http://localhost:47229', 'http://127.0.0.1:47229'];
  if (!assistants.includes(location.origin) || !['/', '/index.html'].includes(location.pathname)) return;
  chrome.runtime.sendMessage({ kind: 'status-local' }).then(response => {
    if (response?.ok) {
      document.documentElement.dataset.bookItExtension = 'ready';
      document.documentElement.dataset.bookItExtensionVersion = chrome.runtime.getManifest().version;
    }
  }).catch(() => {});
  document.addEventListener('hsg-book-it-preview', async event => {
    const { requestId, date, start, end } = event.detail ?? {};
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(requestId)) return;
    let response;
    try {
      response = await chrome.runtime.sendMessage({ kind: 'preview-local', date, start, end });
    } catch {
      response = { ok: false, message: 'Reload the extension in Chrome and refresh this tab.' };
    }
    document.dispatchEvent(new CustomEvent('hsg-book-it-preview-result', {
      detail: { requestId, ok: response?.ok === true, message: response?.message, result: response?.result },
    }));
  });
  document.addEventListener('hsg-book-it-open', async event => {
    const requestId = event.detail?.requestId;
    if (typeof requestId !== 'string') return;
    let response;
    try {
      response = await chrome.runtime.sendMessage({ kind: 'open-local' });
    } catch {
      response = { ok: false, message: 'Reload the extension in Chrome and refresh this tab.' };
    }
    document.dispatchEvent(new CustomEvent('hsg-book-it-open-result', {
      detail: { requestId, ok: response?.ok === true, message: response?.message },
    }));
  });
  document.addEventListener('hsg-book-it-pair', async event => {
    const requestId = event.detail?.requestId;
    const token = document.getElementById('bridge-code')?.value;
    if (typeof requestId !== 'string' || !token) return;
    let response;
    try {
      response = await chrome.runtime.sendMessage({ kind: 'pair-local', token });
    } catch {
      response = { ok: false, message: 'Reload the extension in Chrome and refresh this tab.' };
    }
    document.dispatchEvent(new CustomEvent('hsg-book-it-pair-result', {
      detail: { requestId, ok: response?.ok === true, message: response?.message },
    }));
  });
})();
