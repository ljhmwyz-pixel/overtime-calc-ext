(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.OvertimeCalc = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BUILTIN_HOLIDAYS = {"2026-01-01":{"name":"元旦","isOffDay":true},"2026-01-02":{"name":"元旦","isOffDay":true},"2026-01-03":{"name":"元旦","isOffDay":true},"2026-01-04":{"name":"元旦","isOffDay":false},"2026-02-14":{"name":"春节","isOffDay":false},"2026-02-15":{"name":"春节","isOffDay":true},"2026-02-16":{"name":"春节","isOffDay":true},"2026-02-17":{"name":"春节","isOffDay":true},"2026-02-18":{"name":"春节","isOffDay":true},"2026-02-19":{"name":"春节","isOffDay":true},"2026-02-20":{"name":"春节","isOffDay":true},"2026-02-21":{"name":"春节","isOffDay":true},"2026-02-22":{"name":"春节","isOffDay":true},"2026-02-23":{"name":"春节","isOffDay":true},"2026-02-28":{"name":"春节","isOffDay":false},"2026-04-04":{"name":"清明节","isOffDay":true},"2026-04-05":{"name":"清明节","isOffDay":true},"2026-04-06":{"name":"清明节","isOffDay":true},"2026-05-01":{"name":"劳动节","isOffDay":true},"2026-05-02":{"name":"劳动节","isOffDay":true},"2026-05-03":{"name":"劳动节","isOffDay":true},"2026-05-04":{"name":"劳动节","isOffDay":true},"2026-05-05":{"name":"劳动节","isOffDay":true},"2026-05-09":{"name":"劳动节","isOffDay":false},"2026-06-19":{"name":"端午节","isOffDay":true},"2026-06-20":{"name":"端午节","isOffDay":true},"2026-06-21":{"name":"端午节","isOffDay":true},"2026-09-20":{"name":"国庆节","isOffDay":false},"2026-09-25":{"name":"中秋节","isOffDay":true},"2026-09-26":{"name":"中秋节","isOffDay":true},"2026-09-27":{"name":"中秋节","isOffDay":true},"2026-10-01":{"name":"国庆节","isOffDay":true},"2026-10-02":{"name":"国庆节","isOffDay":true},"2026-10-03":{"name":"国庆节","isOffDay":true},"2026-10-04":{"name":"国庆节","isOffDay":true},"2026-10-05":{"name":"国庆节","isOffDay":true},"2026-10-06":{"name":"国庆节","isOffDay":true},"2026-10-07":{"name":"国庆节","isOffDay":true},"2026-10-10":{"name":"国庆节","isOffDay":false}};

  const DEFAULT_CONFIG = {
    workStartMin: 8 * 60 + 30,
    flexMaxOffsetMin: 30,
    baseEndMin: 18 * 60,
    lunchStartMin: 12 * 60,
    lunchEndMin: 13 * 60 + 30,
    dinnerMin: 30,
    minWeekdayOtMin: 30,
    weekendDeductDinner: false,
    weekendDinnerStartMin: 18 * 60,
    weekendDinnerEndMin: 18 * 60 + 30,
    weekendTiers: [1, 2, 3, 4, 5, 6, 7, 8],
    weekendMinHours: 0.5,
  };

  const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function normalizeDateStr(text) {
    if (!text) return null;
    const m = String(text).match(/(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return y + '-' + pad2(mo) + '-' + pad2(d);
  }

  function parseHHMM(str) {
    if (!str || typeof str !== 'string') return null;
    const m = str.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!m) return null;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh === 24 && mm === 0) return 24 * 60;
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }

  function formatMinutesToHHMM(totalMin) {
    if (totalMin == null || Number.isNaN(totalMin)) return '-';
    const clamped = Math.max(0, Math.min(24 * 60, Math.floor(totalMin)));
    if (clamped === 24 * 60) return '24:00';
    return pad2(Math.floor(clamped / 60)) + ':' + pad2(clamped % 60);
  }

  function formatDuration(minutes) {
    if (!minutes || minutes <= 0) return '0 分钟';
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    if (h === 0) return m + ' 分钟';
    if (m === 0) return h + ' 小时';
    return h + ' 小时 ' + m + ' 分';
  }

  function formatHours(minutes) {
    return Number((minutes / 60).toFixed(2));
  }

  function getDayOfWeek(dateStr) {
    const parts = dateStr.split('-').map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]).getDay();
  }

  function calcOverlap(startA, endA, startB, endB) {
    const start = Math.max(startA, startB);
    const end = Math.min(endA, endB);
    return Math.max(0, end - start);
  }

  /**
   * 从单元格文本提取当天打卡时间（忽略秒，只取 HH:MM）
   */
  function extractPunchTime(infoText) {
    if (!infoText) return null;
    const text = String(infoText).trim();
    if (!text || /^00:00(:00)?$/.test(text)) return null;

    // 优先匹配 “时间：2026-12-01 20:34:04” 或 “时间: 08:30”
    const fullMatch = text.match(/时间[：:]\s*(?:\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}\s+)?(\d{1,2}):(\d{2})(?::\d{2})?/);
    let hh = null;
    let mm = null;
    if (fullMatch) {
      hh = Number(fullMatch[1]);
      mm = Number(fullMatch[2]);
    } else {
      // 避免把班次 “08:30-18:00” 误当成打卡时间：若文本只含 HH:MM-HH:MM 班次区间则跳过
      const stripped = text.replace(/\b\d{1,2}:\d{2}\s*[-~]\s*\d{1,2}:\d{2}\b/g, ' ');
      const fallback = stripped.match(/(?:\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}\s+)?(\d{1,2}):(\d{2})(?::\d{2})?/);
      if (!fallback) return null;
      hh = Number(fallback[1]);
      mm = Number(fallback[2]);
    }
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  
    return {
      minutes: hh * 60 + mm,
      shortTime: pad2(hh) + ':' + pad2(mm),
    };
  }

  function extractLeaveRange(infoText) {
    if (!infoText) return null;
    const text = String(infoText);
    const m = text.match(/(?:请假|年假|事假|病假|调休)[^\n\d]{0,12}(\d{1,2}:\d{2})\s*[-~至到]\s*(\d{1,2}:\d{2})/);
    if (!m) return null;
    const startMin = parseHHMM(m[1]);
    const endMin = parseHHMM(m[2]);
    if (startMin == null || endMin == null || endMin <= startMin) return null;
    return { startMin: startMin, endMin: endMin };
  }

  function createDayRecord(dateStr, rawDateLabel, markedRest) {
    const dow = getDayOfWeek(dateStr);
    return {
      dateStr: dateStr,
      dayOfWeek: dow,
      weekdayName: WEEKDAY_NAMES[dow],
      markedRest: Boolean(markedRest),
      rawDateLabel: rawDateLabel || dateStr,
      checkIn: null,
      checkOut: null,
      leave: null,
      checkInStatus: '',
      checkOutStatus: '',
      isExempt: false,
      hasMissingOut: false,
      hasMissingIn: false,
      notes: [],
      _untypedPunches: [],
    };
  }

  /**
   * 检测是否为“汇总统计表”（仅含签到次数/签退次数，无每日明细）
   */
  function detectSummaryOnlySheet(matrix) {
    for (let i = 0; i < Math.min(matrix.length, 6); i++) {
      const row = matrix[i];
      if (!Array.isArray(row)) continue;
      const joined = row.map(function (c) { return String(c == null ? '' : c).trim(); }).join(' ');
      if (/签到次数|签退次数|未打卡次数|出勤天数/.test(joined)) {
        return true;
      }
    }
    return false;
  }

  /**
   * 智能多格式考勤解析器：
   * 仅依赖核心字段（日期 + 签到/签退时间），缺失其他列完全不影响！
   * 支持：
   *  - 格式 A（横向单行）：日期 | 签到时间 | 签退时间（可有可无姓名/状态/备注列）
   *  - 格式 B（纵向明细）：考勤日期 | [考勤状态] | 考勤信息（如「出勤明细报表」，即使删掉状态列也能识别）
   *  - 格式 C（无表头兜底）：自动扫描每行中的日期与时间
   */
  function parseAttendanceRows(matrix) {
    if (!Array.isArray(matrix) || matrix.length === 0) {
      return { records: [], employeeName: '', hasRestTagInSheet: false, years: [], isSummaryOnly: false };
    }

    const isSummaryOnly = detectSummaryOnlySheet(matrix);

    // 1. 扫描前 15 行定位表头与列角色
    let headerIdx = -1;
    let colDate = -1;
    let colIn = -1;
    let colOut = -1;
    let colStatus = -1;
    let colInfo = -1;
    let colName = -1;

    for (let i = 0; i < Math.min(matrix.length, 15); i++) {
      const row = matrix[i];
      if (!Array.isArray(row)) continue;
      const cells = row.map(function (c) { return String(c == null ? '' : c).trim(); });

      const dIdx = cells.findIndex(function (c) { return /^(考勤日期|打卡日期|日期|date)$/i.test(c) || (/日期/.test(c) && !/离职|入职/.test(c)); });
      const inIdx = cells.findIndex(function (c) { return /(签到时间|上班时间|上班打卡|最早打卡|^签到$|^上班$)/i.test(c) && !/次数|地点|状态|照片/.test(c); });
      const outIdx = cells.findIndex(function (c) { return /(签退时间|下班时间|下班打卡|最晚打卡|^签退$|^下班$)/i.test(c) && !/次数|地点|状态|照片/.test(c); });
      const sIdx = cells.findIndex(function (c) { return /(考勤状态|打卡状态|^状态$|考勤结果)/i.test(c) && !/员工状态/.test(c); });
      const iIdx = cells.findIndex(function (c) { return /(考勤信息|打卡信息|打卡详情|打卡记录|详情)/i.test(c); });
      const nIdx = cells.findIndex(function (c) { return /^(姓名|员工姓名|名字)$/i.test(c); });

      if (dIdx !== -1 && (inIdx !== -1 || outIdx !== -1 || iIdx !== -1 || sIdx !== -1)) {
        headerIdx = i;
        colDate = dIdx;
        colIn = inIdx;
        colOut = outIdx;
        colStatus = sIdx;
        colInfo = iIdx;
        colName = nIdx;
        break;
      }
    }

    const startRow = headerIdx !== -1 ? headerIdx + 1 : 0;
    const isHorizontalMode = colDate !== -1 && (colIn !== -1 || colOut !== -1) && colInfo === -1;

    const byDate = new Map();
    const yearSet = new Set();
    let employeeName = '';
    let hasRestTagInSheet = false;

    for (let r = startRow; r < matrix.length; r++) {
      const row = matrix[r];
      if (!Array.isArray(row)) continue;

      // 提取姓名（如果存在姓名列）
      if (!employeeName && colName !== -1 && row[colName]) {
        const nv = String(row[colName]).trim();
        if (nv && nv.length <= 20) employeeName = nv;
      }

      // 定位日期单元格：优先从 colDate 读，否则扫描整行找到第一个包含合法日期的列
      let rawDate = '';
      let dateColUsed = colDate;
      if (colDate !== -1 && row[colDate] != null) {
        rawDate = String(row[colDate]).trim();
      }
      let dateStr = normalizeDateStr(rawDate);
      if (!dateStr && colDate === -1) {
        for (let c = 0; c < row.length; c++) {
          const cand = String(row[c] == null ? '' : row[c]).trim();
          const norm = normalizeDateStr(cand);
          if (norm) {
            rawDate = cand;
            dateStr = norm;
            dateColUsed = c;
            break;
          }
        }
      }
      if (!dateStr) continue;

      yearSet.add(dateStr.slice(0, 4));
      const markedRest = /[\(（]\s*休\s*[\)）]/.test(rawDate);
      if (markedRest) hasRestTagInSheet = true;

      if (!byDate.has(dateStr)) {
        byDate.set(dateStr, createDayRecord(dateStr, rawDate, markedRest));
      }
      const rec = byDate.get(dateStr);
      if (markedRest) rec.markedRest = true;

      const rowJoined = row.map(function (c) { return String(c == null ? '' : c).trim(); }).join(' ');
      if (!employeeName) {
        const nameMatch = rowJoined.match(/相关流程[：:]\s*[^-\n]+-([\u4e00-\u9fa5A-Za-z0-9_]+)-\d{4}-\d{2}-\d{2}/);
        if (nameMatch) employeeName = nameMatch[1];
      }

      const parsedLeave = extractLeaveRange(rowJoined);
      if (parsedLeave && !rec.leave) rec.leave = parsedLeave;

      if (isHorizontalMode) {
        // === 格式 A：横向单行（日期 | 签到时间 | 签退时间）===
        const rawIn = colIn !== -1 ? String(row[colIn] == null ? '' : row[colIn]).trim() : '';
        const rawOut = colOut !== -1 ? String(row[colOut] == null ? '' : row[colOut]).trim() : '';
        const rawStatus = colStatus !== -1 ? String(row[colStatus] == null ? '' : row[colStatus]).trim() : '';

        if (/免打卡|休息/.test(rawStatus) || (/免打卡/.test(rawIn) && !extractPunchTime(rawOut))) {
          rec.isExempt = true;
          continue;
        }

        const pIn = extractPunchTime(rawIn);
        const pOut = extractPunchTime(rawOut);
        if (pIn && (!rec.checkIn || pIn.minutes < rec.checkIn.minutes)) rec.checkIn = pIn;
        if (pOut && (!rec.checkOut || pOut.minutes > rec.checkOut.minutes)) rec.checkOut = pOut;
        if (/未签退|缺卡/.test(rawOut) || /未签退/.test(rawStatus)) rec.hasMissingOut = true;
        if (/未签到|缺卡/.test(rawIn) || /未签到/.test(rawStatus)) rec.hasMissingIn = true;
      } else {
        // === 格式 B / C：纵向明细或极简列（缺状态列也完全兼容）===
        const rawStatus = colStatus !== -1 ? String(row[colStatus] == null ? '' : row[colStatus]).trim() : '';
        let rawInfo = colInfo !== -1 ? String(row[colInfo] == null ? '' : row[colInfo]).trim() : '';

        // 如果没有明确的 info 列，拼接除日期和状态外的其他单元格
        if (colInfo === -1) {
          const parts = [];
          for (let c = 0; c < row.length; c++) {
            if (c === dateColUsed || c === colStatus || c === colName) continue;
            const v = String(row[c] == null ? '' : row[c]).trim();
            if (v) parts.push(v);
          }
          rawInfo = parts.join(' ');
        }

        const punch = extractPunchTime(rawInfo);
        const isExempt = /免打卡/.test(rawStatus) || (/免打卡/.test(rawInfo) && !punch);
        const isMissingOut = /未签退|缺卡.*签退|下班缺卡/.test(rawStatus) || (!punch && /未签退/.test(rawInfo));
        const isMissingIn = /未签到|缺卡.*签到|上班缺卡/.test(rawStatus) || (!punch && /未签到/.test(rawInfo));
        const isSignIn = /签到|上班|迟到/.test(rawStatus) || (/签到|上班/.test(rawInfo) && !/签退|下班/.test(rawStatus));
        const isSignOut = /签退|下班|早退/.test(rawStatus) || (/签退|下班/.test(rawInfo) && !/签到|上班/.test(rawStatus));

        if (isExempt) {
          rec.isExempt = true;
        } else if (isMissingOut) {
          rec.hasMissingOut = true;
          rec.checkOutStatus = rawStatus || '未签退';
        } else if (isMissingIn) {
          rec.hasMissingIn = true;
          rec.checkInStatus = rawStatus || '未签到';
        } else if (isSignIn && punch) {
          if (!rec.checkIn || punch.minutes < rec.checkIn.minutes) {
            rec.checkIn = punch;
            rec.checkInStatus = rawStatus;
          }
        } else if (isSignOut && punch) {
          if (!rec.checkOut || punch.minutes > rec.checkOut.minutes) {
            rec.checkOut = punch;
            rec.checkOutStatus = rawStatus;
          }
        } else if (colInfo === -1) {
          // 无表头或极简列时，逐列提取该行内所有时间（如：2026-12-02 | 08:13 | 21:30）
          for (let c = 0; c < row.length; c++) {
            if (c === dateColUsed || c === colStatus || c === colName) continue;
            const tp = extractPunchTime(row[c]);
            if (tp) rec._untypedPunches.push(tp);
          }
        } else if (punch) {
          rec._untypedPunches.push(punch);
        }

        if (/补卡|申诉/.test(rawInfo) && rec.notes.indexOf('含补卡/申诉') === -1) {
          rec.notes.push('含补卡/申诉');
        }
        if (/数据导入/.test(rawInfo) && rec.notes.indexOf('考勤导入') === -1) {
          rec.notes.push('考勤导入');
        }
      }
    }

    // 处理未标注签到/签退的时间：按时间早晚自动归为签到 & 签退
    byDate.forEach(function (rec) {
      if (rec._untypedPunches.length > 0) {
        rec._untypedPunches.sort(function (a, b) { return a.minutes - b.minutes; });
        if (!rec.checkIn) rec.checkIn = rec._untypedPunches[0];
        if (!rec.checkOut && rec._untypedPunches.length >= 2) {
          rec.checkOut = rec._untypedPunches[rec._untypedPunches.length - 1];
        }
      }
      delete rec._untypedPunches;
    });

    const records = Array.from(byDate.values()).sort(function (a, b) {
      return a.dateStr.localeCompare(b.dateStr);
    });

    return {
      records: records,
      employeeName: employeeName,
      hasRestTagInSheet: hasRestTagInSheet,
      years: Array.from(yearSet).sort(),
      isSummaryOnly: isSummaryOnly && records.length === 0,
    };
  }

  function resolveDayType(rec, hasRestTagInSheet, overrides, holidayMap) {
    if (overrides && overrides[rec.dateStr]) {
      return overrides[rec.dateStr];
    }
    const hInfo = holidayMap && holidayMap[rec.dateStr];
    if (hInfo) {
      return hInfo.isOffDay ? 'weekend' : 'makeup';
    }
    const isNaturalWeekend = rec.dayOfWeek === 0 || rec.dayOfWeek === 6;
    if (rec.markedRest) return 'weekend';
    if (isNaturalWeekend) return hasRestTagInSheet ? 'makeup' : 'weekend';
    return 'workday';
  }

  function snapWeekendHours(netHours, config) {
    const tiers = (config.weekendTiers || [1, 2, 3, 4, 5, 6, 7, 8]).slice().sort(function (a, b) { return a - b; });
    const minHours = config.weekendMinHours != null ? config.weekendMinHours : 0.5;
    if (netHours < minHours) return 0;

    let best = tiers[0];
    let bestDist = Math.abs(netHours - best);
    for (let i = 1; i < tiers.length; i++) {
      const dist = Math.abs(netHours - tiers[i]);
      if (dist <= bestDist) {
        best = tiers[i];
        bestDist = dist;
      }
    }
    return Math.min(best, tiers[tiers.length - 1]);
  }

  function calcLeaveWorkMin(leave, cfg) {
    if (!leave || leave.endMin <= leave.startMin) return 0;
    const raw = leave.endMin - leave.startMin;
    const lunchOverlap = calcOverlap(leave.startMin, leave.endMin, cfg.lunchStartMin, cfg.lunchEndMin);
    return Math.max(0, raw - lunchOverlap);
  }

  function calculateDay(rec, dayType, userConfig, dayEdit, holidayInfo) {
    const cfg = Object.assign({}, DEFAULT_CONFIG, userConfig || {});
    const edit = dayEdit || {};
    const isWeekendRule = dayType === 'weekend';

    const hasManualIn = edit.checkInMin != null;
    const hasManualOut = edit.checkOutMin != null;
    const hasManualLeave = edit.leave !== undefined;
    const hasManualOt =
      edit.manualOvertimeHours != null &&
      edit.manualOvertimeHours !== '' &&
      !Number.isNaN(Number(edit.manualOvertimeHours)) &&
      Number(edit.manualOvertimeHours) >= 0;

    const finalCheckIn = hasManualIn
      ? { minutes: edit.checkInMin, shortTime: formatMinutesToHHMM(edit.checkInMin) }
      : rec.checkIn;
    const finalCheckOut = hasManualOut
      ? { minutes: edit.checkOutMin, shortTime: formatMinutesToHHMM(edit.checkOutMin) }
      : rec.checkOut;
    const finalLeave = hasManualLeave ? edit.leave : rec.leave;

    const isManuallyEdited = Boolean(
      hasManualIn || hasManualOut || hasManualOt || (hasManualLeave && edit.leave !== rec.leave)
    );

    const leaveWorkMin = calcLeaveWorkMin(finalLeave, cfg);
    const leaveLabel =
      finalLeave && leaveWorkMin > 0
        ? formatMinutesToHHMM(finalLeave.startMin) + '-' + formatMinutesToHHMM(finalLeave.endMin) + ' (' + formatHours(leaveWorkMin) + 'h)'
        : '';

    const baseResult = Object.assign({}, rec, {
      dayType: dayType,
      holidayInfo: holidayInfo || null,
      checkIn: finalCheckIn,
      checkOut: finalCheckOut,
      leave: finalLeave,
      leaveWorkMin: leaveWorkMin,
      leaveLabel: leaveLabel,
      manualOvertimeHours: hasManualOt ? Number(Number(edit.manualOvertimeHours).toFixed(2)) : null,
      isManuallyEdited: isManuallyEdited,
      status: 'normal',
      effectiveStartMin: null,
      stdEndMin: null,
      overtimeStartMin: null,
      rawOvertimeMin: 0,
      overtimeMin: 0,
      overtimeHours: 0,
      overtimeCategory: 'none',
      netWeekendMin: 0,
      lunchDeductMin: 0,
      dinnerDeductMin: 0,
      isLate: false,
      lateMin: 0,
      formulaText: '',
    });

    if (hasManualOt) {
      const mh = baseResult.manualOvertimeHours;
      baseResult.overtimeHours = mh;
      baseResult.overtimeMin = Math.round(mh * 60);
      baseResult.overtimeCategory = mh > 0 ? (isWeekendRule ? 'weekend' : 'weekday') : 'none';
      baseResult.formulaText =
        '手动填报 ' + mh + ' 小时（优先覆盖自动计算' + (leaveLabel ? ('；含请假 ' + leaveLabel) : '') + '）';
      return baseResult;
    }

    if ((rec.isExempt || isWeekendRule) && !finalCheckIn && !finalCheckOut) {
      baseResult.status = 'rest';
      baseResult.formulaText = holidayInfo && holidayInfo.isOffDay
        ? ('法定节假日（' + holidayInfo.name + '）')
        : '正常休息';
      return baseResult;
    }

    if (!finalCheckIn && !finalCheckOut && leaveWorkMin >= 8 * 60) {
      baseResult.status = 'rest';
      baseResult.formulaText = '全天请假 ' + leaveLabel;
      return baseResult;
    }

    if (!finalCheckIn || !finalCheckOut) {
      baseResult.status = 'incomplete';
      baseResult.formulaText = !finalCheckOut
        ? '当日未签退，暂不计入（可点右侧「修正/请假」补录）'
        : '当日缺少签到，暂不计入（可点右侧「修正/请假」补录）';
      return baseResult;
    }

    const inMin = finalCheckIn.minutes;
    const outMin = finalCheckOut.minutes;
    const flexEndMin = cfg.workStartMin + cfg.flexMaxOffsetMin;

    if (!isWeekendRule) {
      let effectiveStart = Math.max(inMin, cfg.workStartMin);
      let stdEnd = cfg.baseEndMin;
      let lateMin = 0;
      let leaveNote = '';

      const coversMorningStart =
        finalLeave && finalLeave.startMin <= cfg.workStartMin && finalLeave.endMin > cfg.workStartMin;

      if (coversMorningStart) {
        const expectedReturn =
          finalLeave.endMin >= cfg.lunchStartMin && finalLeave.endMin < cfg.lunchEndMin
            ? cfg.lunchEndMin
            : finalLeave.endMin;

        effectiveStart = Math.max(inMin, expectedReturn);
        lateMin = Math.max(0, inMin - expectedReturn);
        stdEnd = cfg.baseEndMin;
        leaveNote = '请假 ' + leaveLabel + '，应于 ' + formatMinutesToHHMM(expectedReturn) + ' 到岗；';
      } else {
        if (inMin > flexEndMin) {
          effectiveStart = flexEndMin;
          lateMin = inMin - flexEndMin;
          stdEnd = cfg.baseEndMin + cfg.flexMaxOffsetMin;
        } else {
          effectiveStart = Math.max(inMin, cfg.workStartMin);
          const flexOffset = effectiveStart - cfg.workStartMin;
          stdEnd = cfg.baseEndMin + flexOffset;
        }
        if (finalLeave && leaveWorkMin > 0) {
          leaveNote = '含请假 ' + leaveLabel + '；';
        }
      }

      const otStart = stdEnd + cfg.dinnerMin;
      const rawOt = Math.max(0, outMin - otStart);

      baseResult.effectiveStartMin = effectiveStart;
      baseResult.stdEndMin = stdEnd;
      baseResult.overtimeStartMin = otStart;
      baseResult.dinnerDeductMin = outMin > stdEnd ? Math.min(cfg.dinnerMin, outMin - stdEnd) : 0;
      baseResult.rawOvertimeMin = rawOt;
      baseResult.lateMin = lateMin;
      baseResult.isLate = lateMin > 0;

      const lateNote = lateMin > 0 ? ('迟到 ' + lateMin + ' 分钟（按 ' + formatMinutesToHHMM(effectiveStart) + ' 算）；') : '';

      if (rawOt >= cfg.minWeekdayOtMin) {
        baseResult.overtimeMin = rawOt;
        baseResult.overtimeHours = formatHours(rawOt);
        baseResult.overtimeCategory = 'weekday';
        baseResult.formulaText =
          leaveNote + lateNote + '基准下班 ' + formatMinutesToHHMM(stdEnd) + ' + 晚餐' + cfg.dinnerMin + '分 = ' + formatMinutesToHHMM(otStart) + '起算 → 签退 ' + formatMinutesToHHMM(outMin) + ' → 平时加班 ' + formatDuration(rawOt);
      } else {
        baseResult.overtimeMin = 0;
        baseResult.overtimeHours = 0;
        baseResult.overtimeCategory = 'none';
        if (rawOt > 0) {
          baseResult.formulaText =
            leaveNote + lateNote + '基准下班 ' + formatMinutesToHHMM(stdEnd) + '，扣晚餐后剩 ' + rawOt + ' 分钟（不足 ' + cfg.minWeekdayOtMin + ' 分钟不计）';
        } else {
          baseResult.formulaText =
            leaveNote + lateNote + '基准下班 ' + formatMinutesToHHMM(stdEnd) + '，签退 ' + formatMinutesToHHMM(outMin) + '，无加班';
        }
      }
      return baseResult;
    }

    const effectiveStart = Math.max(inMin, cfg.workStartMin);
    baseResult.effectiveStartMin = effectiveStart;

    if (outMin <= effectiveStart) {
      baseResult.formulaText = '有效在岗时长为 0';
      return baseResult;
    }

    const rawSpan = outMin - effectiveStart;
    const lunchDeduct = calcOverlap(effectiveStart, outMin, cfg.lunchStartMin, cfg.lunchEndMin);
    const dinnerDeduct = cfg.weekendDeductDinner
      ? calcOverlap(effectiveStart, outMin, cfg.weekendDinnerStartMin, cfg.weekendDinnerEndMin)
      : 0;
    const netMin = Math.max(0, rawSpan - lunchDeduct - dinnerDeduct);
    const netHours = netMin / 60;
    const snappedHours = snapWeekendHours(netHours, cfg);

    baseResult.lunchDeductMin = lunchDeduct;
    baseResult.dinnerDeductMin = dinnerDeduct;
    baseResult.netWeekendMin = netMin;
    baseResult.rawOvertimeMin = netMin;
    baseResult.overtimeHours = snappedHours;
    baseResult.overtimeMin = snappedHours * 60;
    baseResult.overtimeCategory = snappedHours > 0 ? 'weekend' : 'none';

    const deductParts = [];
    if (lunchDeduct > 0) deductParts.push('午休' + formatDuration(lunchDeduct));
    if (dinnerDeduct > 0) deductParts.push('晚餐' + formatDuration(dinnerDeduct));
    const deductStr = deductParts.length > 0 ? (' - ' + deductParts.join(' - ')) : '';

    baseResult.formulaText =
      '起算 ' + formatMinutesToHHMM(effectiveStart) + ' ~ ' + formatMinutesToHHMM(outMin) + '（跨度 ' + formatDuration(rawSpan) + deductStr + ' = 净 ' + netHours.toFixed(2) + 'h）→ 匹配档位 ' + snappedHours + ' 小时';

    return baseResult;
  }

  function calculateReport(parsed, options) {
    const opts = options || {};
    const overrides = opts.overrides || {};
    const dayEdits = opts.dayEdits || {};
    const holidayMap = opts.holidayMap || BUILTIN_HOLIDAYS;
    const config = Object.assign({}, DEFAULT_CONFIG, opts.config || {});

    let weekdayOtMin = 0;
    let weekendOtMin = 0;
    let weekdayOtDays = 0;
    let weekendOtDays = 0;
    let validWorkDays = 0;
    let incompleteDays = 0;
    let restDays = 0;
    let lateDays = 0;
    let totalLeaveMin = 0;

    const days = parsed.records.map(function (rec) {
      const holidayInfo = holidayMap[rec.dateStr] || null;
      const dayType = resolveDayType(rec, parsed.hasRestTagInSheet, overrides, holidayMap);
      const result = calculateDay(rec, dayType, config, dayEdits[rec.dateStr], holidayInfo);

      if (result.leaveWorkMin > 0) totalLeaveMin += result.leaveWorkMin;
      if (result.isLate) lateDays++;

      if (result.status === 'incomplete') {
        incompleteDays++;
      } else if (result.status === 'rest') {
        restDays++;
      } else {
        if (result.dayType !== 'weekend') validWorkDays++;
        if (result.overtimeCategory === 'weekday') {
          weekdayOtMin += result.overtimeMin;
          weekdayOtDays++;
        } else if (result.overtimeCategory === 'weekend') {
          weekendOtMin += result.overtimeMin;
          weekendOtDays++;
        }
      }
      return result;
    });

    const totalOtMin = weekdayOtMin + weekendOtMin;

    return {
      employeeName: parsed.employeeName,
      hasRestTagInSheet: parsed.hasRestTagInSheet,
      config: config,
      days: days,
      summary: {
        totalRecords: days.length,
        validWorkDays: validWorkDays,
        incompleteDays: incompleteDays,
        restDays: restDays,
        lateDays: lateDays,
        totalLeaveMin: totalLeaveMin,
        totalLeaveHours: formatHours(totalLeaveMin),
        weekdayOtMin: weekdayOtMin,
        weekdayOtHours: formatHours(weekdayOtMin),
        weekdayOtDays: weekdayOtDays,
        weekendOtMin: weekendOtMin,
        weekendOtHours: formatHours(weekendOtMin),
        weekendOtDays: weekendOtDays,
        totalOtMin: totalOtMin,
        totalOtHours: formatHours(totalOtMin),
      },
    };
  }

  function parsePastedText(text) {
    if (!text || typeof text !== 'string') return [];
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const matrix = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.indexOf('\t') !== -1) {
        matrix.push(lines[i].split('\t').map(function (c) { return c.trim(); }));
      } else if (line.indexOf(',') !== -1) {
        matrix.push(line.split(',').map(function (c) { return c.trim().replace(/^"|"$/g, ''); }));
      } else {
        matrix.push(line.split(/\s{2,}/).map(function (c) { return c.trim(); }));
      }
    }
    return matrix;
  }

  return {
    BUILTIN_HOLIDAYS: BUILTIN_HOLIDAYS,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    parseHHMM: parseHHMM,
    normalizeDateStr: normalizeDateStr,
    parsePastedText: parsePastedText,
    parseAttendanceRows: parseAttendanceRows,
    resolveDayType: resolveDayType,
    snapWeekendHours: snapWeekendHours,
    calcLeaveWorkMin: calcLeaveWorkMin,
    calculateDay: calculateDay,
    calculateReport: calculateReport,
    formatMinutesToHHMM: formatMinutesToHHMM,
    formatDuration: formatDuration,
    formatHours: formatHours,
  };
});