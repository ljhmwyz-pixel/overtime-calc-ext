'use strict';

async function fetchJsonWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHolidayYear(year) {
  const cacheKey = 'ot_ext_holiday_' + year;
  const cached = await new Promise((resolve) => {
    chrome.storage.local.get([cacheKey], (res) => resolve(res && res[cacheKey]));
  });
  if (cached && cached.map && Object.keys(cached.map).length > 0) {
    return { ok: true, map: cached.map, source: 'cache' };
  }

  const sources = [
    {
      url: 'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/' + year + '.json',
      parse: (data) => {
        if (!data || !Array.isArray(data.days)) return null;
        const map = {};
        data.days.forEach((d) => {
          if (d && d.date) map[d.date] = { name: d.name || '节假日', isOffDay: Boolean(d.isOffDay) };
        });
        return map;
      },
    },
    {
      url: 'https://fastly.jsdelivr.net/gh/NateScarlet/holiday-cn@master/' + year + '.json',
      parse: (data) => {
        if (!data || !Array.isArray(data.days)) return null;
        const map = {};
        data.days.forEach((d) => {
          if (d && d.date) map[d.date] = { name: d.name || '节假日', isOffDay: Boolean(d.isOffDay) };
        });
        return map;
      },
    },
    {
      url: 'https://timor.tech/api/holiday/year/' + year + '/',
      parse: (data) => {
        if (!data || !data.holiday || typeof data.holiday !== 'object') return null;
        const map = {};
        Object.keys(data.holiday).forEach((k) => {
          const item = data.holiday[k];
          if (item && item.date) map[item.date] = { name: item.name || '节假日', isOffDay: Boolean(item.holiday) };
        });
        return map;
      },
    },
  ];

  for (const s of sources) {
    try {
      const data = await fetchJsonWithTimeout(s.url, 4500);
      const map = s.parse(data);
      if (map && Object.keys(map).length > 0) {
        await new Promise((resolve) => {
          chrome.storage.local.set({ [cacheKey]: { ts: Date.now(), map } }, resolve);
        });
        return { ok: true, map, source: 'online' };
      }
    } catch (_) {}
  }
  return { ok: false, map: null };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'FETCH_HOLIDAY') {
    fetchHolidayYear(msg.year).then(sendResponse);
    return true;
  }

  if (msg.type === 'OPEN_WORKBENCH') {
    chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
    sendResponse({ ok: true });
    return;
  }
});
