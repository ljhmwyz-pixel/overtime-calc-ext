(function () {
  'use strict';

  const Calc = window.OvertimeCalc;
  const hasChromeStorage = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;

  // 统一本地存储适配（优先 chrome.storage.local，降级 localStorage）
  const Store = {
    async get(key, fallback) {
      if (hasChromeStorage) {
        return new Promise(function (resolve) {
          chrome.storage.local.get([key], function (res) {
            resolve(res && res[key] !== undefined ? res[key] : fallback);
          });
        });
      }
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (_) {
        return fallback;
      }
    },
    async set(key, value) {
      if (hasChromeStorage) {
        return new Promise(function (resolve) {
          const obj = {};
          obj[key] = value;
          chrome.storage.local.set(obj, function () { resolve(); });
        });
      }
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (_) {}
    },
  };

  const KEYS = {
    CONFIG: 'ot_ext_config_v2',
    HISTORY: 'ot_ext_history_v1',   // Array of { id, label, fileName, savedAt, parsed, overrides, dayEdits, summary }
    ACTIVE_ID: 'ot_ext_active_id_v1',
    HOLIDAY_PREFIX: 'ot_ext_holiday_',
  };

  const state = {
    activeId: null,
    history: [],
    parsed: null,
    report: null,
    fileName: '',
    overrides: {},
    dayEdits: {},
    holidayMap: Object.assign({}, Calc.BUILTIN_HOLIDAYS),
    editingDate: null,
    selectedDate: null,
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    filter: 'all',
    config: {
      weekendDeductDinner: false,
      weekendMinHours: 0.5,
      hourlyRate: 0,
      applyEdits: true,
    },
  };

  const $ = function (id) { return document.getElementById(id); };
  const dropZone = $('dropZone');
  const fileInput = $('fileInput');
  const fileBadge = $('fileBadge');
  const rulesPanel = $('rulesPanel');
  const summarySection = $('summarySection');
  const tableSection = $('tableSection');
  const tableBody = $('tableBody');
  const historyWrap = $('historyWrap');
  const historySelect = $('historySelect');
  const btnDeleteHistory = $('btnDeleteHistory');
  const btnPaste = $('btnPaste');
  const btnExport = $('btnExport');
  const btnCopySummary = $('btnCopySummary');
  const btnToggleRules = $('btnToggleRules');
  const btnResetAll = $('btnResetAll');
  const btnOpenFullTab = $('btnOpenFullTab');
  const calStatusPill = $('calStatusPill');
  const optWeekendDinner = $('optWeekendDinner');
  const optWeekendMinHours = $('optWeekendMinHours');
  const optHourlyRate = $('optHourlyRate');
  const optApplyEdits = $('optApplyEdits');
  const filterPills = $('filterPills');
  const calMonthTitle = $('calMonthTitle');
  const calDaysGrid = $('calDaysGrid');
  const calSelectedTip = $('calSelectedTip');
  const toastEl = $('toast');

  const editModal = $('editModal');
  const modalTitle = $('modalTitle');
  const modalSub = $('modalSub');
  const editCheckIn = $('editCheckIn');
  const editCheckOut = $('editCheckOut');
  const editLeaveStart = $('editLeaveStart');
  const editLeaveEnd = $('editLeaveEnd');
  const editManualOt = $('editManualOt');

  const pasteModal = $('pasteModal');
  const pasteTextarea = $('pasteTextarea');

  // 窄屏侧边栏模式下显示「全屏」按钮
  if (window.innerWidth < 720 && typeof chrome !== 'undefined' && chrome.tabs) {
    btnOpenFullTab.classList.remove('hidden');
    btnOpenFullTab.addEventListener('click', function () {
      chrome.tabs.create({ url: chrome.runtime.getURL('app.html') });
    });
  }

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.add('hidden'); }, 2600);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function updateCalPill(mode, text) {
    calStatusPill.classList.remove('synced', 'builtin');
    if (mode === 'synced') calStatusPill.classList.add('synced');
    if (mode === 'builtin') calStatusPill.classList.add('builtin');
    calStatusPill.innerHTML = '<span class="dot"></span><span>' + escapeHtml(text) + '</span>';
  }

  async function fetchJsonWithTimeout(url, timeoutMs) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;
    try {
      const resp = await fetch(url, controller ? { signal: controller.signal } : undefined);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return await resp.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function syncHolidayYear(year, forceRefresh) {
    if (!year) return false;
    const cacheKey = KEYS.HOLIDAY_PREFIX + year;

    if (!forceRefresh) {
      const cached = await Store.get(cacheKey, null);
      if (cached && cached.map && Object.keys(cached.map).length > 0) {
        Object.assign(state.holidayMap, cached.map);
        return true;
      }
    }

    const sources = [
      {
        url: 'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/' + year + '.json',
        parse: function (data) {
          if (!data || !Array.isArray(data.days)) return null;
          const map = {};
          data.days.forEach(function (d) {
            if (d && d.date) map[d.date] = { name: d.name || '节假日', isOffDay: Boolean(d.isOffDay) };
          });
          return map;
        },
      },
      {
        url: 'https://fastly.jsdelivr.net/gh/NateScarlet/holiday-cn@master/' + year + '.json',
        parse: function (data) {
          if (!data || !Array.isArray(data.days)) return null;
          const map = {};
          data.days.forEach(function (d) {
            if (d && d.date) map[d.date] = { name: d.name || '节假日', isOffDay: Boolean(d.isOffDay) };
          });
          return map;
        },
      },
      {
        url: 'https://timor.tech/api/holiday/year/' + year + '/',
        parse: function (data) {
          if (!data || !data.holiday || typeof data.holiday !== 'object') return null;
          const map = {};
          Object.keys(data.holiday).forEach(function (k) {
            const item = data.holiday[k];
            if (item && item.date) map[item.date] = { name: item.name || '节假日', isOffDay: Boolean(item.holiday) };
          });
          return map;
        },
      },
    ];

    for (let i = 0; i < sources.length; i++) {
      try {
        const data = await fetchJsonWithTimeout(sources[i].url, 4500);
        const map = sources[i].parse(data);
        if (map && Object.keys(map).length > 0) {
          Object.assign(state.holidayMap, map);
          await Store.set(cacheKey, { ts: Date.now(), map: map });
          return true;
        }
      } catch (_) {}
    }
    return false;
  }

  async function syncYearsForCurrentData(forceRefresh) {
    const years = state.parsed && state.parsed.years && state.parsed.years.length
      ? state.parsed.years
      : ['2026'];

    updateCalPill('', '正在同步 ' + years.join('/') + ' 年法定日历...');
    let anyOnline = false;
    for (let i = 0; i < years.length; i++) {
      if (await syncHolidayYear(years[i], forceRefresh)) anyOnline = true;
    }

    if (anyOnline) {
      updateCalPill('synced', years.join('/') + ' 年法定日历已同步');
      if (state.parsed) recalcAndRender(true);
      if (forceRefresh) showToast('已刷新 ' + years.join('/') + ' 年法定节假日与补班日历');
    } else if (years.every(function (y) { return y === '2026'; })) {
      updateCalPill('builtin', '已启用内置 2026 法定日历');
    } else {
      updateCalPill('', '离线兜底模式');
    }
  }

  function renderHistorySelect() {
    if (!state.history.length) {
      historyWrap.classList.add('hidden');
      return;
    }
    historyWrap.classList.remove('hidden');
    historySelect.innerHTML = state.history.map(function (item) {
      const selected = item.id === state.activeId ? ' selected' : '';
      return '<option value="' + escapeHtml(item.id) + '"' + selected + '>' + escapeHtml(item.label) + '</option>';
    }).join('');
  }

  async function persistCurrentToHistory() {
    if (!state.parsed || !state.report) return;
    const days = state.report.days;
    const range = days.length ? (days[0].dateStr.slice(0, 7) + ' (' + days[0].dateStr.slice(5) + '~' + days[days.length - 1].dateStr.slice(5) + ')') : state.fileName;
    const id = state.activeId || ('rec_' + Date.now());
    state.activeId = id;

    const entry = {
      id: id,
      label: range + ' · ' + state.report.summary.totalOtHours.toFixed(1) + 'h',
      fileName: state.fileName,
      savedAt: Date.now(),
      parsed: state.parsed,
      overrides: state.overrides,
      dayEdits: state.dayEdits,
      summary: state.report.summary,
      employeeName: state.report.employeeName,
      dateRange: days.length ? (days[0].dateStr + ' ~ ' + days[days.length - 1].dateStr) : '-',
    };

    const idx = state.history.findIndex(function (h) { return h.id === id; });
    if (idx >= 0) {
      state.history[idx] = entry;
    } else {
      state.history.unshift(entry);
      if (state.history.length > 24) state.history = state.history.slice(0, 24);
    }

    renderHistorySelect();
    await Store.set(KEYS.HISTORY, state.history);
    await Store.set(KEYS.ACTIVE_ID, state.activeId);
  }

  function activateHistoryItem(item) {
    if (!item) return;
    state.activeId = item.id;
    state.parsed = item.parsed;
    state.fileName = item.fileName || '历史记录';
    state.overrides = item.overrides || {};
    state.dayEdits = item.dayEdits || {};
    state.filter = 'all';
    state.selectedDate = null;
    if (state.parsed.records.length) {
      const p = state.parsed.records[0].dateStr.split('-').map(Number);
      state.calYear = p[0];
      state.calMonth = p[1] - 1;
    }

    filterPills.querySelectorAll('.pill').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.filter === 'all');
    });

    fileBadge.textContent = '当前档案：' + state.fileName + '（共 ' + state.parsed.records.length + ' 天）';
    fileBadge.classList.remove('hidden');
    summarySection.classList.remove('hidden');
    tableSection.classList.remove('hidden');
    btnExport.disabled = false;
    btnCopySummary.disabled = false;

    renderHistorySelect();
    recalcAndRender(false);
    Store.set(KEYS.ACTIVE_ID, state.activeId);
  }

  function loadMatrix(matrix, sourceName) {
    const parsed = Calc.parseAttendanceRows(matrix);
    if (!parsed.records.length) {
      if (parsed.isSummaryOnly) {
        showToast('该表为汇总统计表（仅含次数，无每日打卡时间），请导入含每日签到/签退时间的明细表');
      } else {
        showToast('未识别到有效的考勤日期与时间数据，请检查表格内容');
      }
      return;
    }

    // 若同日期范围已有归档，覆盖该归档以免重复堆叠
    const rangeKey = parsed.records[0].dateStr + '_' + parsed.records[parsed.records.length - 1].dateStr;
    const existing = state.history.find(function (h) {
      return h.parsed && h.parsed.records && h.parsed.records.length &&
        (h.parsed.records[0].dateStr + '_' + h.parsed.records[h.parsed.records.length - 1].dateStr) === rangeKey;
    });

    state.activeId = existing ? existing.id : ('rec_' + Date.now());
    state.parsed = parsed;
    state.fileName = sourceName;
    state.overrides = {};
    state.dayEdits = {};
    state.filter = 'all';
    state.selectedDate = null;
    if (parsed.records.length) {
      const p = parsed.records[0].dateStr.split('-').map(Number);
      state.calYear = p[0];
      state.calMonth = p[1] - 1;
    }

    filterPills.querySelectorAll('.pill').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.filter === 'all');
    });

    fileBadge.textContent = '已导入：' + sourceName + '（共 ' + parsed.records.length + ' 天）';
    fileBadge.classList.remove('hidden');
    summarySection.classList.remove('hidden');
    tableSection.classList.remove('hidden');
    btnExport.disabled = false;
    btnCopySummary.disabled = false;

    recalcAndRender(true);
    syncYearsForCurrentData(false);
    showToast('已成功解析 ' + parsed.records.length + ' 天考勤数据并自动归档');
  }

  function recalcAndRender(shouldPersist) {
    if (!state.parsed) return;
    const apply = state.config.applyEdits !== false;
    state.report = Calc.calculateReport(state.parsed, {
      overrides: apply ? state.overrides : {},
      dayEdits: apply ? state.dayEdits : {},
      holidayMap: state.holidayMap,
      config: state.config,
    });
    renderSummary(state.report);
    renderCalendar(state.report);
    renderTable(state.report);
    if (shouldPersist !== false && apply) {
      persistCurrentToHistory();
    }
  }

  function renderCalendar(report) {
    if (!calDaysGrid) return;
    const y = state.calYear;
    const m = state.calMonth;
    calMonthTitle.textContent = y + ' 年 ' + (m + 1) + ' 月';

    const dayMap = new Map();
    if (report && report.days) {
      report.days.forEach(function (d) { dayMap.set(d.dateStr, d); });
    }

    const firstDow = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const cells = [];

    for (let i = 0; i < firstDow; i++) {
      cells.push('<div class="cal-cell"></div>');
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(day).padStart(2, '0');
      const dow = new Date(y, m, day).getDay();
      const d = dayMap.get(dateStr);
      const hInfo = state.holidayMap[dateStr];
      const classes = ['cal-cell', 'in-month'];
      let subText = '';
      const dots = [];

      // 计算日历角标：法定节假日标「节」，调休补班标「班」，普通周末标「休」，普通工作日留白
      const isStatutoryHoliday = Boolean(hInfo && hInfo.isOffDay);
      const effectiveDayType = d
        ? d.dayType
        : (hInfo ? (hInfo.isOffDay ? 'weekend' : 'makeup') : ((dow === 0 || dow === 6) ? 'weekend' : 'workday'));

      let cornerHtml = '';
      if (effectiveDayType === 'makeup') {
        cornerHtml = '<span class="cal-corner makeup" title="' + escapeHtml(hInfo ? (hInfo.name + '补班') : '调休补班') + '">班</span>';
        if (!d) classes.push('is-makeup-bg');
      } else if (isStatutoryHoliday && effectiveDayType === 'weekend') {
        cornerHtml = '<span class="cal-corner holiday" title="' + escapeHtml(hInfo.name + '（法定节假日）') + '">节</span>';
        if (!d) classes.push('is-holiday-bg');
      } else if (effectiveDayType === 'weekend') {
        cornerHtml = '<span class="cal-corner rest" title="普通周末休息日">休</span>';
      }

      if (d) {
        classes.push('has-data');
        if (d.overtimeCategory === 'weekday') {
          classes.push('cat-weekday');
          subText = '+' + d.overtimeHours.toFixed(1).replace(/\.0$/, '') + 'h';
        } else if (d.overtimeCategory === 'weekend') {
          classes.push('cat-weekend');
          subText = '+' + d.overtimeHours + 'h';
        } else if (d.status === 'incomplete') {
          classes.push('cat-incomplete');
          subText = '缺卡';
        } else if (d.status === 'rest') {
          classes.push('cat-rest');
          subText = hInfo && hInfo.isOffDay ? hInfo.name.slice(0, 2) : '';
        }
        if (d.isLate) dots.push('<span class="cal-dot late" title="迟到"></span>');
        if (d.leaveWorkMin > 0) dots.push('<span class="cal-dot leave" title="请假"></span>');
        if (d.isManuallyEdited) dots.push('<span class="cal-dot edited" title="已修正"></span>');
      } else if (hInfo) {
        subText = hInfo.isOffDay ? hInfo.name.slice(0, 2) : '补班';
      }

      if (state.selectedDate === dateStr) classes.push('is-selected');
      const dayTypeDesc = effectiveDayType === 'makeup'
        ? (hInfo ? hInfo.name + '补班(工作日)' : '补班(工作日)')
        : (effectiveDayType === 'weekend' ? (hInfo && hInfo.isOffDay ? hInfo.name + '(休息日)' : '休息日') : '工作日');

      cells.push(
        '<button type="button" class="' + classes.join(' ') + '"' +
          (d ? (' data-cal-date="' + dateStr + '"') : ' disabled') +
          ' title="' + escapeHtml(dateStr + ' ' + dayTypeDesc + (d ? (' · ' + d.formulaText) : '')) + '">' +
          cornerHtml +
          '<span class="cal-day-num">' + day + '</span>' +
          (subText ? ('<span class="cal-day-sub">' + escapeHtml(subText) + '</span>') : '') +
          (dots.length ? ('<span class="cal-dots">' + dots.join('') + '</span>') : '') +
        '</button>'
      );
    }

    calDaysGrid.innerHTML = cells.join('');

    if (state.selectedDate) {
      calSelectedTip.innerHTML = '<span>已按月历定位：' + escapeHtml(state.selectedDate) + '</span><button type="button" id="btnClearCalDate">显示全部</button>';
      calSelectedTip.classList.remove('hidden');
      const clr = $('btnClearCalDate');
      if (clr) {
        clr.onclick = function () {
          state.selectedDate = null;
          renderCalendar(state.report);
          renderTable(state.report);
        };
      }
    } else {
      calSelectedTip.classList.add('hidden');
    }
  }

  function renderSummary(report) {
    const s = report.summary;
    $('valWeekdayHours').textContent = s.weekdayOtHours.toFixed(2);
    $('valWeekdaySub').textContent = Calc.formatDuration(s.weekdayOtMin) + ' · 共 ' + s.weekdayOtDays + ' 天';

    $('valWeekendHours').textContent = s.weekendOtHours.toFixed(1).replace(/\.0$/, '');
    $('valWeekendSub').textContent = '共 ' + s.weekendOtDays + ' 天（就近整小时，最多 8h）';

    $('valTotalHours').textContent = s.totalOtHours.toFixed(2);
    const compDays = (s.totalOtMin / (8 * 60)).toFixed(2);
    let totalSub = '约合 ' + compDays + ' 天调休（' + Calc.formatDuration(s.totalOtMin) + '）';
    if (state.config.hourlyRate > 0) {
      const pay = (s.weekdayOtMin / 60) * state.config.hourlyRate * 1.5 + (s.weekendOtMin / 60) * state.config.hourlyRate * 2;
      totalSub += ' · 参考加班费约 ¥' + Math.round(pay);
    }
    $('valTotalSub').textContent = totalSub;

    $('valEmployee').textContent = report.employeeName ? report.employeeName : (s.totalRecords + ' 天记录');
    const metaParts = ['有效工作日 ' + s.validWorkDays + ' 天'];
    if (s.lateDays > 0) metaParts.push('迟到 ' + s.lateDays + ' 天');
    if (s.totalLeaveHours > 0) metaParts.push('请假 ' + s.totalLeaveHours + 'h');
    metaParts.push('未完成 ' + s.incompleteDays + ' 天');
    $('valMetaSub').textContent = metaParts.join(' · ');
  }

  function filterDays(days) {
    let list = days;
    if (state.selectedDate) {
      list = list.filter(function (d) { return d.dateStr === state.selectedDate; });
    }
    switch (state.filter) {
      case 'overtime': return list.filter(function (d) { return d.overtimeMin > 0; });
      case 'weekday': return list.filter(function (d) { return d.overtimeCategory === 'weekday'; });
      case 'weekend': return list.filter(function (d) { return d.overtimeCategory === 'weekend'; });
      case 'abnormal': return list.filter(function (d) { return d.status === 'incomplete' || d.isLate || d.leaveWorkMin > 0 || d.isManuallyEdited; });
      default: return list;
    }
  }

  function renderTable(report) {
    const rows = filterDays(report.days);
    if (!rows.length) {
      tableBody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:#64748b;padding:28px;">当前筛选条件下暂无记录</td></tr>';
      return;
    }

    tableBody.innerHTML = rows.map(function (d) {
      const isWk = d.dayOfWeek === 0 || d.dayOfWeek === 6;
      const trClass = d.status === 'rest' ? 'row-rest' : (d.status === 'incomplete' ? 'row-incomplete' : '');

      const holidayTag = d.holidayInfo
        ? ('<span class="holiday-tag ' + (d.holidayInfo.isOffDay ? 'off' : 'makeup') + '">' +
           escapeHtml(d.holidayInfo.name + (d.holidayInfo.isOffDay ? '休' : '补班')) + '</span>')
        : '';

      const punchText = d.status === 'rest' && !d.leaveWorkMin
        ? '<span style="color:#94a3b8">' + (d.isExempt ? '免打卡' : '正常休息') + '</span>'
        : ((d.checkIn ? escapeHtml(d.checkIn.shortTime) : '<span style="color:#d97706">缺签到</span>') +
           ' ~ ' +
           (d.checkOut ? escapeHtml(d.checkOut.shortTime) : '<span style="color:#d97706">未签退</span>'));

      const noteHtml = d.notes && d.notes.length
        ? '<span class="punch-note">' + escapeHtml(d.notes.join(' · ')) + '</span>'
        : '';

      let stdText = '-';
      if (d.status === 'normal') {
        stdText = d.dayType === 'weekend'
          ? (Calc.formatMinutesToHHMM(d.effectiveStartMin) + ' 起算 (周末)')
          : (Calc.formatMinutesToHHMM(d.effectiveStartMin) + ' / ' + Calc.formatMinutesToHHMM(d.stdEndMin));
      }

      const badges = [];
      if (d.status === 'rest') badges.push('<span class="badge badge-neutral">休息</span>');
      else if (d.status === 'incomplete') badges.push('<span class="badge badge-warn">未完成(不计)</span>');
      else if (d.overtimeCategory === 'weekday') badges.push('<span class="badge badge-weekday">平时加班</span>');
      else if (d.overtimeCategory === 'weekend') badges.push('<span class="badge badge-weekend">周末加班</span>');
      else badges.push('<span class="badge badge-neutral">无加班</span>');

      if (d.isLate) badges.push('<span class="badge badge-late">迟到 ' + d.lateMin + '分</span>');
      if (d.leaveWorkMin > 0) badges.push('<span class="badge badge-leave">请假 ' + escapeHtml(d.leaveLabel) + '</span>');
      if (d.isManuallyEdited) badges.push('<span class="badge badge-edited">已修正</span>');

      let otHtml = '<span class="ot-val zero">0</span>';
      if (d.overtimeCategory === 'weekday') {
        otHtml = '<span class="ot-val weekday">' + d.overtimeHours.toFixed(2) + ' h</span><span class="ot-sub">' + Calc.formatDuration(d.overtimeMin) + '</span>';
      } else if (d.overtimeCategory === 'weekend') {
        otHtml = '<span class="ot-val weekend">' + d.overtimeHours + ' h</span><span class="ot-sub">净 ' + Calc.formatDuration(d.netWeekendMin) + '</span>';
      }

      return (
        '<tr class="' + trClass + '">' +
          '<td class="date-cell"><span class="date-main">' + escapeHtml(d.dateStr) + '</span><span class="date-week ' + (isWk ? 'is-wk' : '') + '">' + escapeHtml(d.weekdayName) + '</span>' + holidayTag + '</td>' +
          '<td data-label="日历类型"><select class="day-select type-' + d.dayType + '" data-date="' + escapeHtml(d.dateStr) + '">' +
            '<option value="workday"' + (d.dayType === 'workday' ? ' selected' : '') + '>工作日</option>' +
            '<option value="makeup"' + (d.dayType === 'makeup' ? ' selected' : '') + '>补班(按工作日)</option>' +
            '<option value="weekend"' + (d.dayType === 'weekend' ? ' selected' : '') + '>周末/休息日</option>' +
          '</select></td>' +
          '<td class="punch-pair" data-label="打卡">' + punchText + noteHtml + '</td>' +
          '<td class="punch-pair" data-label="基准">' + escapeHtml(stdText) + '</td>' +
          '<td data-label="状态"><div class="badges-stack">' + badges.join('') + '</div></td>' +
          '<td class="col-num" data-label="加班时长">' + otHtml + '</td>' +
          '<td class="formula-cell" data-label="明细">' + escapeHtml(d.formulaText) + '</td>' +
          '<td class="col-action"><button class="btn-link btn-edit-day" data-date="' + escapeHtml(d.dateStr) + '" type="button">修正/请假</button></td>' +
        '</tr>'
      );
    }).join('');
  }

  function openEditModal(dateStr) {
    if (!state.report) return;
    const day = state.report.days.find(function (d) { return d.dateStr === dateStr; });
    if (!day) return;

    state.editingDate = dateStr;
    modalTitle.textContent = '修正打卡 / 请假（' + dateStr + ' ' + day.weekdayName + '）';
    const rawRec = state.parsed.records.find(function (r) { return r.dateStr === dateStr; });
    modalSub.textContent = '原始打卡：签到 ' + (rawRec && rawRec.checkIn ? rawRec.checkIn.shortTime : '无') +
      ' / 签退 ' + (rawRec && rawRec.checkOut ? rawRec.checkOut.shortTime : '无');

    editCheckIn.value = day.checkIn ? day.checkIn.shortTime : '';
    editCheckOut.value = day.checkOut ? day.checkOut.shortTime : '';
    editLeaveStart.value = day.leave ? Calc.formatMinutesToHHMM(day.leave.startMin) : '';
    editLeaveEnd.value = day.leave ? Calc.formatMinutesToHHMM(day.leave.endMin) : '';
    editManualOt.value = day.manualOvertimeHours != null ? String(day.manualOvertimeHours) : '';
    editModal.classList.remove('hidden');
  }

  function closeEditModal() {
    state.editingDate = null;
    editModal.classList.add('hidden');
  }

  function saveEditModal() {
    const dateStr = state.editingDate;
    if (!dateStr) return;

    const rawRec = state.parsed.records.find(function (r) { return r.dateStr === dateStr; });
    const inMin = editCheckIn.value ? Calc.parseHHMM(editCheckIn.value) : null;
    const outMin = editCheckOut.value ? Calc.parseHHMM(editCheckOut.value) : null;
    if (inMin != null && outMin != null && outMin <= inMin) {
      showToast('签退时间必须晚于签到时间');
      return;
    }

    const lsMin = editLeaveStart.value ? Calc.parseHHMM(editLeaveStart.value) : null;
    const leMin = editLeaveEnd.value ? Calc.parseHHMM(editLeaveEnd.value) : null;
    let leave = null;
    if (lsMin != null || leMin != null) {
      if (lsMin == null || leMin == null || leMin <= lsMin) {
        showToast('请假起止时间不完整，或结束时间需晚于开始时间');
        return;
      }
      leave = { startMin: lsMin, endMin: leMin };
    }

    const rawManualOt = editManualOt.value.trim();
    let manualOvertimeHours = null;
    if (rawManualOt !== '') {
      const parsedOt = parseFloat(rawManualOt);
      if (Number.isNaN(parsedOt) || parsedOt < 0 || parsedOt > 16) {
        showToast('填报加班小时需在 0 ~ 16 之间');
        return;
      }
      manualOvertimeHours = parsedOt;
    }

    const edit = {};
    const origInMin = rawRec && rawRec.checkIn ? rawRec.checkIn.minutes : null;
    const origOutMin = rawRec && rawRec.checkOut ? rawRec.checkOut.minutes : null;
    if (inMin !== origInMin) edit.checkInMin = inMin;
    if (outMin !== origOutMin) edit.checkOutMin = outMin;
    edit.leave = leave;
    if (manualOvertimeHours != null) edit.manualOvertimeHours = manualOvertimeHours;

    if (state.config.applyEdits === false) {
      state.config.applyEdits = true;
      optApplyEdits.checked = true;
      Store.set(KEYS.CONFIG, state.config);
    }
    state.dayEdits[dateStr] = edit;
    closeEditModal();
    recalcAndRender(true);
    showToast('已保存 ' + dateStr + ' 的修正并重新计算');
  }

  function copySummaryText() {
    if (!state.report) return;
    const r = state.report;
    const s = r.summary;
    const range = r.days.length ? (r.days[0].dateStr + ' ~ ' + r.days[r.days.length - 1].dateStr) : '-';
    const namePart = r.employeeName ? (r.employeeName + ' ') : '';
    const compDays = (s.totalOtMin / (8 * 60)).toFixed(2);
    const lines = [
      '【加班统计汇总】' + namePart + '(' + range + ')',
      '- 平时加班：' + s.weekdayOtHours.toFixed(2) + ' 小时（' + Calc.formatDuration(s.weekdayOtMin) + '，共 ' + s.weekdayOtDays + ' 天）',
      '- 周末加班：' + s.weekendOtHours + ' 小时（共 ' + s.weekendOtDays + ' 天）',
      '- 加班总计：' + s.totalOtHours.toFixed(2) + ' 小时（约合 ' + compDays + ' 天调休）',
      '- 出勤概览：有效工作日 ' + s.validWorkDays + ' 天，迟到 ' + s.lateDays + ' 天，请假 ' + s.totalLeaveHours + ' 小时，未完成跳过 ' + s.incompleteDays + ' 天',
    ];
    navigator.clipboard.writeText(lines.join('\n')).then(function () {
      showToast('已复制汇总文本到剪贴板');
    }).catch(function () {
      showToast('复制失败，请使用导出 Excel');
    });
  }

  function handleFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (e) {
      try {
        const data = new Uint8Array(e.target.result);
        const wb = window.XLSX.read(data, { type: 'array' });
        let best = null;
        let sawSummaryOnly = false;
        wb.SheetNames.forEach(function (name) {
          const sheet = wb.Sheets[name];
          const matrix = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
          const parsed = Calc.parseAttendanceRows(matrix);
          if (parsed.isSummaryOnly) sawSummaryOnly = true;
          const score = parsed.records.length * 10 + (/明细/.test(name) ? 5 : 0);
          if (parsed.records.length > 0 && (!best || score > best.score)) {
            best = { name: name, matrix: matrix, score: score };
          }
        });
        if (!best) {
          showToast(sawSummaryOnly
            ? '该表为「出勤统计报表」(仅含次数汇总，无每日打卡时间)，请导入含每日签到/签退时间的明细表'
            : '未识别到每日打卡日期与时间，请确认表格包含日期与上下班时间');
          return;
        }
        const label = wb.SheetNames.length > 1 ? (file.name + ' · ' + best.name) : file.name;
        loadMatrix(best.matrix, label);
      } catch (err) {
        console.error(err);
        if (window.OvertimeDiagnostics) {
          window.OvertimeDiagnostics.record({
            source: 'app.js',
            stage: 'handleFile',
            code: 'FILE_PARSE_FAILED',
            message: err && err.message ? err.message : String(err),
          });
        }
        showToast('解析文件失败，请确认是有效的 Excel 或 CSV 文件');
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function exportExcel() {
    if (!state.report) return;
    const r = state.report;
    const s = r.summary;
    const dayTypeLabels = { workday: '工作日', makeup: '补班(按工作日)', weekend: '周末/休息日' };
    const catLabels = { weekday: '平时加班', weekend: '周末加班', none: '无加班' };

    const summaryRows = [
      ['项目', '数值', '说明'],
      ['姓名', r.employeeName || '-', ''],
      ['统计日期范围', r.days.length ? (r.days[0].dateStr + ' ~ ' + r.days[r.days.length - 1].dateStr) : '-', '共 ' + s.totalRecords + ' 天'],
      ['平时加班（小时）', s.weekdayOtHours, Calc.formatDuration(s.weekdayOtMin) + '（共 ' + s.weekdayOtDays + ' 天）'],
      ['周末加班（小时）', s.weekendOtHours, '共 ' + s.weekendOtDays + ' 天（就近整小时，最多 8h）'],
      ['加班总计（小时）', s.totalOtHours, '约合 ' + (s.totalOtMin / (8 * 60)).toFixed(2) + ' 天调休'],
      ['有效工作日天数', s.validWorkDays, ''],
      ['迟到天数', s.lateDays, '超过 09:00 按 09:00 算并标识迟到'],
      ['请假总时长（小时）', s.totalLeaveHours, ''],
      ['未签退/跳过天数', s.incompleteDays, '当日未完成不计入'],
    ];

    const detailHeader = [
      '考勤日期', '星期', '法定节假日/补班', '日历类型', '签到时间', '签退时间',
      '是否迟到', '请假时段', '加班类别', '加班时长(小时)', '加班时长(分钟)', '是否手动修正', '计算明细',
    ];
    const detailRows = [detailHeader].concat(r.days.map(function (d) {
      return [
        d.dateStr, d.weekdayName,
        d.holidayInfo ? (d.holidayInfo.name + (d.holidayInfo.isOffDay ? '(休)' : '(补班)')) : '-',
        dayTypeLabels[d.dayType] || d.dayType,
        d.checkIn ? d.checkIn.shortTime : (d.status === 'rest' ? '休息' : '缺卡'),
        d.checkOut ? d.checkOut.shortTime : (d.status === 'rest' ? '休息' : '未签退'),
        d.isLate ? ('迟到 ' + d.lateMin + ' 分') : '否',
        d.leaveLabel || '-',
        d.status === 'incomplete' ? '未完成(跳过)' : (d.status === 'rest' ? '休息' : catLabels[d.overtimeCategory]),
        d.overtimeHours, d.overtimeMin, d.isManuallyEdited ? '是' : '否', d.formulaText,
      ];
    }));

    const wb = window.XLSX.utils.book_new();
    const wsSummary = window.XLSX.utils.aoa_to_sheet(summaryRows);
    const wsDetail = window.XLSX.utils.aoa_to_sheet(detailRows);
    wsSummary['!cols'] = [{ wch: 20 }, { wch: 24 }, { wch: 36 }];
    wsDetail['!cols'] = [
      { wch: 12 }, { wch: 6 }, { wch: 14 }, { wch: 14 }, { wch: 10 }, { wch: 10 },
      { wch: 12 }, { wch: 18 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 52 },
    ];
    window.XLSX.utils.book_append_sheet(wb, wsSummary, '加班汇总');
    window.XLSX.utils.book_append_sheet(wb, wsDetail, '每日加班明细');

    const suffix = r.employeeName ? ('_' + r.employeeName) : '';
    const dateRange = r.days.length ? ('_' + r.days[0].dateStr + '_' + r.days[r.days.length - 1].dateStr) : '';
    window.XLSX.writeFile(wb, '加班统计' + suffix + dateRange + '.xlsx');
    showToast('已导出统计 Excel 文件');
  }

  // 全局拖拽 + 全局 Ctrl+V 粘贴支持
  let dragDepth = 0;
  window.addEventListener('dragenter', function (e) { e.preventDefault(); dragDepth++; document.body.classList.add('global-dragging'); });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('dragleave', function (e) {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) document.body.classList.remove('global-dragging');
  });
  window.addEventListener('drop', function (e) {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('global-dragging');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleFile(file);
  });

  window.addEventListener('paste', function (e) {
    if (!editModal.classList.contains('hidden') || !pasteModal.classList.contains('hidden')) return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (text && /\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}/.test(text)) {
      e.preventDefault();
      loadMatrix(Calc.parsePastedText(text), '剪贴板粘贴数据');
    }
  });

  dropZone.addEventListener('click', function () { fileInput.click(); });
  fileInput.addEventListener('change', function (e) {
    const file = e.target.files && e.target.files[0];
    if (file) handleFile(file);
    fileInput.value = '';
  });

  historySelect.addEventListener('change', function () {
    const item = state.history.find(function (h) { return h.id === historySelect.value; });
    if (item) activateHistoryItem(item);
  });

  btnDeleteHistory.addEventListener('click', async function () {
    if (!state.activeId) return;
    state.history = state.history.filter(function (h) { return h.id !== state.activeId; });
    await Store.set(KEYS.HISTORY, state.history);
    if (state.history.length > 0) {
      activateHistoryItem(state.history[0]);
    } else {
      state.activeId = null;
      state.parsed = null;
      state.report = null;
      await Store.set(KEYS.ACTIVE_ID, null);
      historyWrap.classList.add('hidden');
      fileBadge.classList.add('hidden');
      summarySection.classList.add('hidden');
      tableSection.classList.add('hidden');
      btnExport.disabled = true;
      btnCopySummary.disabled = true;
    }
    showToast('已删除该历史归档');
  });

  tableBody.addEventListener('change', function (e) {
    const sel = e.target.closest('.day-select');
    if (!sel) return;
    state.overrides[sel.dataset.date] = sel.value;
    recalcAndRender(true);
    showToast('已将 ' + sel.dataset.date + ' 切换为「' + sel.options[sel.selectedIndex].text + '」');
  });

  tableBody.addEventListener('click', function (e) {
    const btn = e.target.closest('.btn-edit-day');
    if (btn) openEditModal(btn.dataset.date);
  });

  filterPills.addEventListener('click', function (e) {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    state.filter = btn.dataset.filter;
    filterPills.querySelectorAll('.pill').forEach(function (p) { p.classList.toggle('active', p === btn); });
    if (state.report) renderTable(state.report);
  });

  btnToggleRules.addEventListener('click', function () { rulesPanel.classList.toggle('hidden'); });
  btnCopySummary.addEventListener('click', copySummaryText);
  btnExport.addEventListener('click', exportExcel);
  calStatusPill.addEventListener('click', function () { syncYearsForCurrentData(true); });

  btnPaste.addEventListener('click', function () {
    pasteTextarea.value = '';
    pasteModal.classList.remove('hidden');
    pasteTextarea.focus();
  });
  $('btnClosePaste').addEventListener('click', function () { pasteModal.classList.add('hidden'); });
  $('btnCancelPaste').addEventListener('click', function () { pasteModal.classList.add('hidden'); });
  $('btnConfirmPaste').addEventListener('click', function () {
    const text = pasteTextarea.value.trim();
    if (!text) { showToast('请先粘贴考勤表格内容'); return; }
    pasteModal.classList.add('hidden');
    loadMatrix(Calc.parsePastedText(text), '剪贴板粘贴数据');
  });

  optWeekendDinner.addEventListener('change', function () {
    state.config.weekendDeductDinner = optWeekendDinner.checked;
    Store.set(KEYS.CONFIG, state.config);
    recalcAndRender(true);
  });
  optWeekendMinHours.addEventListener('change', function () {
    const v = parseFloat(optWeekendMinHours.value);
    if (!Number.isNaN(v) && v >= 0 && v <= 2) {
      state.config.weekendMinHours = v;
      Store.set(KEYS.CONFIG, state.config);
      recalcAndRender(true);
    }
  });
  optHourlyRate.addEventListener('change', function () {
    const v = parseFloat(optHourlyRate.value);
    state.config.hourlyRate = !Number.isNaN(v) && v > 0 ? v : 0;
    Store.set(KEYS.CONFIG, state.config);
    recalcAndRender(false);
  });
  optApplyEdits.addEventListener('change', function () {
    state.config.applyEdits = optApplyEdits.checked;
    Store.set(KEYS.CONFIG, state.config);
    recalcAndRender(false);
    showToast(optApplyEdits.checked ? '已启用历史修正与请假覆盖' : '已切换为原始考勤数据对比模式');
  });

  document.querySelectorAll('[data-manual-ot]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      editManualOt.value = btn.dataset.manualOt;
    });
  });

  btnResetAll.addEventListener('click', function () {
    state.overrides = {};
    state.dayEdits = {};
    recalcAndRender(true);
    showToast('已重置当前表所有手动修正与覆盖');
  });

  $('btnCloseModal').addEventListener('click', closeEditModal);
  $('btnCancelModal').addEventListener('click', closeEditModal);
  $('btnSaveModal').addEventListener('click', saveEditModal);
  editModal.addEventListener('click', function (e) { if (e.target === editModal) closeEditModal(); });
  pasteModal.addEventListener('click', function (e) { if (e.target === pasteModal) pasteModal.classList.add('hidden'); });

  window.addEventListener('keydown', function (e) {
    if (!editModal.classList.contains('hidden')) {
      if (e.key === 'Escape') closeEditModal();
      if (e.key === 'Enter') saveEditModal();
    } else if (!pasteModal.classList.contains('hidden')) {
      if (e.key === 'Escape') pasteModal.classList.add('hidden');
    }
  });

  async function ensureCalendarYearSynced() {
    const yStr = String(state.calYear);
    const hasAny = Object.keys(state.holidayMap).some(function (k) { return k.startsWith(yStr + '-'); });
    if (!hasAny) {
      const ok = await syncHolidayYear(yStr, false);
      if (ok) renderCalendar(state.report);
    }
  }

  $('btnCalPrev').addEventListener('click', function () {
    state.calMonth--;
    if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
    renderCalendar(state.report);
    ensureCalendarYearSynced();
  });
  $('btnCalNext').addEventListener('click', function () {
    state.calMonth++;
    if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
    renderCalendar(state.report);
    ensureCalendarYearSynced();
  });
  calDaysGrid.addEventListener('click', function (e) {
    const btn = e.target.closest('[data-cal-date]');
    if (!btn) return;
    const d = btn.dataset.calDate;
    state.selectedDate = state.selectedDate === d ? null : d;
    renderCalendar(state.report);
    renderTable(state.report);
  });

  $('btnExportLogs').addEventListener('click', async function () {
    if (!window.OvertimeDiagnostics) return;
    const count = await window.OvertimeDiagnostics.exportLogs();
    showToast('已导出脱敏诊断日志（共 ' + count + ' 条）');
  });

  document.querySelectorAll('[data-quick-out]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      editCheckOut.value = btn.dataset.quickOut;
    });
  });

  document.querySelectorAll('[data-quick-leave]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const val = btn.dataset.quickLeave;
      if (!val) {
        editLeaveStart.value = '';
        editLeaveEnd.value = '';
      } else {
        const parts = val.split('-');
        editLeaveStart.value = parts[0];
        editLeaveEnd.value = parts[1];
      }
    });
  });

  $('btnRestoreDay').addEventListener('click', function () {
    if (!state.editingDate) return;
    delete state.dayEdits[state.editingDate];
    closeEditModal();
    recalcAndRender(true);
    showToast('已恢复该天原始打卡记录');
  });

  // 初始化：恢复配置 + 恢复上次历史归档 + 同步法定日历
  async function init() {
    const savedCfg = await Store.get(KEYS.CONFIG, null);
    if (savedCfg) {
      state.config = Object.assign(state.config, savedCfg);
      optWeekendDinner.checked = state.config.weekendDeductDinner;
      optWeekendMinHours.value = String(state.config.weekendMinHours);
      optHourlyRate.value = state.config.hourlyRate > 0 ? String(state.config.hourlyRate) : '';
      optApplyEdits.checked = state.config.applyEdits !== false;
    }

    const hist = await Store.get(KEYS.HISTORY, []);
    const activeId = await Store.get(KEYS.ACTIVE_ID, null);
    if (Array.isArray(hist) && hist.length > 0) {
      state.history = hist;
      const target = hist.find(function (h) { return h.id === activeId; }) || hist[0];
      activateHistoryItem(target);
    }

    syncYearsForCurrentData(false);
  }

  init();
})();
