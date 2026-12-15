(function () {
  'use strict';

  const Calc = window.OvertimeCalc;
  if (!Calc) return;

  const holidayMap = Object.assign({}, Calc.BUILTIN_HOLIDAYS);
  const syncedYears = new Set();
  let savedOverrides = {};
  let savedDayEdits = {};
  let userConfig = {
    weekendDeductDinner: false,
    weekendMinHours: 0.5,
    hourlyRate: 0,
  };

  function rebuildSavedEdits(history) {
    const nextOverrides = {};
    const nextDayEdits = {};
    if (Array.isArray(history)) {
      // 按保存时间从旧到新合并，确保最新修正生效
      const ordered = history.slice().sort(function (a, b) {
        return (a.savedAt || 0) - (b.savedAt || 0);
      });
      ordered.forEach(function (item) {
        if (item && item.overrides) Object.assign(nextOverrides, item.overrides);
        if (item && item.dayEdits) Object.assign(nextDayEdits, item.dayEdits);
      });
    }
    savedOverrides = nextOverrides;
    savedDayEdits = nextDayEdits;
  }

  function loadStoredState() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.get(['ot_ext_config_v2', 'ot_ext_history_v1'], function (res) {
      if (res && res.ot_ext_config_v2) {
        userConfig = Object.assign(userConfig, res.ot_ext_config_v2);
      }
      if (res && res.ot_ext_history_v1) {
        rebuildSavedEdits(res.ot_ext_history_v1);
      }
      scheduleScan();
    });

    if (chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local') return;
        let dirty = false;
        if (changes.ot_ext_config_v2 && changes.ot_ext_config_v2.newValue) {
          userConfig = Object.assign(userConfig, changes.ot_ext_config_v2.newValue);
          dirty = true;
        }
        if (changes.ot_ext_history_v1) {
          rebuildSavedEdits(changes.ot_ext_history_v1.newValue || []);
          dirty = true;
        }
        if (dirty) {
          document.querySelectorAll('.ui-table-grid').forEach(function (g) { delete g.dataset.otSig; });
          scheduleScan();
        }
      });
    }
  }

  function requestHolidayYears(years) {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return;
    years.forEach(function (year) {
      if (!year || syncedYears.has(year)) return;
      syncedYears.add(year);
      try {
        chrome.runtime.sendMessage({ type: 'FETCH_HOLIDAY', year: year }, function (resp) {
          if (chrome.runtime.lastError) return;
          if (resp && resp.ok && resp.map) {
            Object.assign(holidayMap, resp.map);
            scheduleScan();
          }
        });
      } catch (_) {}
    });
  }

  /**
   * 展开合并表头，算出「工作时长」表格每个物理列对应的语义索引
   */
  function analyzeWorkHourColumns(headTable) {
    if (!headTable || !headTable.rows || !headTable.rows.length) return null;
    const row0 = headTable.rows[0];
    const cols = [];
    let colIdx = 0;

    for (let i = 0; i < row0.cells.length; i++) {
      const cell = row0.cells[i];
      const text = (cell.textContent || '').trim();
      const span = cell.colSpan || 1;
      for (let s = 0; s < span; s++) {
        cols.push({ idx: colIdx++, group: text, subIdx: s });
      }
    }

    const findCol = function (re) {
      const hit = cols.find(function (c) { return re.test(c.group); });
      return hit ? hit.idx : -1;
    };

    const colName = findCol(/^姓名$/);
    const colDate = findCol(/^日期$/);
    const colDayType = findCol(/^日期类型$/);
    const colLeaveHours = findCol(/请假/);

    // 收集所有 签到1/2/3、签到时间 与 签退1/2/3、签退时间
    const signInCols = [];
    const signOutCols = [];
    cols.forEach(function (c) {
      if ((/^签到\d*$/.test(c.group) && c.subIdx === 0) || /^签到时间$/.test(c.group)) signInCols.push(c.idx);
      if ((/^签退\d*$/.test(c.group) && c.subIdx === 0) || /^签退时间$/.test(c.group)) signOutCols.push(c.idx);
    });

    if (colDate === -1 || (signInCols.length === 0 && signOutCols.length === 0)) return null;
    return { colName, colDate, colDayType, colLeaveHours, signInCols, signOutCols, totalCols: cols.length };
  }

  /**
   * 识别「原始打卡记录」表格列索引
   */
  function analyzeRawPunchColumns(headTable) {
    if (!headTable || !headTable.rows || !headTable.rows.length) return null;
    const cells = Array.from(headTable.rows[0].cells).map(function (c) {
      return (c.textContent || '').trim();
    });
    const colName = cells.findIndex(function (t) { return /^姓名$/.test(t); });
    const colPunchTime = cells.findIndex(function (t) { return /^打卡时间$/.test(t); });
    if (colPunchTime === -1) return null;
    return { colName, colPunchTime, totalCols: cells.length };
  }

  function extractHHMMFromCellText(text) {
    if (!text) return null;
    const trimmed = String(text).trim();
    // 派能 HR 默认「工作时长」表在未打卡/休息日会占位显示 "00:00"，需视为未打卡
    if (!trimmed || /^00:00(:00)?$/.test(trimmed)) return null;
    const m = trimmed.match(/(?:\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}\s+)?(\d{1,2}):(\d{2})(?::\d{2})?/);
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return {
      minutes: hh * 60 + mm,
      shortTime: String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0'),
    };
  }

  /**
   * 从「工作时长」表 DOM 提取标准 parsed 结构，并返回 dateStr -> tr 的映射用于贴行内徽章
   */
  function extractFromWorkHourTable(headTable, bodyTable) {
    const colMap = analyzeWorkHourColumns(headTable);
    if (!colMap) return null;

    const rows = Array.from(bodyTable.querySelectorAll('tbody tr:not([data-ot-ext])'));
    if (!rows.length) return null;

    const records = [];
    const rowByDate = new Map();
    const yearSet = new Set();
    let employeeName = '';
    let hasRestTagInSheet = false;

    rows.forEach(function (tr) {
      const cells = tr.cells;
      if (!cells || cells.length <= colMap.colDate) return;

      if (!employeeName && colMap.colName !== -1 && cells[colMap.colName]) {
        employeeName = (cells[colMap.colName].textContent || '').trim();
      }

      const rawDateText = (cells[colMap.colDate].textContent || '').trim();
      const dateStr = Calc.normalizeDateStr(rawDateText);
      if (!dateStr) return;

      yearSet.add(dateStr.slice(0, 4));
      const rawDayType = colMap.colDayType !== -1 && cells[colMap.colDayType]
        ? (cells[colMap.colDayType].textContent || '').trim()
        : '';
      const markedRest = /休息|节假|休/.test(rawDayType);
      if (markedRest) hasRestTagInSheet = true;

      let checkIn = null;
      let checkOut = null;
      colMap.signInCols.forEach(function (idx) {
        if (!cells[idx]) return;
        const p = extractHHMMFromCellText(cells[idx].textContent);
        if (p && (!checkIn || p.minutes < checkIn.minutes)) checkIn = p;
      });
      colMap.signOutCols.forEach(function (idx) {
        if (!cells[idx]) return;
        const p = extractHHMMFromCellText(cells[idx].textContent);
        if (p && (!checkOut || p.minutes > checkOut.minutes)) checkOut = p;
      });

      const parts = dateStr.split('-').map(Number);
      const dow = new Date(parts[0], parts[1] - 1, parts[2]).getDay();
      const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

      records.push({
        dateStr: dateStr,
        dayOfWeek: dow,
        weekdayName: weekdayNames[dow],
        markedRest: markedRest,
        rawDateLabel: rawDateText,
        checkIn: checkIn,
        checkOut: checkOut,
        leave: null,
        checkInStatus: '',
        checkOutStatus: '',
        isExempt: markedRest && !checkIn && !checkOut,
        hasMissingOut: Boolean(checkIn && !checkOut),
        hasMissingIn: Boolean(!checkIn && checkOut),
        notes: [],
      });

      rowByDate.set(dateStr, { tr: tr, dateCell: cells[colMap.colDate] });
    });

    if (!records.length) return null;
    records.sort(function (a, b) { return a.dateStr.localeCompare(b.dateStr); });

    return {
      mode: 'workHour',
      totalCols: colMap.totalCols,
      rowByDate: rowByDate,
      parsed: {
        records: records,
        employeeName: employeeName,
        hasRestTagInSheet: hasRestTagInSheet,
        years: Array.from(yearSet).sort(),
      },
    };
  }

  /**
   * 从「原始打卡记录」表 DOM 聚合每日最早/最晚打卡
   */
  function extractFromRawPunchTable(headTable, bodyTable) {
    const colMap = analyzeRawPunchColumns(headTable);
    if (!colMap) return null;

    const rows = Array.from(bodyTable.querySelectorAll('tbody tr:not([data-ot-ext])'));
    if (!rows.length) return null;

    const byDate = new Map();
    const yearSet = new Set();
    let employeeName = '';

    rows.forEach(function (tr) {
      const cells = tr.cells;
      if (!cells || cells.length <= colMap.colPunchTime) return;

      if (!employeeName && colMap.colName !== -1 && cells[colMap.colName]) {
        employeeName = (cells[colMap.colName].textContent || '').trim();
      }
      const rawTime = (cells[colMap.colPunchTime].textContent || '').trim();
      const dateStr = Calc.normalizeDateStr(rawTime);
      const punch = extractHHMMFromCellText(rawTime);
      if (!dateStr || !punch) return;

      yearSet.add(dateStr.slice(0, 4));
      if (!byDate.has(dateStr)) byDate.set(dateStr, []);
      byDate.get(dateStr).push(punch);
    });

    if (!byDate.size) return null;
    const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    const records = Array.from(byDate.keys()).sort().map(function (dateStr) {
      const list = byDate.get(dateStr).sort(function (a, b) { return a.minutes - b.minutes; });
      const parts = dateStr.split('-').map(Number);
      const dow = new Date(parts[0], parts[1] - 1, parts[2]).getDay();
      return {
        dateStr: dateStr,
        dayOfWeek: dow,
        weekdayName: weekdayNames[dow],
        markedRest: false,
        rawDateLabel: dateStr,
        checkIn: list[0],
        checkOut: list.length >= 2 ? list[list.length - 1] : null,
        leave: null,
        checkInStatus: '',
        checkOutStatus: '',
        isExempt: false,
        hasMissingOut: list.length < 2,
        hasMissingIn: false,
        notes: [],
      };
    });

    return {
      mode: 'rawPunch',
      totalCols: colMap.totalCols,
      rowByDate: null,
      parsed: {
        records: records,
        employeeName: employeeName,
        hasRestTagInSheet: false,
        years: Array.from(yearSet).sort(),
      },
    };
  }

  function buildSummaryText(report) {
    const s = report.summary;
    const range = report.days.length
      ? (report.days[0].dateStr + ' ~ ' + report.days[report.days.length - 1].dateStr)
      : '-';
    const compDays = (s.totalOtMin / (8 * 60)).toFixed(2);
    return [
      '【加班统计汇总】' + (report.employeeName ? (report.employeeName + ' ') : '') + '(' + range + ')',
      '- 平时加班：' + s.weekdayOtHours.toFixed(2) + ' 小时（' + Calc.formatDuration(s.weekdayOtMin) + '，共 ' + s.weekdayOtDays + ' 天）',
      '- 周末加班：' + s.weekendOtHours + ' 小时（共 ' + s.weekendOtDays + ' 天）',
      '- 加班总计：' + s.totalOtHours.toFixed(2) + ' 小时（约合 ' + compDays + ' 天调休）',
      '- 出勤概览：有效工作日 ' + s.validWorkDays + ' 天，迟到 ' + s.lateDays + ' 天，未完成跳过 ' + s.incompleteDays + ' 天',
    ].join('\n');
  }

  function saveToWorkbenchAndOpen(extracted, report) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
    const days = report.days;
    const range = days.length
      ? (days[0].dateStr.slice(0, 7) + ' (' + days[0].dateStr.slice(5) + '~' + days[days.length - 1].dateStr.slice(5) + ')')
      : '页面抓取';
    const rangeKey = days.length ? (days[0].dateStr + '_' + days[days.length - 1].dateStr) : String(Date.now());

    chrome.storage.local.get(['ot_ext_history_v1'], function (res) {
      const history = Array.isArray(res && res.ot_ext_history_v1) ? res.ot_ext_history_v1 : [];
      const existing = history.find(function (h) {
        return h.parsed && h.parsed.records && h.parsed.records.length &&
          (h.parsed.records[0].dateStr + '_' + h.parsed.records[h.parsed.records.length - 1].dateStr) === rangeKey;
      });
      const id = existing ? existing.id : ('hr_' + Date.now());
      const entry = {
        id: id,
        label: range + ' · ' + report.summary.totalOtHours.toFixed(1) + 'h',
        fileName: extracted.mode === 'workHour' ? 'HR页面_工作时长' : 'HR页面_原始打卡',
        savedAt: Date.now(),
        parsed: extracted.parsed,
        overrides: existing ? (existing.overrides || {}) : {},
        dayEdits: existing ? (existing.dayEdits || {}) : {},
        summary: report.summary,
        employeeName: report.employeeName,
        dateRange: days.length ? (days[0].dateStr + ' ~ ' + days[days.length - 1].dateStr) : '-',
      };
      const nextHistory = existing
        ? history.map(function (h) { return h.id === id ? entry : h; })
        : [entry].concat(history).slice(0, 24);

      chrome.storage.local.set({ ot_ext_history_v1: nextHistory, ot_ext_active_id_v1: id }, function () {
        chrome.runtime.sendMessage({ type: 'OPEN_WORKBENCH' });
      });
    });
  }

  /**
   * 渲染：1）表格上方汇总条；2）表格 tbody 底部汇总行；3）每日行内小徽章
   */
  function renderForGrid(grid, extracted, report) {
    const s = report.summary;
    const compDays = (s.totalOtMin / (8 * 60)).toFixed(2);
    const range = report.days.length
      ? (report.days[0].dateStr.slice(5) + ' ~ ' + report.days[report.days.length - 1].dateStr.slice(5))
      : '';
    const editedCount = report.days.filter(function (d) { return d.isManuallyEdited; }).length;
    const sig = [
      extracted.mode,
      report.days.length,
      s.weekdayOtMin,
      s.weekendOtMin,
      s.lateDays,
      s.incompleteDays,
      s.totalLeaveMin,
      editedCount,
      userConfig.hourlyRate || 0,
      userConfig.weekendDeductDinner ? 1 : 0,
      userConfig.weekendMinHours,
    ].join('|');

    if (grid.dataset.otSig === sig && grid.querySelector('tr.ot-hr-summary-row')) {
      return;
    }
    grid.dataset.otSig = sig;

    // 1. 更新或插入表格上方的「加班汇总条」
    let bar = grid.previousElementSibling;
    if (!bar || !bar.classList || !bar.classList.contains('ot-hr-bar')) {
      bar = document.createElement('div');
      bar.className = 'ot-hr-bar';
      bar.setAttribute('data-ot-ext', '1');
      grid.parentNode.insertBefore(bar, grid);
    }

    let payHtml = '';
    if (userConfig.hourlyRate > 0) {
      const pay = (s.weekdayOtMin / 60) * userConfig.hourlyRate * 1.5 + (s.weekendOtMin / 60) * userConfig.hourlyRate * 2;
      payHtml = '<span class="ot-hr-pill muted">参考加班费 <strong>¥' + Math.round(pay) + '</strong></span>';
    }
    const lateHtml = s.lateDays > 0
      ? '<span class="ot-hr-pill warn">迟到 <strong>' + s.lateDays + '</strong> 天</span>'
      : '';

    bar.innerHTML =
      '<div class="ot-hr-bar-left">' +
        '<span class="ot-hr-title">⏱ 加班自动汇总（' + range + '）</span>' +
        '<div class="ot-hr-metrics">' +
          '<span class="ot-hr-pill weekday">平时加班 <strong>' + s.weekdayOtHours.toFixed(2) + 'h</strong>（' + Calc.formatDuration(s.weekdayOtMin) + ' · ' + s.weekdayOtDays + '天）</span>' +
          '<span class="ot-hr-pill weekend">周末加班 <strong>' + s.weekendOtHours + 'h</strong>（' + s.weekendOtDays + '天）</span>' +
          '<span class="ot-hr-pill total">总计 <strong>' + s.totalOtHours.toFixed(2) + 'h</strong>（≈ ' + compDays + '天调休）</span>' +
          lateHtml +
          (s.incompleteDays > 0 ? '<span class="ot-hr-pill muted">未签退跳过 ' + s.incompleteDays + ' 天</span>' : '') +
          payHtml +
        '</div>' +
      '</div>' +
      '<div class="ot-hr-bar-actions">' +
        '<button type="button" class="ot-hr-btn" data-act="copy">复制汇总</button>' +
        '<button type="button" class="ot-hr-btn primary" data-act="workbench">请假/补录/导出</button>' +
      '</div>';

    bar.querySelector('[data-act="copy"]').onclick = function () {
      const btn = this;
      navigator.clipboard.writeText(buildSummaryText(report)).then(function () {
        btn.textContent = '已复制 ✓';
        setTimeout(function () { btn.textContent = '复制汇总'; }, 1600);
      });
    };
    bar.querySelector('[data-act="workbench"]').onclick = function () {
      saveToWorkbenchAndOpen(extracted, report);
    };

    // 2. 在原表格 tbody 末尾插入汇总行 tr.ot-hr-summary-row
    const tbody = grid.querySelector('.ui-table-grid-body table tbody');
    if (tbody) {
      const oldRow = tbody.querySelector('tr.ot-hr-summary-row');
      if (oldRow) oldRow.remove();

      const tr = document.createElement('tr');
      tr.className = 'ot-hr-summary-row';
      tr.setAttribute('data-ot-ext', '1');

      const td = document.createElement('td');
      td.colSpan = Math.max(1, extracted.totalCols || 10);
      td.innerHTML =
        '<div class="ot-hr-summary-sticky">' +
          '<span class="s-label">📊 加班汇总行</span>' +
          '<span>平时加班：<span class="s-wk">' + s.weekdayOtHours.toFixed(2) + ' 小时</span>（' + Calc.formatDuration(s.weekdayOtMin) + '，' + s.weekdayOtDays + '天）</span>' +
          '<span>周末加班：<span class="s-we">' + s.weekendOtHours + ' 小时</span>（' + s.weekendOtDays + '天）</span>' +
          '<span>合计：<span class="s-tot">' + s.totalOtHours.toFixed(2) + ' 小时</span>（约 ' + compDays + ' 天调休）</span>' +
          '<span class="s-muted">有效工作日 ' + s.validWorkDays + ' 天 · 迟到 ' + s.lateDays + ' 天 · 未完成跳过 ' + s.incompleteDays + ' 天</span>' +
        '</div>';
      tr.appendChild(td);
      tbody.appendChild(tr);
    }

    // 3. 在「工作时长」表的每一行日期旁直接标注当日加班标签
    if (extracted.rowByDate) {
      report.days.forEach(function (d) {
        const ref = extracted.rowByDate.get(d.dateStr);
        if (!ref || !ref.dateCell) return;
        ref.dateCell.querySelectorAll('[data-ot-ext]').forEach(function (el) { el.remove(); });

        if (d.overtimeCategory === 'weekday') {
          const b = document.createElement('span');
          b.className = 'ot-hr-day-badge weekday';
          b.setAttribute('data-ot-ext', '1');
          b.title = d.formulaText;
          b.textContent = '+' + d.overtimeHours.toFixed(2) + 'h';
          ref.dateCell.appendChild(b);
        } else if (d.overtimeCategory === 'weekend') {
          const b = document.createElement('span');
          b.className = 'ot-hr-day-badge weekend';
          b.setAttribute('data-ot-ext', '1');
          b.title = d.formulaText;
          b.textContent = '周末+' + d.overtimeHours + 'h';
          ref.dateCell.appendChild(b);
        } else if (d.status === 'incomplete') {
          const b = document.createElement('span');
          b.className = 'ot-hr-day-badge incomplete';
          b.setAttribute('data-ot-ext', '1');
          b.title = d.formulaText;
          b.textContent = '未签退';
          ref.dateCell.appendChild(b);
        }

        if (d.isLate) {
          const lb = document.createElement('span');
          lb.className = 'ot-hr-day-badge late';
          lb.setAttribute('data-ot-ext', '1');
          lb.textContent = '迟到' + d.lateMin + '分';
          ref.dateCell.appendChild(lb);
        }

        if (d.isManuallyEdited) {
          const eb = document.createElement('span');
          eb.className = 'ot-hr-day-badge edited';
          eb.setAttribute('data-ot-ext', '1');
          eb.title = d.formulaText;
          eb.textContent = '已修正';
          ref.dateCell.appendChild(eb);
        }
      });
    }
  }

  function scanAndInject() {
    const grids = document.querySelectorAll('.ui-table-grid');
    grids.forEach(function (grid) {
      const headTable = grid.querySelector('.ui-table-grid-header table');
      const bodyTable = grid.querySelector('.ui-table-grid-body table');
      if (!headTable || !bodyTable) return;

      const extracted =
        extractFromWorkHourTable(headTable, bodyTable) ||
        extractFromRawPunchTable(headTable, bodyTable);
      if (!extracted) return;

      if (extracted.parsed.years && extracted.parsed.years.length) {
        requestHolidayYears(extracted.parsed.years);
      }

      const report = Calc.calculateReport(extracted.parsed, {
        overrides: savedOverrides,
        dayEdits: savedDayEdits,
        holidayMap: holidayMap,
        config: userConfig,
      });

      renderForGrid(grid, extracted, report);
    });
  }

  let scanTimer = null;
  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanAndInject, 260);
  }

  // 监听 SPA 页面切换 Tab、翻页、切换月份（忽略我们自己注入的节点）
  const observer = new MutationObserver(function (mutations) {
    let relevant = false;
    for (let i = 0; i < mutations.length; i++) {
      const t = mutations[i].target;
      if (t && t.closest && t.closest('[data-ot-ext]')) continue;
      relevant = true;
      break;
    }
    if (relevant) scheduleScan();
  });

  observer.observe(document.body, { childList: true, subtree: true });
  loadStoredState();
  scheduleScan();
})();
