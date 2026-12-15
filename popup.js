(function () {
  'use strict';

  const summaryCard = document.getElementById('summaryCard');
  const footerNote = document.getElementById('footerNote');
  const btnOpenTab = document.getElementById('btnOpenTab');
  const btnOpenSide = document.getElementById('btnOpenSide');

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderLatest(history, activeId) {
    if (!Array.isArray(history) || !history.length) {
      summaryCard.innerHTML =
        '<div class="empty">还没有导入过考勤表<br/>点击下方按钮打开工作台，拖入或粘贴表格即可统计</div>';
      return;
    }

    const item = history.find(function (h) { return h.id === activeId; }) || history[0];
    const s = item.summary || {};
    const compDays = ((s.totalOtMin || 0) / (8 * 60)).toFixed(2);

    summaryCard.innerHTML =
      '<div class="card-head">' +
        '<span>最近归档：<strong>' + escapeHtml(item.employeeName || '个人') + '</strong></span>' +
        '<span>' + escapeHtml(item.dateRange || '') + '</span>' +
      '</div>' +
      '<div class="grid">' +
        '<div class="metric"><div class="metric-label">平时加班</div><div class="metric-val c-weekday">' + (s.weekdayOtHours || 0).toFixed(2) + 'h</div></div>' +
        '<div class="metric"><div class="metric-label">周末加班</div><div class="metric-val c-weekend">' + (s.weekendOtHours || 0) + 'h</div></div>' +
        '<div class="metric"><div class="metric-label">加班总计</div><div class="metric-val c-total">' + (s.totalOtHours || 0).toFixed(2) + 'h</div></div>' +
      '</div>' +
      '<div class="meta-line">约合可调休 <strong>' + compDays + ' 天</strong> · 迟到 ' + (s.lateDays || 0) + ' 天 · 未完成 ' + (s.incompleteDays || 0) + ' 天</div>';

    if (history.length > 1) {
      const allHours = history.reduce(function (acc, h) {
        return acc + ((h.summary && h.summary.totalOtHours) || 0);
      }, 0);
      footerNote.textContent = '本地已归档 ' + history.length + ' 份考勤表，累计加班 ' + allHours.toFixed(1) + ' 小时';
    }
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(['ot_ext_history_v1', 'ot_ext_active_id_v1'], function (res) {
      renderLatest(res.ot_ext_history_v1 || [], res.ot_ext_active_id_v1 || null);
    });
  } else {
    renderLatest([], null);
  }

  btnOpenTab.addEventListener('click', function () {
    if (typeof chrome !== 'undefined' && chrome.tabs) {
      chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
      window.close();
    }
  });

  btnOpenSide.addEventListener('click', async function () {
    if (typeof chrome !== 'undefined' && chrome.sidePanel && chrome.windows) {
      try {
        const win = await chrome.windows.getCurrent();
        await chrome.sidePanel.open({ windowId: win.id });
        window.close();
      } catch (_) {
        chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
        window.close();
      }
    }
  });
})();
