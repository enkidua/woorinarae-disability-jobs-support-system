/**
 * 월 마감: 한 달치 근태를 모아 참여자별 인건비 초안을 만든다.
 *
 * 확정(잠금)된 달은 확정할 때 '월보수' 시트에 찍어 둔 사본만 쓴다.
 *   - 화면의 표·합계, 임금명세서, 보수대장, 근무상황일지, 근태 신청서, 전산 입력표 모두 사본 값.
 *   - 지금 기록으로 다시 계산한 값과 사본이 다르면 changedSinceLock 으로 알린다.
 */
var MonthClose = (function () {
  var DED = ['국민연금', '건강보험', '장기요양보험', '고용보험', '소득세'];
  var INSURANCE = ['국민연금', '건강보험', '장기요양보험', '고용보험'];
  var COUNT_KEYS = ['근무', '유급휴일', '연가', '병가', '공가', '특별휴가', '결근', '휴직', '미참여'];
  var FORM_KINDS = ['연가', '공가', '특별휴가', '병가', '지각', '조퇴', '외출', '결근']; // 근태 신청서(서식18)를 받는 종류

  function num(v) {
    if (v === undefined || v === null || v === '') return 0;
    var n = Number(String(v).replace(/,/g, ''));
    return isFinite(n) ? n : 0;
  }
  function str(v) { return v === undefined || v === null ? '' : String(v).trim(); }
  function won(n) { return Payroll.won(n); }
  function group(rows, key) {
    var m = {};
    (rows || []).forEach(function (r) { (m[str(r[key])] = m[str(r[key])] || []).push(r); });
    return m;
  }
  /** 같은 시트 배열로 여러 달을 잇달아 계산할 때(잠금 대조) 색인을 다시 만들지 않는다 */
  function memo(arr, key, fn) {
    if (!arr) return fn();
    var k = '__' + key;
    if (!Object.prototype.hasOwnProperty.call(arr, k)) Object.defineProperty(arr, k, { value: fn(), enumerable: false });
    return arr[k];
  }
  /** 글자열 지문(53비트). 보안용이 아니라 '바뀌었는지' 알아보는 용도 */
  function hash(s) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return ('00000000' + (h2 >>> 0).toString(16)).slice(-8) + ('00000000' + (h1 >>> 0).toString(16)).slice(-8);
  }
  /** 시트를 거치며 숫자가 글자로, 날짜가 Date 로 바뀌어도 같은 값이면 같은 글자가 되게 */
  function canon(v) {
    var t = str(Dates.normalize(v));
    return /^-?\d+(\.\d+)?$/.test(t) ? String(Number(t)) : t;
  }
  function activeIn(p, first, last) {
    if (str(p['상태']) === '삭제') return false;
    var s = Dates.normalize(p['참여시작일']);
    var e = Dates.normalize(p['참여종료일']);
    if (!Dates.isYmd(s)) return false;
    return s <= last && (!Dates.isYmd(e) || e >= first);
  }
  /** 같은 연월의 마감 행 중 마지막 것(확정할 때마다 새 줄이 생긴다) */
  function closeRow(rows, ym) {
    var hit = null;
    (rows || []).forEach(function (r) { if (str(r['연월']) === ym) hit = r; });
    return hit;
  }
  /**
   * 그 마감 줄이 잠겨 있는가. 앱에서 잠금을 풀면 해제시각·해제자·사유가 남는다.
   * 시트에서 상태 칸만 지우거나 바꿔서는 풀리지 않는다. 해제시각 칸에 아무 글자나 적어도 풀리지 않는다 —
   * 화면에서 푼 흔적(상태 '해제', 해제자, 시각 모양의 해제시각, 사유)이 모두 있어야 풀린 것으로 본다.
   */
  function released(c) {
    return /^(19|20)\d{2}-\d{2}-\d{2}( \d{1,2}:\d{2}(:\d{2})?)?$/.test(str(Dates.normalize(c['해제시각']))) &&
      str(c['상태']) === '해제' && !!str(c['해제자']) && !!str(c['해제사유']);
  }
  function rowLocked(c) { return !!c && !released(c); }
  function isLocked(rows, ym) { return rowLocked(closeRow(rows, ym)); }
  function lockedMonths(rows) {
    var lastRow = {};
    (rows || []).forEach(function (r) { lastRow[str(r['연월'])] = r; });
    return Object.keys(lastRow).filter(function (k) { return Dates.isYm(k) && rowLocked(lastRow[k]); }).sort();
  }

  /**
   * @param ym 'YYYY-MM'
   * @param data { participants, sites, schedules, holidays, punches, entries, settlements, closes, payrollRows, settings, checks }
   * @param opts { today, light, only }
   *   light=true 이면 연가·병가 누계(연초부터 계산)를 건너뛴다. 단, 그 해 참여의 마지막 달은 연가 정산이 임금에 들어가므로 늘 계산한다.
   *   only=참여자ID 이면 그 사람만 계산한다(잠금 대조용).
   *   calcOnly=true 이면 확정 사본 읽기·대조를 건너뛴다(잠금 대조는 지금 기록으로 계산한 값만 본다).
   */
  function build(ym, data, opts) {
    opts = opts || {};
    var first = Dates.monthFirst(ym);
    var last = Dates.monthLast(ym);
    var weekFrom = Dates.add(first, -6); // 월초 주의 주휴 판단용
    var year = +ym.slice(0, 4);
    var month = +ym.slice(5, 7);
    var yearStart = year + '-01-01';
    var sched = memo(data.schedules, 'sched', function () { return Schedule.index(data.schedules); });
    var holidays = memo(data.holidays, 'holidays', function () { return Holidays.map(data.holidays); });
    var punchMap = memo(data.punches, 'punches', function () { return Attendance.groupPunches(data.punches); });
    var entriesBy = memo(data.entries, 'byPerson', function () { return group(data.entries, '참여자ID'); });
    var close = closeRow(data.closes, ym);
    var locked = rowLocked(close);
    var settings = {};
    (data.settings || []).forEach(function (s) { if (str(s['키'])) settings[str(s['키'])] = str(s['값']); });

    settings['기관명'] = Schema.orgName(settings['기관명']);
    var lockedPayDay = locked ? Dates.normalize(close['임금지급일']) : '';
    var payment = Dates.isYmd(lockedPayDay) ? lockedPayDay : payDay(ym, holidays, settings['임금지급일']);
    // 구버전에서 확정한 달은 당시의 수기 공제 방식으로 대조한다.
    var automatic = !locked || close['자동공제'] === '적용';
    var settle = {};        // 이 달
    var settleYear = {};    // pid → {ym: 지각처리}
    (data.settlements || []).forEach(function (s) {
      var sy = str(s['연월']);
      var pid = str(s['참여자ID']);
      if (sy === ym) settle[pid] = s;
      if (sy.slice(0, 4) === String(year) && sy <= ym) (settleYear[pid] = settleYear[pid] || {})[sy] = str(s['지각처리']);
    });
    var sites = {};
    (data.sites || []).forEach(function (s) { sites[str(s['배치기관ID'])] = s; });
    // 서명된 근무상황일지: 종이로 받아 표시했거나(월정산), 배치기관이 올린 파일을 수행기관이 확인했으면 받은 것이다
    var worklogOk = {};
    (data.evidence || []).forEach(function (e) {
      if (str(e['연월']) === ym && str(e['종류']) === '근무상황일지' && str(e['상태']) === '확인') worklogOk[str(e['참여자ID'])] = true;
    });

    var people = (data.participants || []).filter(function (p) { return activeIn(p, first, last) && (!opts.only || str(p['참여자ID']) === opts.only); })
      .sort(function (a, b) { return str(a['참여자ID']) < str(b['참여자ID']) ? -1 : 1; });

    var rows = people.map(function (p) {
      var pid = str(p['참여자ID']);
      var type = str(p['사업유형']) || '시간제';
      // 배치기관을 옮긴 사람은 그 달(참여한 마지막 날)에 일한 기관으로 본다
      var pEnd = Dates.normalize(p['참여종료일']);
      var siteId = Attendance.siteOn(p, Dates.isYmd(pEnd) && pEnd < last ? pEnd : last);
      var site = sites[siteId] || {};
      var s = settle[pid] || {};
      var noLeave = !Rates.DAY_HOURS[type]; // 복지일자리는 연가가 없다
      var r = {
        id: pid, name: str(p['이름']), birth: Dates.normalize(p['생년월일']) || '', type: type,
        siteId: siteId, siteName: str(site['이름']), job: str(p['주요업무']),
        start: Dates.normalize(p['참여시작일']), end: Dates.isYmd(Dates.normalize(p['참여종료일'])) ? Dates.normalize(p['참여종료일']) : '',
        method: Attendance.methodName(p['체크방식']), phone: str(p['휴대폰']), contact: str(p['선호연락']),
        flags: [], notes: [], days: [], forms: [], counts: {}, lateTotal: 0, lateChoice: str(s['지각처리']),
        pay: null, leave: null, deductions: {}, insurance: 0, deductionTotal: 0, adjust: num(s['환급환수']), net: 0,
        docReceived: str(s['근무상황일지수령']) || (worklogOk[pid] ? '받음' : ''), memo: str(s['비고']), scheduleText: ''
      };
      if (noLeave && r.lateChoice === '연가') r.lateChoice = ''; // 연가가 없으니 정하지 않은 것으로 본다
      // 그 해 참여의 마지막 달(종료일이 든 달, 아니면 12월)에 발생하지 않은 연가를 정산한다
      var finalMonth = month === 12 || (!!r.end && r.end.slice(0, 7) === ym);
      function flag(code, text, more) {
        var f = { code: code, date: '', label: '', text: text };
        Object.keys(more || {}).forEach(function (k) { f[k] = more[k]; });
        r.flags.push(f);
      }
      var list = sched[pid];
      if (!list) {
        flag('NO_SCHEDULE', '근무일정이 없어 계산할 수 없어요');
      } else {
        if (list.errors && list.errors.length) flag('SCHEDULE', '근무일정 형식이 맞지 않아요 — ' + list.errors[0]);
        var needLeave = !opts.light || finalMonth;
        var days = Attendance.buildDays({
          participant: p, scheduleList: list, holidays: holidays, punchMap: punchMap,
          entries: entriesBy[pid] || [], from: needLeave && yearStart < weekFrom ? yearStart : weekFrom, to: last, today: opts.today
        });
        var byDate = {};
        days.forEach(function (d) { byDate[d.date] = d; });
        var hoursOn = function (d) { return byDate[d] ? byDate[d].hours : Schedule.hoursOn(list, d); };
        var rate = null;
        try {
          rate = Rates.resolve(year, type, month, data.settings);
        } catch (e) {
          flag('RATE', e.message);
        }

        // 연가·병가 누계(연초 ~ 이 달). 마지막 달이면 발생하지 않은 연가로 쉰 날을 결근으로 돌린다.
        var extra = [];
        var excess = {};
        if (needLeave) {
          var choices = settleYear[pid] || {};
          var lateMinutes = 0;
          days.forEach(function (d) {
            if (d.date < yearStart || !Payroll.PAID[d.status]) return;
            if (choices[d.date.slice(0, 7)] === '연가') lateMinutes += d.lateMin + d.earlyMin + d.extraMin;
          });
          r.leave = Leave.summary({ type: type, start: r.start, end: r.end, year: year, asOf: last, days: days, lateMinutes: lateMinutes, final: finalMonth });
          if (finalMonth && r.leave.applies && rate) {
            extra = leaveSettlement(r, rate, byDate, hoursOn, first, year, type, data.settings, excess);
          }
        }

        r.days = days.filter(function (d) { return d.date >= first; });
        COUNT_KEYS.forEach(function (k) { r.counts[k] = 0; });
        r.days.forEach(function (d) {
          if (r.counts[d.status] !== undefined) r.counts[d.status]++;
          d.flags.forEach(function (f) { r.flags.push(f); });
          if (Payroll.PAID[d.status]) r.lateTotal += d.lateMin + d.earlyMin + d.extraMin;
          if (d.autoLate) r.forms.push({ kind: '지각', from: d.date, to: d.date, minutes: d.lateMin, reason: '', basis: '', auto: true, days: 0, hours: 0 });
          if (d.autoEarly) r.forms.push({ kind: '조퇴', from: d.date, to: d.date, minutes: d.earlyMin, reason: '', basis: '', auto: true, days: 0, hours: 0 });
        });
        if (r.lateTotal > 0 && !r.lateChoice) {
          if (noLeave) flag('LATE', '지각·조퇴·외출 ' + r.lateTotal + '분 — ' + type + '일자리는 연가가 없어 임금에서 공제해요', { only: '공제' });
          else flag('LATE', '지각·조퇴·외출 ' + r.lateTotal + '분 — 연가에서 뺄지, 임금에서 뺄지 정해 주세요');
        }
        r.scheduleText = Schedule.describe(list, first);
        if (rate) {
          hoursCheck(r, rate, list, days, first, last, month, flag);
          r.pay = Payroll.compute({
            ym: ym, type: type, rate: rate, start: r.start, end: r.end,
            hoursOn: hoursOn,
            statusOn: function (d) { return excess[d] ? '결근' : (byDate[d] ? byDate[d].status : '근무'); },
            deductMinutes: r.lateChoice === '공제' ? r.lateTotal : 0,
            extra: extra
          });
          r.pay.rateSource = rate.source;
        }
        if (r.leave) leaveFlags(r, finalMonth, month, flag);
        // 근태 신청서 대상(이 달에 걸친 입력)
        (entriesBy[pid] || []).forEach(function (e) {
          if (str(e['취소시각']) || FORM_KINDS.indexOf(e['종류']) < 0) return;
          var a = Dates.normalize(e['시작일']);
          var b = Dates.normalize(e['종료일']) || a;
          if (!Dates.isYmd(a) || a > last || b < first) return;
          var n = 0, h = 0;
          if (Dates.diff(a, b) <= 366) {
            Dates.range(a, b).forEach(function (d) {
              var x = Schedule.hoursOn(list, d);
              if (x > 0 && !holidays[d]) { n++; h += x; }
            });
          }
          r.forms.push({ kind: e['종류'], from: a, to: b, minutes: num(e['분']), reason: str(e['사유']), basis: str(e['근거']), auto: false, days: n, hours: Math.round(h * 100) / 100, id: str(e['입력ID']) });
        });
        r.forms.sort(function (x, y) { return x.from < y.from ? -1 : x.from > y.from ? 1 : 0; });
      }
      var estimate = automatic ? Deductions.calculate(ym, r, s, payment, settings) : null;
      r.estimate = estimate;
      if (estimate && estimate.taxable === undefined && estimate.notes.length) flag('DEDUCTION', estimate.notes[0]);
      DED.forEach(function (k) {
        var manual = str(s[k]) !== '';
        if (estimate && manual) estimate.manual.push(k);
        var available = estimate && estimate.values[k] !== undefined;
        if (!manual && !available && automatic && r.pay && type !== '특화형') {
          flag('DEDUCTION', k + ' 자동 계산 기준이 없어요. 인건비 검토에서 직접 입력해 주세요.');
        }
        r.deductions[k] = manual || !available ? num(s[k]) : estimate.values[k];
        r.deductionTotal += r.deductions[k];
      });
      INSURANCE.forEach(function (k) { r.insurance += r.deductions[k]; });
      r.net = (r.pay ? r.pay.wage : 0) - r.deductionTotal + r.adjust;
      return r;
    });

    var flags = [];
    var notes = [];
    rows.forEach(function (r) {
      r.flags.forEach(function (f) { flags.push({ pid: r.id, name: r.name, siteName: r.siteName, code: f.code, date: f.date, label: f.label, text: f.text, only: f.only || '', minutes: f.minutes || null }); });
      r.notes.forEach(function (t) { notes.push({ pid: r.id, name: r.name, text: t }); });
    });
    if (!opts.only) dataProblems(data, sched, String(year), settings).forEach(function (f) { flags.push(f); });

    var useSnapshot = locked && !opts.calcOnly;
    var snapshot = useSnapshot ? snapshotOf(ym, data) : [];
    var changed = useSnapshot ? compare(snapshot, rows, close) : [];
    if (useSnapshot) {
      var ver = str(close['버전']);
      var raw = (data.payrollRows || []).filter(function (x) { return str(x['연월']) === ym && str(x['버전']) === ver; });
      if (!str(close['봉인'])) {
        changed.push({ pid: '', name: '확정본', locked: null, now: null, what: ['마감 시트의 봉인 칸이 비어 있어 확정 사본이 바뀌었는지 확인할 수 없어요. 구글 시트의 버전 기록에서 누가 언제 지웠는지 확인해 주세요'] });
      } else if (seal(raw, close) !== str(close['봉인'])) {
        changed.push({ pid: '', name: '확정본', locked: null, now: null, what: ['확정 사본(월보수·마감 시트)의 값이 확정한 뒤에 시트에서 직접 바뀌었어요. 구글 시트의 버전 기록에서 누가 언제 바꿨는지 확인하세요'] });
      }
      if (str(close['해제시각']) || str(close['해제자']) || str(close['해제사유'])) {
        changed.push({ pid: '', name: '확정본', locked: null, now: null, what: ['마감 시트의 해제 칸(해제자·해제시각·해제사유)이 직접 바뀌었어요. 잠금은 그대로예요(잠금은 화면에서 사유를 적고 풀어야 해요)'] });
      }
      if (str(close['상태']) !== '확정') {
        changed.push({ pid: '', name: '확정본', locked: null, now: null, what: ['마감 시트의 상태 칸이 직접 바뀌었어요. 잠금은 그대로예요(잠금은 화면에서 사유를 적고 풀어야 해요)'] });
      }
    }

    var totals = { count: 0, wage: 0, deduction: 0, net: 0, flags: flags.length };
    (locked ? snapshot : rows.map(unify)).forEach(function (p) {
      totals.count++;
      totals.wage += p.wage;
      totals.deduction += p.deductionTotal;
      totals.net += p.net;
    });

    // 이달에 걸친 근태 입력(취소 안 된 것) — 점검용
    var monthEntries = {};
    (data.entries || []).forEach(function (e) {
      if (str(e['취소시각'])) return;
      var a = Dates.normalize(e['시작일']);
      var b = Dates.normalize(e['종료일']) || a;
      if (!Dates.isYmd(a) || a > last || b < first) return;
      (monthEntries[str(e['참여자ID'])] = monthEntries[str(e['참여자ID'])] || []).push(e);
    });

    return {
      ym: ym, first: first, last: last, today: opts.today || '', holidays: holidays, settings: settings, entriesBy: monthEntries,
      org: (locked && str(close['기관명'])) || settings['기관명'],
      payDay: payment,
      rows: rows, flags: flags, notes: notes, totals: totals,
      locked: locked, close: close ? plainClose(close) : null, snapshot: snapshot, changedSinceLock: changed,
      worklogOk: worklogOk,
      checks: checks(data.checks, ym)
    };
  }

  /** 확정된 달의 사본(월보수 시트에서 그 버전 줄만). 확정된 달이 아니면 null */
  function snapshotOf(ym, data) {
    var close = closeRow(data.closes, ym);
    if (!rowLocked(close)) return null;
    var ver = str(close['버전']);
    return (data.payrollRows || []).filter(function (x) { return str(x['연월']) === ym && str(x['버전']) === ver; }).map(fromSnapshot);
  }

  /**
   * 마지막 달의 연가 정산(지침 Ⅱ-복무): 끝내 발생하지 않은 연가로 쉰 날은 결근일이 된다.
   * - 이 달에 있는 날: 그날을 결근으로 계산한다(excess 에 표시 → 임금 계산이 결근으로 본다).
   * - 앞선 달에 있는 날: 그 달을 '결근이었다면'으로 다시 계산해 늘어나는 공제액(그날 임금 + 그 주 주휴)을 이 달에서 뺀다.
   * - 남은 연가 없이 연가에서 뺀 지각·조퇴 시간도 이 달에서 뺀다.
   * @return Payroll.compute 의 extra
   */
  function leaveSettlement(r, rate, byDate, hoursOn, first, year, type, settings, excess) {
    var L = r.leave;
    var extra = [];
    if (L.excessDates.length) {
      var months = {};
      var earlier = [];
      L.excessDates.forEach(function (d) {
        excess[d] = true;
        if (d >= first) {
          var x = byDate[d];
          x.status = '결근';
          x.source = '연가 초과 사용 → 결근 처리';
          x.minuteNote = '발생하지 않은 연가 → 결근';
          return;
        }
        earlier.push(d);
        months[d.slice(0, 7)] = true;
        var sun = Dates.sundayOnOrAfter(d); // 그 주 주휴일이 다음 달에 있을 수 있다
        if (sun < first) months[sun.slice(0, 7)] = true;
      });
      var hours = 0, amount = 0;
      Object.keys(months).sort().forEach(function (ym2) {
        var rate2;
        try { rate2 = Rates.resolve(year, type, +ym2.slice(5, 7), settings); } catch (e) { return; }
        function calc(asAbsent) {
          return Payroll.compute({
            ym: ym2, type: type, rate: rate2, start: r.start, end: r.end, hoursOn: hoursOn,
            statusOn: function (d) { return asAbsent && excess[d] ? '결근' : (byDate[d] ? byDate[d].status : '근무'); }
          });
        }
        var a = calc(false), b = calc(true);
        hours += (b.C + b.D) - (a.C + a.D);
        amount += b.deductTotal - a.deductTotal;
      });
      if (amount > 0) extra.push({ kind: '연가 초과 사용(결근 처리)', hours: hours, amount: amount, dates: earlier.map(Dates.label).join(', ') });
    }
    if (L.excessMinutes > 0) {
      extra.push({ kind: '연가 없이 뺀 지각·조퇴', hours: L.excessMinutes / 60, amount: Payroll.floor10(L.excessMinutes / 60 * rate.hourly), dates: L.excessMinutes + '분' });
    }
    if (L.excessDates.length || L.excessMinutes > 0) {
      var bits = [];
      if (L.excessDates.length) bits.push('발생하지 않은 연가로 쉰 ' + L.excessDates.length + '일(' + L.excessDates.map(Dates.label).join(', ') + ')은 결근일이 되어, 그날 임금과 그 주 주휴수당을 이달 임금에서 뺐어요');
      if (L.excessMinutes > 0) bits.push('남은 연가 없이 연가에서 뺀 지각·조퇴 ' + L.excessMinutes + '분도 이달 임금에서 뺐어요');
      r.notes.push('연가 정산(마지막 달) — 발생 ' + L.finalAccrued + '일 · 사용 ' + L.used + '일. ' + bits.join('. ') + '. 산식 보기에서 금액을 확인하세요');
    }
    return extra;
  }

  /** 연가·병가 한도. 이 달에 고칠 수 있는 것만 확정을 막고, 지난 달 일은 알려만 준다(마지막 달에 정산된다). */
  function leaveFlags(r, finalMonth, month, flag) {
    var L = r.leave;
    if (L.sickOver) flag('SICK_OVER', '병가 ' + L.sickUsed + '일 — 유급 인정 범위 ' + L.sickLimit + '일을 넘었어요. 넘는 날은 연가나 결근으로 바꿔 주세요');
    var monthLeave = r.counts['연가'] || 0;
    if (!L.applies) {
      if (monthLeave > 0) flag('LEAVE_OVER', '복지일자리는 연가가 없어요. 근무일 조정(근무 없는 날)이나 결근으로 바꿔 주세요');
      return;
    }
    if (finalMonth) return; // 마지막 달은 막지 않고 정산한다(leaveSettlement)
    var monthLate = r.lateChoice === '연가' ? r.lateTotal : 0;
    if (L.over && monthLeave > 0) {
      flag('LEAVE_OVER', '연가 ' + L.usedTotal + '일 — 올해 쓸 수 있는 최대 ' + L.max + '일을 넘었어요. 이달 연가 중 넘는 날은 결근 등으로 바꿔 주세요');
    } else if (L.overExact && monthLate > 0) {
      flag('LEAVE_OVER', '남은 연가가 없어요(최대 ' + L.max + '일 · 사용 ' + L.used + '일 · 지각·조퇴 누계 ' + L.lateMinutes + '분). 이달 지각·조퇴 ' + monthLate + '분은 임금에서 공제로 바꿔 주세요', { only: '공제' });
    } else if (L.overExact) {
      r.notes.push('연가를 올해 최대 ' + L.max + '일보다 더 썼어요(사용 ' + L.used + '일 · 지각·조퇴 누계 ' + L.lateMinutes + '분). 넘는 만큼은 마지막 달 임금에서 정산(공제)돼요');
    } else if (L.ahead) {
      var pct = month === 7 || month === 8 ? 50 : 30;
      var rest = L.max - L.accrued;
      var room = Math.round(rest * pct) / 100;
      var borrowed = L.usedTotal - L.accrued;
      r.notes.push('연가 ' + L.usedTotal + '일 사용 · 지금까지 발생 ' + L.accrued + '일 — ' + borrowed + '일을 당겨 썼어요. 당겨쓰기는 미발생 잔여 ' + rest + '일의 ' + pct + '%(' + room + '일)까지예요' +
        (borrowed > room ? '. 범위를 넘었으니 넘는 날은 결근 등으로 바꿔야 하는지 확인하세요' : '') + '. 끝내 발생하지 않으면 마지막 달 임금에서 공제돼요');
    }
  }

  /**
   * 월 임금 산식은 정해진 주 소정근로시간을 전제로 한다. 근무일정이 다르면 알린다.
   * 달력 주가 아니라 이 달에 적용되는 근무일정 줄(주간 일정)마다 본다 — 월 중간에 일정이 바뀌어도 두 일정이 각각 기준과 같으면 된다.
   */
  function hoursCheck(r, rate, list, days, first, last, month, flag) {
    var a = r.start > first ? r.start : first;
    var b = r.end && r.end < last ? r.end : last;
    if (a > b) return;
    if (rate.hourlyOnly) {
      var sum = 0;
      days.forEach(function (d) { if (d.date >= a && d.date <= b) sum += d.hours; }); // '근무 없는 날'은 0시간
      sum = Math.round(sum * 100) / 100;
      if (rate.capHours && sum > rate.capHours) {
        flag('HOURS', '근무일정이 이달 ' + sum + '시간이에요. ' + r.type + '일자리는 월 ' + rate.capHours + '시간까지예요. 근무하지 않는 날을 근태 입력에서 “근무 없는 날”로 넣어 ' +
          (Math.round((sum - rate.capHours) * 100) / 100) + '시간을 줄여 주세요');
      }
      // 지침: 복지일자리는 주 14시간 이내
      if (rate.weeklyMax) {
        var over = null;
        Dates.range(a, b).forEach(function (d) {
          var row = Schedule.rowOn(list, d);
          if (over === null && row && Schedule.rowHours(row) > rate.weeklyMax + 0.001) over = row;
        });
        if (over) flag('HOURS', Dates.label(over.from) + '부터 적용한 근무일정이 주 ' + Schedule.rowHours(over) + '시간이에요. ' + Rates.label(r.type) + ' 기준은 주 ' + rate.weeklyMax + '시간 이내예요. 근무일정을 고쳐 주세요');
      }
      return;
    }
    if (rate.weekly === null) return;
    var seen = [];
    var bad = null;
    Dates.range(a, b).forEach(function (d) {
      var row = Schedule.rowOn(list, d);
      if (!row || seen.indexOf(row) >= 0) return;
      seen.push(row);
      var w = Schedule.rowHours(row);
      if (bad === null && Math.abs(w - rate.weekly) > 0.01) bad = { hours: w, from: row.from, late: row.from > d };
    });
    if (bad === null) return;
    var which = bad.late
      ? '이달에 적용할 근무일정이 없어 ' + Dates.label(bad.from) + '부터의 일정(주 ' + bad.hours + '시간)으로 계산하고 있어요. '
      : Dates.label(bad.from) + '부터 적용한 근무일정이 주 ' + bad.hours + '시간이에요. ';
    flag('HOURS', month === 12
      ? which + '12월 ' + r.type + ' 기준은 주 ' + rate.weekly + '시간이에요. 12월 근무일정(적용 시작일 12월 1일)을 넣어 주세요'
      : which + r.type + ' 기준은 주 ' + rate.weekly + '시간이에요. 근무일정이나 사업유형을 확인해 주세요');
  }

  /** 시트에 손으로 적은 값 가운데 읽을 수 없어 계산에서 빠지는 것. 조용히 빠지지 않게 확인 필요로 올린다. */
  function dataProblems(data, sched, year, settings) {
    var out = [];
    function add(pid, name, text) { out.push({ pid: pid, name: name, siteName: '', code: 'DATA', date: '', label: '', text: text, only: '' }); }
    var names = {};
    (data.participants || []).forEach(function (p) {
      var pid = str(p['참여자ID']);
      names[pid] = str(p['이름']);
      if (str(p['상태']) === '삭제') return;
      var s = Dates.normalize(p['참여시작일']);
      var e = Dates.normalize(p['참여종료일']);
      // 사업유형이 비어 있으면 시간제로 계산되므로, 조용히 넘어가지 않게 알린다
      if (!str(p['사업유형'])) add(pid, str(p['이름']), '사업유형이 비어 있어 일반형 시간제로 계산하고 있어요. 참여자 화면에서 사업유형을 골라 저장해 주세요');
      if (!Dates.isYmd(s)) add(pid, str(p['이름']), '참여자 시트의 참여시작일 “' + str(s) + '”을 날짜로 읽을 수 없어 계산에서 빠져 있어요. 2027-03-02 처럼 고쳐 주세요');
      if (str(p['상태']) === '종료' && !str(e)) add(pid, str(p['이름']), '상태는 종료인데 참여종료일이 없어 임금이 계속 계산되고 있어요. 참여자 화면에서 참여종료일을 넣어 주세요');
      else if (Dates.isYmd(s) && str(e) && !Dates.isYmd(e)) add(pid, str(p['이름']), '참여자 시트의 참여종료일 “' + str(e) + '”을 날짜로 읽을 수 없어 종료일이 없는 것으로 계산돼요. 2027-06-30 처럼 고쳐 주세요');
    });
    // 시트에 직접 적은 단가·요율을 읽지 못하면 들어 있는 값으로 계산되므로, 바꾼 줄로 아는 일이 없게 알린다
    Object.keys(settings || {}).forEach(function (k) {
      if (k.slice(0, 5) !== year + '.' || settings[k] === '') return;
      var why = Deductions.RATE_KEY.test(k) ? Deductions.rateError(k, settings[k]) : Rates.num(settings[k]) === null ? k + ' 값 “' + settings[k] + '”을 숫자로 읽을 수 없어요' : '';
      if (why) add('', '설정', why + ' · 이 값은 쓰지 않고 계산했어요');
    });
    (data.holidays || []).forEach(function (h) {
      var d = Dates.normalize(h['날짜']);
      if (str(h['종류']) !== '삭제' && str(d) && !Dates.isYmd(d)) add('', '휴일 시트', '날짜 “' + str(d) + '”(' + str(h['이름']) + ')을 읽을 수 없어 휴일로 적용되지 않았어요. 2027-05-05 처럼 고쳐 주세요');
    });
    ((sched && sched['!bad']) || []).forEach(function (x) {
      add(x.pid, names[x.pid] || x.pid, '근무일정 시트의 적용시작일 “' + x.value + '”을 날짜로 읽을 수 없어 그 일정이 쓰이지 않아요');
    });
    (data.entries || []).forEach(function (e) {
      if (str(e['취소시각'])) return;
      var a = Dates.normalize(e['시작일']);
      var b = Dates.normalize(e['종료일']);
      if (!Dates.isYmd(a) || (str(b) && !Dates.isYmd(b))) {
        var pid = str(e['참여자ID']);
        add(pid, names[pid] || pid, '근태입력 시트의 날짜 “' + str(a) + (str(b) ? '~' + str(b) : '') + '”(' + str(e['종류']) + ')을 읽을 수 없어 적용되지 않았어요');
      }
    });
    return out;
  }

  function plainClose(c) {
    var o = {};
    Schema.table('마감').cols.forEach(function (k) { o[k] = c[k] === undefined ? '' : c[k]; });
    return o;
  }

  /** '점검' 시트: 같은 연월·항목은 마지막 값 */
  function checks(rows, ym) {
    var m = {};
    (rows || []).forEach(function (r) {
      if (str(r['연월']) !== ym) return;
      m[str(r['항목'])] = { value: str(r['값']), by: str(r['입력자']), at: str(r['입력시각']) };
    });
    return m;
  }

  // ── 화면·서식이 쓰는 한 사람 한 줄 ─────────────────────────────

  function worklogDays(r) {
    return r.days.filter(function (d) { return d.inP && d.hours > 0; }).map(function (d) {
      return { date: d.date, status: d.status, in: d.in || '', out: d.out || '', note: d.minuteNote || '', source: d.source || '' };
    });
  }
  /** 지금 기록으로 계산한 줄(초안) */
  function unify(r) {
    var p = r.pay || {};
    return {
      id: r.id, name: r.name, birth: r.birth, type: r.type, siteName: r.siteName, job: r.job,
      check: r.method, start: r.start, end: r.end,
      workDays: p.workDays || 0, A: p.A || 0, B: p.B || 0, C: p.C || 0, D: p.D || 0,
      hourly: p.hourly || 0, monthly: p.monthly || 0, wage: p.wage || 0,
      estimate: r.estimate, deductions: r.deductions, insurance: r.insurance, deductionTotal: r.deductionTotal, adjust: r.adjust, net: r.net,
      method: p.method || '', formula: p.formula || '', lines: p.lines || [], items: p.items || [], warnings: p.warnings || [],
      counts: r.counts, lateTotal: r.lateTotal, lateChoice: r.lateChoice, docReceived: r.docReceived, memo: r.memo,
      scheduleText: r.scheduleText || '', days: worklogDays(r), forms: r.forms, leaveText: Leave.text(r.leave),
      draft: true, error: !r.pay
    };
  }
  /** 확정 때 찍어 둔 줄 */
  function fromSnapshot(x) {
    var b = {};
    try { b = JSON.parse(x['근거'] || '{}'); } catch (e) { b = {}; }
    var d = {};
    DED.forEach(function (k) { d[k] = num(x[k]); });
    return {
      id: str(x['참여자ID']), name: str(x['이름']), birth: Dates.normalize(x['생년월일']) || '', type: str(x['사업유형']), siteName: str(x['배치기관']),
      job: b.job || '', check: b.check || '', start: b.start || '', end: b.end || '',
      workDays: num(x['근로일수']), A: num(x['A근로시간']), B: num(x['B주휴시간']), C: num(x['C미근로시간']), D: num(x['D미주휴시간']),
      hourly: num(x['시급']), monthly: num(x['월임금']), wage: num(x['임금']),
      deductions: d, insurance: d['국민연금'] + d['건강보험'] + d['장기요양보험'] + d['고용보험'],
      deductionTotal: num(x['공제합계']), adjust: num(x['환급환수']), net: num(x['실지급액']),
      method: str(x['계산방식']), formula: str(x['산식']), lines: b.lines || [], items: b.items || [], warnings: b.warnings || [],
      counts: b.counts || {}, lateTotal: b.lateTotal || 0, lateChoice: b.lateChoice || '', docReceived: b.docReceived || '', memo: b.memo || '',
      scheduleText: b.scheduleText || '',
      days: (b.days || []).map(function (a) { return { date: a[0], status: a[1], in: a[2], out: a[3], note: a[4], source: a[5] }; }),
      forms: b.forms || [], leaveText: b.leaveText || '',
      draft: false, error: false
    };
  }
  /** 문서·화면에 쓰는 줄. 확정된 달은 늘 사본, 아니면 지금 계산한 초안. */
  function payRows(month) {
    if (!month.locked) return month.rows.map(unify);
    // 확정한 뒤에 받은 근무상황일지(파일 확인)도 받은 것으로 보여 준다. 임금·시간은 사본 그대로다.
    var ok = month.worklogOk || {};
    return month.snapshot.map(function (r) {
      if (!ok[r.id] || r.docReceived === '받음') return r;
      var c = {};
      Object.keys(r).forEach(function (k) { c[k] = r[k]; });
      c.docReceived = '받음';
      return c;
    });
  }

  /** 마감 확정 때 '월보수' 시트에 남길 줄 */
  function snapshotRows(month, version, at) {
    return month.rows.map(function (r) {
      var u = unify(r);
      return {
        '연월': month.ym, '버전': version, '참여자ID': u.id, '이름': u.name, '생년월일': u.birth, '사업유형': u.type, '배치기관': u.siteName,
        '근로일수': u.workDays, 'A근로시간': u.A, 'B주휴시간': u.B, 'C미근로시간': u.C, 'D미주휴시간': u.D,
        '시급': u.hourly, '월임금': u.monthly, '임금': u.wage,
        '국민연금': u.deductions['국민연금'], '건강보험': u.deductions['건강보험'], '장기요양보험': u.deductions['장기요양보험'],
        '고용보험': u.deductions['고용보험'], '소득세': u.deductions['소득세'], '공제합계': u.deductionTotal,
        '환급환수': u.adjust, '실지급액': u.net, '계산방식': u.method, '산식': u.formula,
        '근거': JSON.stringify({
          lines: u.lines, items: u.items, warnings: u.warnings, counts: u.counts, lateTotal: u.lateTotal, lateChoice: u.lateChoice,
          job: u.job, check: u.check, start: u.start, end: u.end, docReceived: u.docReceived, memo: u.memo, scheduleText: u.scheduleText,
          days: u.days.map(function (d) { return [d.date, d.status, d.in, d.out, d.note, d.source]; }),
          forms: u.forms, leaveText: u.leaveText
        }),
        '확정시각': at
      };
    });
  }

  function daysKey(days) {
    return JSON.stringify((days || []).map(function (d) { return [d.date, d.status, d.in, d.out]; }));
  }
  /** 확정 사본과 지금 기록으로 계산한 값을 대조한다. */
  function compare(snapshot, rows, close) {
    var changed = [];
    var live = {};
    rows.forEach(function (r) { live[r.id] = unify(r); });
    var sumWage = 0, sumNet = 0;
    snapshot.forEach(function (s) {
      sumWage += s.wage;
      sumNet += s.net;
      var n = live[s.id];
      delete live[s.id];
      if (!n) {
        changed.push({ pid: s.id, name: s.name, locked: s.wage, now: null, what: ['지금은 이 달 명단에 없어요'] });
        return;
      }
      var what = [];
      if (n.error || n.wage !== s.wage) what.push('임금 ' + won(s.wage) + '원 → ' + (n.error ? '계산 불가' : won(n.wage) + '원'));
      else if (n.A !== s.A || n.B !== s.B || n.C !== s.C || n.D !== s.D) what.push('근로·미근로 시간');
      var dedSame = DED.every(function (k) { return n.deductions[k] === s.deductions[k]; });
      if (!dedSame || n.adjust !== s.adjust || n.deductionTotal !== s.deductionTotal || (n.wage === s.wage && n.net !== s.net)) {
        what.push('공제·실지급액 ' + won(s.net) + '원 → ' + won(n.net) + '원');
      }
      if (daysKey(n.days) !== daysKey(s.days)) what.push('날짜별 출퇴근·근태 기록');
      if (what.length) changed.push({ pid: s.id, name: s.name, locked: s.wage, now: n.error ? null : n.wage, what: what });
    });
    Object.keys(live).forEach(function (id) {
      changed.push({ pid: id, name: live[id].name, locked: null, now: live[id].error ? null : live[id].wage, what: ['확정한 뒤에 이 달 명단에 들어왔어요'] });
    });
    if (num(close['인원']) !== snapshot.length || num(close['임금합계']) !== sumWage || num(close['실지급합계']) !== sumNet) {
      changed.push({
        pid: '', name: '확정본', locked: num(close['임금합계']), now: sumWage,
        what: ['확정본(월보수 시트) 합계가 마감 기록과 달라요 — 마감 ' + num(close['인원']) + '명 · ' + won(num(close['임금합계'])) + '원 · 실지급 ' + won(num(close['실지급합계'])) +
          '원 / 사본 ' + snapshot.length + '명 · ' + won(sumWage) + '원 · 실지급 ' + won(sumNet) + '원']
      });
    }
    return changed;
  }

  /**
   * 어떤 변경이 확정된 달을 바꾸는지 미리 대조할 때 쓰는 지문.
   * 임금·시간·단가뿐 아니라 근무일정(예정 시각)과 날짜별 기록·지각·조퇴 분까지 넣는다 —
   * 임금이 같아도 일지에 찍히는 내용이나 연가 누계가 달라지는 변경을 잡기 위해서다.
   */
  function fingerprint(month) {
    return JSON.stringify(month.rows.map(function (r) {
      var p = r.pay;
      return [r.id, r.type, p ? p.wage : 'ERR', p ? [p.A, p.B, p.C, p.D, p.hourly, p.monthly, p.workDays] : 0, r.lateTotal, r.scheduleText,
        r.days.map(function (d) { return [d.date, d.status, d.in, d.out, d.hours, d.start, d.end, d.lateMin, d.earlyMin, d.extraMin]; })];
    }));
  }
  /** 확정 화면에 보인 숫자와 서버가 잠그려는 값이 같은지 대조하는 표식 */
  function stamp(month) {
    return hash(fingerprint(month) + JSON.stringify(month.rows.map(function (r) { return [r.id, r.deductions, r.adjust, r.net, r.lateChoice]; })) + month.payDay);
  }
  /** 확정 사본(월보수 줄들 + 마감 줄)의 봉인값. 시트에서 직접 고치면 달라진다. */
  var SEAL_CLOSE = ['연월', '버전', '확정자', '확정시각', '인원', '임금합계', '실지급합계', '임금지급일', '기관명'];
  function seal(payrollRows, close) {
    var cols = Schema.table('월보수').cols;
    var body = payrollRows.slice().sort(function (a, b) { return str(a['참여자ID']) < str(b['참여자ID']) ? -1 : 1; })
      .map(function (r) { return cols.map(function (c) { return canon(r[c]); }).join('\u001f'); }).join('\u001e');
    return hash(SEAL_CLOSE.map(function (k) { return canon(close[k]); }).join('\u001f') + '\u001d' + body);
  }

  /** 전산시스템에 옮겨 적을 표 */
  var SYSTEM_COLS = ['성명', '생년월일', '사업유형', '배치기관', '근로일수', '근로시간(A)', '주휴시간(B)', '임금(세전)', '4대보험 본인부담', '소득세', '환급·환수', '실지급액'];
  function systemTable(month) {
    var rows = payRows(month).map(function (p) {
      return [p.name, p.birth, p.type, p.siteName, p.workDays, p.A, p.B, p.wage, p.insurance, p.deductions['소득세'] || 0, p.adjust, p.net];
    });
    var tsv = [SYSTEM_COLS.join('\t')].concat(rows.map(function (x) { return x.join('\t'); })).join('\n');
    return { cols: SYSTEM_COLS, rows: rows, tsv: tsv, draft: !month.locked };
  }

  /** 임금지급일: 다음 달 N일(기본 10일). 토·일·휴일이면 앞당긴다. */
  function payDay(ym, holidays, day) {
    var n = Math.round(Number(day));
    if (!(n >= 1 && n <= 28)) n = 10;
    var d = Dates.ymAdd(ym, 1) + '-' + Dates.pad(n);
    while (Dates.dow(d) === 0 || Dates.dow(d) === 6 || (holidays && holidays[d])) d = Dates.add(d, -1);
    return d;
  }

  return {
    build: build, payDay: payDay, payRows: payRows, snapshotRows: snapshotRows, systemTable: systemTable, fingerprint: fingerprint,
    stamp: stamp, seal: seal, hash: hash,
    closeRow: closeRow, rowLocked: rowLocked, isLocked: isLocked, lockedMonths: lockedMonths, activeIn: activeIn, snapshotOf: snapshotOf,
    DED: DED, INSURANCE: INSURANCE, FORM_KINDS: FORM_KINDS, num: num
  };
})();
