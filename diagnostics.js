(function (root) {
  'use strict';

  const STORAGE_KEY = 'ot_ext_diagnostics_v1';
  const MAX_LOGS = 200;
  let pending = Promise.resolve();

  function sanitizeText(val) {
    return String(val == null ? '' : val)
      .replace(/https?:\/\/[^\s]+/g, '[URL]')
      .slice(0, 500);
  }

  function sanitizePath(val) {
    if (typeof val !== 'string' || !val.startsWith('/')) return '';
    return val.split(/[?#]/)[0].slice(0, 200);
  }

  function getVersion() {
    try {
      return chrome.runtime.getManifest().version;
    } catch (_) {
      return 'unknown';
    }
  }

  function buildEntry(details) {
    const d = details || {};
    return {
      time: new Date().toISOString(),
      version: getVersion(),
      source: sanitizeText(d.source || 'unknown'),
      stage: sanitizeText(d.stage || 'unknown'),
      code: sanitizeText(d.code || 'ERR'),
      message: sanitizeText(d.message || ''),
      rows: Number.isInteger(d.rows) ? d.rows : null,
      cols: Number.isInteger(d.cols) ? d.cols : null,
      path: sanitizePath(d.path || (typeof location === 'object' ? location.pathname : '')),
    };
  }

  function record(details) {
    const item = buildEntry(details);
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return Promise.resolve(item);
    }
    const task = pending.catch(function () {}).then(function () {
      return new Promise(function (resolve) {
        chrome.storage.local.get([STORAGE_KEY], function (res) {
          const prev = Array.isArray(res && res[STORAGE_KEY]) ? res[STORAGE_KEY] : [];
          const next = prev.concat([item]).slice(-MAX_LOGS);
          const payload = {};
          payload[STORAGE_KEY] = next;
          chrome.storage.local.set(payload, function () { resolve(item); });
        });
      });
    });
    pending = task;
    return task;
  }

  function readAll() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      return Promise.resolve([]);
    }
    return pending.catch(function () {}).then(function () {
      return new Promise(function (resolve) {
        chrome.storage.local.get([STORAGE_KEY], function (res) {
          resolve(Array.isArray(res && res[STORAGE_KEY]) ? res[STORAGE_KEY] : []);
        });
      });
    });
  }

  async function exportLogs() {
    const logs = await readAll();
    const blob = new Blob(
      [JSON.stringify({ exportedAt: new Date().toISOString(), version: getVersion(), count: logs.length, logs: logs }, null, 2)],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'overtime-ext-diagnostics-' + Date.now() + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    return logs.length;
  }

  root.OvertimeDiagnostics = { record: record, readAll: readAll, exportLogs: exportLogs };
})(typeof self !== 'undefined' ? self : this);
