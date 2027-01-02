/**
 * 수행기관 관리 화면의 모든 요청을 처리한다.
 * ctx = { repo, now(ms), user:{email,name,role}, owner?, lock(fn), randomId(), archive?(info), hash?(text), files?{save,read} }
 *   hash: 배치기관 접속 링크·확인번호를 알아보는 값(SHA-256)을 만든다. files: 증빙 파일을 드라이브에 두고 읽는다.
 *
 * 원칙
 * - 출퇴근 원본·근태 입력·월보수·마감·감사로그는 줄을 더하기만 한다(근태 입력은 '취소' 칸, 마감은 '해제' 칸만 채울 수 있음).
 * - 확정(잠금)된 달은 바꿀 수 없다. 그 달에 직접 넣는 것뿐 아니라, 다른 달의 변경이
 *   확정된 달의 계산을 바꾸는 경우(주가 두 달에 걸칠 때, 근무일정·참여 기간·사업유형·단가 변경)도 막는다.
 *   바꾸려면 관리자가 사유를 적고 그 달의 잠금을 푼다.
 * - 모든 변경은 감사로그에 누가·언제·무엇을 남긴다.
 */
var AdminService = (function () {
  // 다른 파일의 값은 호출할 때 읽는다(Apps Script 파일 불러오는 순서와 무관하게).
  function entryKinds() { return Attendance.DAY_TYPES.concat(Attendance.MIN_TYPES, Attendance.TIME_TYPES, [Attendance.OFF_TYPE]); }
  var NEED_REASON = { '근무': 1, '결근': 1, '출근시각': 1, '퇴근시각': 1, '휴무': 1 };
  var SETTLE_NUM = ['국민연금', '건강보험', '장기요양보험', '고용보험', '소득세', '환급환수'];
  var SETTLE_FIELDS = ['지각처리', '근무상황일지수령', '비고'].concat(SETTLE_NUM);
  var PERSON_FIELDS = ['이름', '생년월일', '사업유형', '배치기관ID', '주요업무', '참여시작일', '참여종료일', '체크방식', '선호연락', '휴대폰', '상태', '메모'];
  var TYPES = ['전일제', '시간제', '복지'];
  var METHODS = ['배치기관', '수기']; // 배치기관 담당자가 화면에서 체크 · 종이 근무상황일지
  var STAFF = ['관리자', '담당자']; // 수행기관 계정(관리자 시트에 등록된 사람)의 권한
  var STATES = ['참여중', '종료', '삭제'];
  var RATE_KEY = /^(\d{4})\.(시급|(시간제|전일제|특화형)\.(월임금|12월임금|주시간|12월주시간))$/;
  var SETTING_KEYS = [
    ['기관명', '서식에 찍히는 수행기관 이름'],
    ['임금지급일', '다음 달 며칠에 지급하는지(기본 10). 토·일·휴일이면 앞당김'],
    ['정원', '사업 정원(참여율 계산용)'],
    ['연간인건비예산', '참여자 인건비 예산(집행률 계산용, 원)']
  ];
  /**
   * 설정 화면에 늘 보이는 단가·요율 칸. 들어 있는 해는 '다를 때만' 넣고,
   * 프로그램에 없는 해는 석 달 전(10월)부터 칸이 열려 새해 지침 값을 코드 없이 넣을 수 있다.
   */
  function rateYears(ctx) {
    var last = +Dates.ymAdd(today(ctx).slice(0, 7), 3).slice(0, 4);
    var out = [];
    for (var y = 2027; y <= Math.max(2027, last); y++) out.push(y);
    return out;
  }
  function payKeys(year) {
    var known = !!Rates.DEFAULTS[year];
    var keys = [[year + '.시급', known ? '확정 지침이 개정사항(안)과 다를 때만 입력' : '새해 지침의 시급(원)']];
    ['시간제', '전일제', '특화형'].forEach(function (t) {
      (known ? ['월임금', '12월임금'] : ['월임금', '12월임금', '주시간', '12월주시간']).forEach(function (k) {
        keys.push([year + '.' + t + '.' + k, known ? '확정 지침이 다를 때만' : '새해 지침 값' + (/주시간$/.test(k) ? '(그 임금이 전제하는 주 근로시간)' : '(원)')]);
      });
    });
    return keys;
  }

  function fail(msg) { var e = new Error(msg); e.userFacing = true; throw e; }
  function str(v) { return v === undefined || v === null ? '' : String(v).trim(); }
  function num(v) { return MonthClose.num(v); }
  function today(ctx) { return Dates.kst(ctx.now).date; }
  function stamp(ctx) { var k = Dates.kst(ctx.now); return k.date + ' ' + k.seconds; }
  function who(ctx) {
    // 배치기관 화면에서 온 요청은 기관과 담당자 이름으로 남긴다(수행기관이 등록한 이름)
    if (ctx.site) return '배치기관 ' + ctx.site.name + (ctx.site.person ? ' ' + ctx.site.person : '');
    return ctx.user.name ? ctx.user.name + ' (' + ctx.user.email + ')' : ctx.user.email;
  }
  function needAdmin(ctx) { if (ctx.user.role !== '관리자') fail('관리자 권한이 필요해요.'); }
  function audit(ctx, action, target, content) {
    ctx.repo.append('감사로그', [{ '시각': stamp(ctx), '사용자': who(ctx), '행동': action, '대상': target, '내용': content }]);
  }
  var SETTLE_AUDIT_EACH = 5;   // 이 인원까지는 변경 기록을 한 사람에 한 줄씩
  var SETTLE_AUDIT_GROUP = 20; // 넘으면 이 인원씩 한 줄에
  function monthName(ym) { return ym.slice(0, 4) + '년 ' + (+ym.slice(5)) + '월'; }

  function load(ctx) {
    var r = ctx.repo;
    return {
      participants: r.all('참여자'), sites: r.all('배치기관'), schedules: r.all('근무일정'), holidays: r.all('휴일'),
      punches: r.all('출퇴근원본'), entries: r.all('근태입력'), settlements: r.all('월정산'), closes: r.all('마감'),
      payrollRows: r.all('월보수'), settings: r.all('설정'), checks: r.all('점검'),
      notices: r.all('근태제출'), evidence: r.all('증빙서류'), submits: r.all('월제출')
    };
  }
  function needYm(ym) { if (!Dates.isYm(str(ym))) fail('연월 형식이 맞지 않아요.'); return str(ym); }
  function build(ctx, ym, data, light) {
    return MonthClose.build(needYm(ym), data || load(ctx), { today: today(ctx), light: !!light });
  }
  function closeRowOf(data, ym) { return MonthClose.closeRow(data.closes, ym); }
  function isLocked(data, ym) { return MonthClose.isLocked(data.closes, ym); }
  function assertOpen(data, from, to) {
    var ym = from.slice(0, 7);
    var end = (to || from).slice(0, 7);
    while (ym <= end) {
      if (isLocked(data, ym)) fail(monthName(ym) + '은 마감이 확정되어 바꿀 수 없어요. 관리자가 사유를 적고 잠금을 풀어야 해요.');
      ym = Dates.ymAdd(ym, 1);
    }
  }
  /** data 에서 한 시트만 바꾼 사본 */
  function withRows(data, key, rows) {
    var c = {};
    Object.keys(data).forEach(function (k) { c[k] = data[k]; });
    c[key] = rows;
    return c;
  }
  function replaced(rows, row, patch) {
    return rows.map(function (r) {
      if (r._row !== row._row) return r;
      var c = {};
      Object.keys(r).forEach(function (k) { c[k] = r[k]; });
      Object.keys(patch).forEach(function (k) { c[k] = patch[k]; });
      return c;
    });
  }
  /**
   * 이 변경(next)이 이미 확정된 달(임금·시간·단가·근무일정·날짜별 기록·지각 분)을 바꾸면 막는다.
   * range {from, to}: 영향을 받을 수 있는 연월 범위(없으면 확정된 달 모두).
   * pid: 한 사람에 관한 변경이면 그 사람만 다시 계산한다.
   */
  function guardLocked(ctx, data, next, range, hint, pid, mark) {
    mark = mark || MonthClose.fingerprint;
    var months = MonthClose.lockedMonths(data.closes).filter(function (ym) {
      return !range || ((!range.from || ym >= range.from) && (!range.to || ym <= range.to));
    });
    var opts = { today: today(ctx), light: true, only: pid || '', calcOnly: true };
    var bad = months.filter(function (ym) {
      return mark(MonthClose.build(ym, data, opts)) !== mark(MonthClose.build(ym, next, opts));
    });
    if (bad.length) {
      fail('이 변경은 이미 확정된 ' + bad.map(monthName).join(', ') + '의 계산을 바꿔요. 그 달의 잠금을 먼저 풀어야 해요(관리자, 사유 필요).' + (hint ? ' ' + hint : ''));
    }
  }
  /** 근태·휴일 변경이 닿는 범위: 그 달부터, 주가 걸친 다음 달과 그 해 12월(연가 정산)까지 */
  function reach(from, to) {
    var hi = Dates.add(to, 6).slice(0, 7);
    var dec = to.slice(0, 4) + '-12';
    return { from: from.slice(0, 7), to: hi > dec ? hi : dec };
  }
  function findPerson(data, pid) {
    var p = data.participants.filter(function (x) { return str(x['참여자ID']) === pid; })[0];
    if (!p) fail('참여자를 찾을 수 없어요: ' + pid);
    return p;
  }
  function settingsMap(data) {
    var m = {};
    data.settings.forEach(function (s) { if (str(s['키'])) m[str(s['키'])] = str(s['값']); });
    m['기관명'] = Schema.orgName(m['기관명']);
    return m;
  }

  // ── 화면 데이터 ─────────────────────────────

  function boot(ctx) {
    var data = {
      closes: ctx.repo.all('마감'),
      settings: ctx.repo.all('설정'),
      notices: ctx.repo.all('근태제출'),
      evidence: ctx.repo.all('증빙서류'),
      participants: ctx.repo.all('참여자')
    };
    var t = today(ctx);
    var cur = t.slice(0, 7);
    var prev = Dates.ymAdd(cur, -1);
    var months = [];
    for (var i = -12; i <= 1; i++) {
      var ym = Dates.ymAdd(cur, i);
      var c = closeRowOf(data, ym);
      months.push({ ym: ym, state: c ? (MonthClose.rowLocked(c) ? '확정' : '해제') : '' });
    }
    var s = settingsMap(data);
    return {
      user: { email: ctx.user.email, name: ctx.user.name, role: ctx.user.role },
      today: t, org: s['기관명'], typeLabels: Rates.LABELS,
      defaultYm: isLocked(data, prev) ? cur : prev,
      months: months, inbox: inboxCount(data),
      active: data.participants.filter(function (p) { return str(p['상태']) !== '삭제' && str(p['상태']) !== '종료'; }).length,
      same: sameNames(data.participants)
    };
  }

  /** 이름이 같은 참여자가 둘 이상인 이름. 화면에서 이런 이름에만 참여자 번호를 붙여 구분한다. */
  function sameNames(people) {
    var n = {};
    people.forEach(function (p) { var k = str(p['이름']); if (k && str(p['상태']) !== '삭제') n['=' + k] = (n['=' + k] || 0) + 1; });
    return Object.keys(n).filter(function (k) { return n[k] > 1; }).map(function (k) { return k.slice(1); });
  }

  /** 확정할 수 있는지. 확정을 막는 이유를 모두 모은다. */
  function closeCheck(ctx, m, data) {
    var t = today(ctx);
    var blockers = [];
    var pend = pendingNotices(data, m.first, m.last);
    if (pend.length) blockers.push('배치기관이 알린 근태 ' + pend.length + '건을 아직 처리하지 않았어요. “배치기관 제출”에서 반영하거나 돌려보내 주세요.');
    if (m.locked) blockers.push('이미 확정된 달이에요.');
    if (!m.locked && m.org === Schema.NO_ORG) blockers.push('서식에 찍힐 기관명이 비어 있어요. 설정 → 기관명에 수행기관 이름을 넣어 주세요.');
    if (t <= m.last) blockers.push(+m.ym.slice(5) + '월이 아직 끝나지 않았어요. ' + Dates.label(Dates.add(m.last, 1)) + '부터 확정할 수 있어요.');
    if (!m.rows.length) blockers.push('이 달에 참여자가 없어요.');
    if (m.flags.length) blockers.push('확인 필요 ' + m.flags.length + '건이 남아 있어요.');
    var noPay = m.rows.filter(function (r) { return !r.pay; });
    if (noPay.length && !m.flags.length) blockers.push(noPay.map(function (r) { return r.name; }).join(', ') + '의 인건비를 계산할 수 없어요.');
    var minus = m.rows.filter(function (r) { return r.net < 0; });
    if (minus.length) blockers.push(minus.map(function (r) { return r.name; }).join(', ') + '의 실지급액이 0원보다 작아요. 공제액과 환급·환수를 확인해 주세요.');
    var notReceived = m.rows.filter(function (r) { return r.docReceived !== '받음'; });
    // 배치기관이 이 달 체크를 아직 내지 않았으면 알려 준다(막지는 않는다 — 빠진 날은 '확인 필요'가 이미 막는다)
    var late = siteStates(data, m).filter(function (x) { return x.checking && !x.submitted; });
    return {
      ok: blockers.length === 0, blockers: blockers,
      needsConfirm: notReceived.length ? '서명된 근무상황일지를 ' + notReceived.length + '명에게서 아직 받지 않았어요.' : '',
      warnings: late.length ? ['배치기관 ' + late.length + '곳(' + late.map(function (x) { return x.name; }).join(', ') + ')이 이 달 출퇴근 체크를 아직 제출하지 않았어요.'] : []
    };
  }

  function monthView(ctx, p) {
    var data = load(ctx);
    var m = build(ctx, p.ym, data);
    var pay = MonthClose.payRows(m); // 확정된 달은 확정 사본, 아니면 지금 계산한 초안
    var flagCount = {};
    var leave = {};
    m.rows.forEach(function (r) { flagCount[r.id] = r.flags.length; leave[r.id] = Leave.text(r.leave); });
    var notReceived = pay.filter(function (r) { return r.docReceived !== '받음'; });
    var rates = {};
    pay.forEach(function (r) {
      if (!r.error) rates[r.type] = { type: r.type, hourly: r.hourly, monthly: r.monthly };
    });
    return {
      ym: m.ym, first: m.first, last: m.last, today: today(ctx), locked: m.locked, close: m.close, payDay: m.payDay,
      stamp: m.locked ? '' : MonthClose.stamp(m), // 확정할 때 돌려보낸다 — 화면에 보인 값과 잠그는 값이 같은지 대조
      flags: m.locked ? [] : m.flags, notes: m.locked ? [] : m.notes, changedSinceLock: m.changedSinceLock, totals: m.totals,
      rates: Object.keys(rates).map(function (k) { return rates[k]; }),
      docs: { received: pay.length - notReceived.length, total: pay.length, missing: notReceived.map(function (r) { return { id: r.id, name: r.name, siteName: r.siteName }; }) },
      people: pay.map(function (r) {
        return {
          id: r.id, name: r.name, siteName: r.siteName, type: r.type, method: r.check, start: r.start, end: r.end,
          counts: r.counts, lateTotal: r.lateTotal, lateChoice: r.lateChoice, docReceived: r.docReceived, memo: r.memo,
          docFile: !!(m.worklogOk && m.worklogOk[r.id]), // 올린 근무상황일지를 확인해서 받음이 된 것
          deductions: r.deductions, adjust: r.adjust, flags: m.locked ? 0 : (flagCount[r.id] || 0), leave: m.locked ? r.leaveText : (leave[r.id] || ''),
          items: r.items.map(function (i) { return { date: i.date, label: i.date ? Dates.label(i.date) : '', kind: i.kind, hours: i.hours, amount: i.amount, reason: i.reason || '' }; }),
          warnings: r.warnings
        };
      }),
      pay: pay.map(function (r) {
        var c = {};
        Object.keys(r).forEach(function (k) { if (k !== 'days' && k !== 'forms') c[k] = r[k]; });
        return c;
      }),
      inbox: { notices: pendingNotices(data, m.first, m.last).length, files: (data.evidence || []).filter(function (e) { return str(e['연월']) === m.ym && str(e['상태']) === '제출'; }).length },
      canClose: closeCheck(ctx, m, data)
    };
  }

  function personView(ctx, p) {
    var data = load(ctx);
    var person = findPerson(data, p.pid);
    var m = build(ctx, p.ym, data);
    var r = m.rows.filter(function (x) { return x.id === p.pid; })[0];
    var entries = data.entries.filter(function (e) {
      if (str(e['참여자ID']) !== p.pid) return false;
      var a = Dates.normalize(e['시작일']);
      var b = Dates.normalize(e['종료일']) || a;
      return a <= m.last && b >= m.first;
    }).map(strip);
    var sched = Schedule.index(data.schedules)[p.pid] || [];
    // 확정된 달은 임금·시간을 확정 사본으로 보여 준다. 날짜별 표는 지금 기록이고, 사본과 다르면 알린다.
    var snap = m.locked ? (m.snapshot || []).filter(function (x) { return x.id === p.pid; })[0] : null;
    var changed = [];
    if (m.locked) m.changedSinceLock.forEach(function (c) { if (c.pid === p.pid) changed = changed.concat(c.what || []); });
    return {
      ym: m.ym, locked: m.locked, today: today(ctx), person: strip(person), offKind: Attendance.OFF_TYPE,
      row: r ? {
        id: r.id, name: r.name, siteName: r.siteName, type: r.type, method: r.method, scheduleText: (snap && snap.scheduleText) || r.scheduleText || '',
        days: r.days.map(function (d) {
          return { date: d.date, label: d.label, hours: d.hours, start: d.start, end: d.end, inP: d.inP, holiday: d.holiday, status: d.status,
            source: d.source, in: d.in, out: d.out, punchIn: d.punchIn, punchOut: d.punchOut, minuteNote: d.minuteNote, flags: d.flags };
        }),
        pay: snap ? { wage: snap.wage, formula: snap.formula, lines: snap.lines, A: snap.A, B: snap.B, C: snap.C, D: snap.D, method: snap.method }
          : (r.pay && !m.locked ? { wage: r.pay.wage, formula: r.pay.formula, lines: r.pay.lines, A: r.pay.A, B: r.pay.B, C: r.pay.C, D: r.pay.D, method: r.pay.method } : null),
        lateTotal: snap ? snap.lateTotal : r.lateTotal, lateChoice: snap ? snap.lateChoice : r.lateChoice,
        flags: m.locked ? [] : r.flags, notes: m.locked ? [] : r.notes, leave: snap ? snap.leaveText : Leave.text(r.leave), changed: changed
      } : null,
      entries: entries,
      schedules: data.schedules.filter(function (s) { return str(s['참여자ID']) === p.pid; }).map(strip),
      restProblems: Schedule.restProblems(sched)
    };
  }
  function strip(o) { var c = {}; Object.keys(o).forEach(function (k) { if (k !== '_row' && !/해시$|솔트$/.test(k)) c[k] = o[k]; }); return c; }

  // ── 근태 입력 ─────────────────────────────

  /** 근태 한 건이 넣을 수 있는 내용인지 검사하고 정리한 값을 돌려준다(저장하지 않는다). 수행기관 입력과 배치기관 알림이 같은 검사를 쓴다. */
  function entryCheck(ctx, data, p) {
    var pid = str(p.pid);
    var person = findPerson(data, pid);
    var kind = str(p.kind);
    if (entryKinds().indexOf(kind) < 0) fail('근태 종류를 골라 주세요.');
    var from = str(p.from);
    var to = str(p.to) || from;
    if (!Dates.isYmd(from) || !Dates.isYmd(to)) fail('날짜를 확인해 주세요.');
    if (to < from) fail('끝나는 날이 시작하는 날보다 앞이에요.');
    if (Dates.diff(from, to) > 92) fail('한 번에 93일까지만 넣을 수 있어요.');
    if (from > Dates.add(today(ctx), 92)) fail('너무 먼 날짜예요.');
    var start = Dates.normalize(person['참여시작일']);
    var end = Dates.normalize(person['참여종료일']);
    if ((Dates.isYmd(start) && to < start) || (Dates.isYmd(end) && from > end)) fail('참여 기간 밖의 날짜예요.');
    var list = Schedule.index(data.schedules)[pid];
    var holidays = Holidays.map(data.holidays);
    function workHours(d) {
      if ((Dates.isYmd(start) && d < start) || (Dates.isYmd(end) && d > end) || holidays[d]) return 0;
      return list ? Schedule.hoursOn(list, d) : 0;
    }
    var minutes = '';
    var time = '';
    if (Attendance.MIN_TYPES.indexOf(kind) >= 0) {
      if (to !== from) fail(kind + '은 하루씩 넣어 주세요.');
      var h = workHours(from);
      if (!(h > 0)) fail('그날은 근무일이 아니에요(휴일이거나 근무일정에 없는 날).');
      minutes = Math.round(num(p.minutes));
      if (!(minutes >= 1)) fail(kind + ' 시간을 분으로 넣어 주세요.');
      if (minutes > h * 60) fail(kind + ' 시간이 그날 근무시간(' + h + '시간)보다 길어요. 하루를 다 쉬었으면 연가나 결근으로 넣어 주세요.');
    }
    if (Attendance.TIME_TYPES.indexOf(kind) >= 0) {
      time = str(p.time);
      if (Dates.timeToMin(time) === null || Dates.timeToMin(time) >= 24 * 60) fail('시각을 09:00 처럼 넣어 주세요.');
      time = Dates.minToTime(Dates.timeToMin(time));
      if (to !== from) fail('시각 정정은 하루씩 넣어 주세요.');
    }
    var off = kind === Attendance.OFF_TYPE;
    if ((Attendance.DAY_TYPES.indexOf(kind) >= 0 && kind !== '휴직') || off) {
      var any = Dates.range(from, to).some(function (d) { return workHours(d) > 0; });
      if (!any) fail('그 기간에는 근무일이 없어요. 휴일이거나 근무일정에 없는 날은 ' + (off ? '넣지 않아도 돼요.' : ro(kind) + ' 넣지 않아요.'));
    }
    if (off && str(person['사업유형']) !== '복지') fail('“근무 없는 날”은 복지일자리(월 56시간)에서만 써요. 다른 유형은 근무일정을 고치거나 결근·연가로 넣어 주세요.');
    if (kind === '연가' && str(person['사업유형']) === '복지') fail('복지일자리는 연가가 없어요. 근무 없는 날로 근무일을 조정하거나 결근으로 넣어 주세요.');
    var reason = str(p.reason).slice(0, 500);
    if (NEED_REASON[kind] && reason.length < 2) fail(kind + '은(는) 사유를 꼭 적어 주세요. 점검 때 근거가 돼요.');
    return { person: person, pid: pid, kind: kind, from: from, to: to, minutes: minutes, time: time, reason: reason };
  }

  /**
   * 같은 날에 서로 부딪치는 근태가 생기지 않게 막는다.
   * - 하루 단위(근무 인정·결근·연가·병가 등·근무 없는 날)는 한 날에 하나만. 바꾸려면 앞의 입력을 취소하고 넣는다.
   * - 결근·휴가 등은 배치기관이 출퇴근을 체크한 날에 넣지 않는다(기록과 근태가 서로 다르게 남지 않게).
   * - 지각·조퇴는 한 날에 하나씩(외출은 여러 번 나갈 수 있어 더해진다). 결근·휴가로 넣은 날에는 넣지 않는다.
   */
  function clashCheck(data, v) {
    var isDay = Attendance.DAY_TYPES.indexOf(v.kind) >= 0 || v.kind === Attendance.OFF_TYPE;
    var isMin = Attendance.MIN_TYPES.indexOf(v.kind) >= 0;
    if (!isDay && !isMin) return;
    var mine = data.entries.filter(function (e) { return str(e['참여자ID']) === v.pid; });
    var punches = Attendance.groupPunches(data.punches);
    Dates.range(v.from, v.to).forEach(function (d) {
      var on = Attendance.entriesOn(mine, d);
      var hit = on.filter(function (e) { return Attendance.DAY_TYPES.indexOf(e['종류']) >= 0 || e['종류'] === Attendance.OFF_TYPE; })[0];
      var label = Dates.label(d);
      var mins = on.filter(function (e) { return Attendance.MIN_TYPES.indexOf(e['종류']) >= 0; })[0];
      if (isDay && v.kind !== '근무' && mins) fail(label + '에는 ' + str(mins['종류']) + ' 입력이 있어요. ' + ro(v.kind) + ' 넣으려면 그 입력을 먼저 취소해 주세요.');
      if (isDay && hit) fail(label + '은 이미 ' + ro(str(hit['종류'])) + ' 넣은 날이에요. 바꾸려면 앞의 입력을 취소한 뒤 넣어 주세요.');
      if (isMin && hit && str(hit['종류']) !== '근무') fail(label + '은 ' + ro(str(hit['종류'])) + ' 넣은 날이라 ' + v.kind + '을 넣을 수 없어요.');
      if (isMin && v.kind !== '외출' && on.some(function (e) { return e['종류'] === v.kind; })) fail(label + '에는 이미 ' + v.kind + ' 입력이 있어요. 분을 고치려면 앞의 입력을 취소한 뒤 넣어 주세요.');
      if (isDay && v.kind !== '근무') {
        var g = punches[v.pid + '|' + d];
        if (g && (g.ins.length || g.outs.length)) {
          var t = (g.ins.length ? str(g.ins[0]['시각']) : '') + '–' + (g.outs.length ? str(g.outs[g.outs.length - 1]['시각']) : '');
          fail(label + '은 배치기관이 출퇴근을 체크한 날이에요(' + t + '). ' + ro(v.kind) + ' 넣으려면 배치기관이 그날 체크를 먼저 지워야 해요(제출한 달이면 되돌린 뒤).');
        }
      }
    });
  }

  function entryAdd(ctx, p) {
    var data = load(ctx);
    var v = entryCheck(ctx, data, p);
    var person = v.person, pid = v.pid, kind = v.kind, from = v.from, to = v.to, minutes = v.minutes, time = v.time, reason = v.reason;
    assertOpen(data, from, to);
    clashCheck(data, v);
    var id = 'E' + ctx.randomId();
    var row = {
      '입력ID': id, '참여자ID': pid, '시작일': from, '종료일': to, '종류': kind, '분': minutes, '시각': time,
      '사유': reason, '근거': str(p.basis).slice(0, 300), '입력자': who(ctx), '입력시각': stamp(ctx)
    };
    // 주가 두 달에 걸치면 다음 달 첫 주휴가, 결근이면 그 해 마지막 달의 연가 정산이 바뀔 수 있다
    guardLocked(ctx, data, withRows(data, 'entries', data.entries.concat([row])), reach(from, to), '', pid);
    ctx.repo.append('근태입력', [row]);
    audit(ctx, '근태 입력', str(person['이름']) + ' ' + from + (to !== from ? '~' + to : ''),
      kind + (minutes ? ' ' + minutes + '분' : '') + (time ? ' ' + time : '') + (reason ? ' · 사유: ' + reason : '') + (row['근거'] ? ' · 근거: ' + row['근거'] : ''));
    return { id: id };
  }

  function entryCancel(ctx, p) {
    var data = load(ctx);
    var e = data.entries.filter(function (x) { return str(x['입력ID']) === str(p.id); })[0];
    if (!e) fail('입력을 찾을 수 없어요.');
    if (str(e['취소시각'])) fail('이미 취소된 입력이에요.');
    var reason = str(p.reason).slice(0, 300);
    if (reason.length < 2) fail('취소 사유를 적어 주세요.');
    var from = Dates.normalize(e['시작일']);
    var to = Dates.normalize(e['종료일']) || from;
    assertOpen(data, from, to);
    var patch = { '취소시각': stamp(ctx), '취소자': who(ctx), '취소사유': reason };
    guardLocked(ctx, data, withRows(data, 'entries', replaced(data.entries, e, patch)), reach(from, to), '', str(e['참여자ID']));
    ctx.repo.update('근태입력', e._row, patch);
    // 배치기관 알림으로 넣은 것이면 그 알림도 '반영 취소'로 바꿔 배치기관 화면에 알린다
    (data.notices || []).forEach(function (n) {
      if (str(n['입력ID']) === str(e['입력ID']) && str(n['상태']) === '반영') {
        ctx.repo.update('근태제출', n._row, { '상태': '반영 취소', '처리자': who(ctx), '처리시각': patch['취소시각'], '처리메모': '반영을 취소함 · 까닭: ' + reason });
      }
    });
    audit(ctx, '근태 입력 취소', str(e['참여자ID']) + ' ' + from, e['종류'] + ' 입력(' + e['입력ID'] + ') 취소 · 사유: ' + reason);
    return { ok: true };
  }

  // ── 월 정산(공제·지각 처리·근무상황일지 수령) ─────────────

  function settleSave(ctx, p) {
    var data = load(ctx);
    var ym = needYm(p.ym);
    assertOpen(data, ym + '-01');
    // 1) 모두 검사한 뒤 2) 한꺼번에 쓴다 — 일부만 저장되는 일이 없게
    var work = (p.items || []).map(function (it) {
      var person = findPerson(data, str(it.pid));
      var v = it.values || {};
      var patch = {};
      Object.keys(v).forEach(function (k) {
        var profile = Deductions.fields.indexOf(k) >= 0;
        if (!profile && SETTLE_FIELDS.indexOf(k) < 0) fail('바꿀 수 없는 칸이에요: ' + k);
        var val = v[k];
        if (profile || SETTLE_NUM.indexOf(k) >= 0) {
          var s = str(val).replace(/,/g, '');
          if (s === '') val = '';
          else {
            if (!/^-?\d{1,9}$/.test(s)) fail(str(person['이름']) + ' · ' + k + '는 원 단위 숫자로 넣어 주세요.');
            val = Number(s);
            if (profile && val === 0 && ['공제자녀수', '비과세액'].indexOf(k) < 0) fail(k + '은 0보다 크게 넣어 주세요.');
            if (k !== '환급환수' && val < 0) fail(str(person['이름']) + ' · ' + k + '는 0 이상이어야 해요.');
          }
        } else if (k === '지각처리') {
          val = str(val);
          if (['', '연가', '공제'].indexOf(val) < 0) fail('지각·조퇴 처리는 연가 또는 공제 중에서 골라 주세요.');
          if (val === '연가' && !Rates.DAY_HOURS[str(person['사업유형'])]) fail(str(person['이름']) + ' · ' + str(person['사업유형']) + '일자리는 연가가 없어요. 임금에서 공제로 골라 주세요.');
        } else if (k === '근무상황일지수령') {
          val = str(val) ? '받음' : '';
        } else {
          val = str(val).slice(0, 500);
        }
        patch[k] = val;
      });
      var cur = data.settlements.filter(function (s) { return str(s['연월']) === ym && str(s['참여자ID']) === str(it.pid); });
      var row = cur[cur.length - 1];
      var error = Deductions.validate(Object.assign({}, row || {}, patch));
      if (error) fail(str(person['이름']) + ' · ' + error);
      var diff = Object.keys(patch).filter(function (k) {
        var before = row ? row[k] : '';
        if (SETTLE_NUM.indexOf(k) >= 0 || Deductions.fields.indexOf(k) >= 0) {
          return (str(before) === '') !== (str(patch[k]) === '') || num(before) !== num(patch[k]);
        }
        return String(before) !== String(patch[k]);
      });
      return { pid: str(it.pid), name: str(person['이름']), patch: patch, row: row, diff: diff };
    }).filter(function (w) { return w.diff.length; });
    var seen = {};
    work.forEach(function (w) { if (seen[w.pid]) fail('같은 사람이 두 번 들어 있어요: ' + w.name); seen[w.pid] = 1; });
    // 지각·조퇴를 연가에서 빼면 그 해 연가 누계가 달라진다 → 이미 확정된 마지막 달의 연가 정산을 바꾸면 막는다
    var late = work.filter(function (w) { return w.diff.indexOf('지각처리') >= 0; });
    if (late.length) {
      var nextRows = data.settlements.slice();
      late.forEach(function (w) {
        if (w.row) nextRows = replaced(nextRows, w.row, { '지각처리': w.patch['지각처리'] });
        else nextRows = nextRows.concat([{ '연월': ym, '참여자ID': w.pid, '지각처리': w.patch['지각처리'] }]);
      });
      late.forEach(function (w) { guardLocked(ctx, data, withRows(data, 'settlements', nextRows), { from: ym, to: ym.slice(0, 4) + '-12' }, '', w.pid); });
    }
    // 한 사람씩 쓰면 100명에 시트 쓰기가 200~300번이라 잠금을 오래 잡는다 → 고칠 줄·새 줄·변경 기록을 묶어서 쓴다
    var updates = [], added = [];
    var notes = work.map(function (w) {
      w.patch['수정자'] = who(ctx);
      w.patch['수정시각'] = stamp(ctx);
      if (w.row) updates.push({ row: w.row._row, patch: w.patch });
      else {
        var nr = { '연월': ym, '참여자ID': w.pid };
        Object.keys(w.patch).forEach(function (k) { nr[k] = w.patch[k]; });
        added.push(nr);
      }
      return { name: w.name, text: w.diff.map(function (k) { return k + ': ' + (w.row ? str(w.row[k]) || '(빈칸)' : '(빈칸)') + ' → ' + (str(w.patch[k]) || '(빈칸)'); }).join(' · ') };
    });
    // 사람마다 고치는 칸이 달라도 한 덩어리로 쓰이게, 고치는 줄끼리는 같은 칸을 쓴다(바뀌지 않는 칸은 지금 값 그대로)
    var keys = {};
    updates.forEach(function (u) { Object.keys(u.patch).forEach(function (k) { keys[k] = 1; }); });
    work.forEach(function (w) {
      if (!w.row) return;
      Object.keys(keys).forEach(function (k) { if (w.patch[k] === undefined) w.patch[k] = w.row[k] === undefined ? '' : w.row[k]; });
    });
    if (typeof ctx.repo.updateMany === 'function') ctx.repo.updateMany('월정산', updates);
    else updates.forEach(function (u) { ctx.repo.update('월정산', u.row, u.patch); });
    if (added.length) ctx.repo.append('월정산', added);
    if (notes.length <= SETTLE_AUDIT_EACH) {
      notes.forEach(function (n) { audit(ctx, '월 정산 수정', ym + ' ' + n.name, n.text); });
    } else {
      // 여럿을 한꺼번에 저장하면 변경 기록은 20명씩 한 줄에 모은다(누구의 무엇이 바뀌었는지는 그대로 남는다)
      for (var i = 0; i < notes.length; i += SETTLE_AUDIT_GROUP) {
        var part = notes.slice(i, i + SETTLE_AUDIT_GROUP);
        audit(ctx, '월 정산 수정', ym + ' ' + part[0].name + ' 외 ' + (part.length - 1) + '명',
          part.map(function (n) { return n.name + ' — ' + n.text; }).join(' / '));
      }
    }
    return { changed: work.length };
  }

  /** 지난달 공제액(4대보험·소득세) — 매달 거의 같아서 불러와 쓴다 */
  function settlePrev(ctx, p) {
    var prev = Dates.ymAdd(needYm(p.ym), -1);
    var out = {};
    ctx.repo.all('월정산').forEach(function (s) {
      if (str(s['연월']) !== prev) return;
      var o = {};
      ['국민연금', '건강보험', '장기요양보험', '고용보험', '소득세'].forEach(function (k) { o[k] = s[k] === '' ? '' : num(s[k]); });
      out[str(s['참여자ID'])] = o;
    });
    return { ym: prev, values: out };
  }

  // ── 마감 확정·잠금 해제 ─────────────────────────────

  /**
   * 확정: ① 월보수에 사본(새 버전)을 더하고 ② 마감에 확정 줄을 더한다.
   * 버전은 마감·월보수 두 시트에서 가장 큰 번호 + 1 이라, ①만 되고 ②가 실패해도 그 번호를 다시 쓰지 않는다
   * (②가 없으면 잠기지 않은 것이고, 남은 사본 줄은 어디에도 쓰이지 않는다).
   */
  function close(ctx, p) {
    var data = load(ctx);
    var ym = needYm(p.ym);
    var m = build(ctx, ym, data);
    // 화면을 연 뒤에 다른 사람이 기록이나 공제액을 바꿨으면, 화면에 보인 숫자와 다른 값이 잠기지 않게 막는다
    if (p.stamp !== undefined && str(p.stamp) !== MonthClose.stamp(m)) {
      var e = new Error('화면을 연 뒤에 이 달의 기록이나 공제액이 바뀌었어요. 새로 불러온 숫자를 확인한 다음 다시 확정해 주세요.');
      e.userFacing = true; e.stale = true;
      throw e;
    }
    var can = closeCheck(ctx, m, data);
    if (!can.ok) fail(can.blockers.join(' '));
    if (can.needsConfirm && !p.confirm) fail(can.needsConfirm + ' 그래도 확정하려면 확인 표시를 해 주세요.');
    var version = 0;
    data.closes.forEach(function (c) { if (str(c['연월']) === ym) version = Math.max(version, num(c['버전'])); });
    data.payrollRows.forEach(function (r) { if (str(r['연월']) === ym) version = Math.max(version, num(r['버전'])); });
    version++;
    var at = stamp(ctx);
    var rows = MonthClose.snapshotRows(m, version, at);
    var wage = 0, net = 0;
    rows.forEach(function (r) { wage += r['임금']; net += r['실지급액']; });
    var closeRow = {
      '연월': ym, '상태': '확정', '확정자': who(ctx), '확정시각': at, '인원': rows.length,
      '임금합계': wage, '실지급합계': net, '버전': version, '해제자': '', '해제시각': '', '해제사유': '', '보관폴더': '', '임금지급일': m.payDay,
      '기관명': m.org, '자동공제': '적용'
    };
    closeRow['봉인'] = MonthClose.seal(rows, closeRow); // 확정 사본이 나중에 시트에서 바뀌면 알아볼 수 있게
    ctx.repo.append('월보수', rows);
    ctx.repo.append('마감', [closeRow]);
    // 여기까지 오면 잠긴 것이다. 기록 남기기가 실패해도 확정은 되돌리지 않고 알려 준다(마감 줄에 확정자·시각이 있다).
    var auditError = '';
    try {
      audit(ctx, '마감 확정', ym, '버전 ' + version + ' · ' + rows.length + '명 · 임금 합계 ' + Payroll.won(wage) + '원 · 실지급 ' + Payroll.won(net) + '원 · 지급일 ' + m.payDay + ' · 봉인 ' + closeRow['봉인'] +
        (p.confirm && can.needsConfirm ? ' · ' + can.needsConfirm + ' (확인하고 확정)' : ''));
    } catch (err) {
      auditError = '확정은 됐지만 변경 기록(감사로그)에 남기지 못했어요: ' + err.message;
    }
    var a = runArchive(ctx, ym);
    return { version: version, at: at, archived: a.archived, archiveError: [auditError, a.error].filter(Boolean).join(' ') };
  }

  /** 확정본을 보관 폴더에 남긴다(PDF·전산 입력표·시트 사본). 실패해도 확정은 유지하고 다시 시도할 수 있다. */
  function runArchive(ctx, ym) {
    if (!ctx.archive) return { archived: null, error: '' };
    try {
      var data = load(ctx);
      var lm = build(ctx, ym, data, true);
      if (!lm.locked) fail('확정된 달만 보관할 수 있어요.');
      var version = lm.close['버전'];
      var archived = ctx.archive({
        ym: ym, version: version,
        files: [
          { name: ym + ' 보수대장(서식20) v' + version, html: ledgerHtml(ctx, ym, data) },
          { name: ym + ' 임금명세서(서식21) v' + version, html: Docs.payslip(lm) },
          { name: ym + ' 근무상황일지(서식17-1) v' + version, html: Docs.worklog(lm) },
          { name: ym + ' 근태 신청서(서식18) v' + version, html: Docs.leaveForms(lm) },
          { name: ym + ' 전산시스템 입력표 v' + version, html: Docs.systemSheet(lm) }
        ],
        tsv: MonthClose.systemTable(lm).tsv
      });
      if (!archived || !archived.url) return { archived: null, error: (archived && archived.note) || '보관 폴더가 설정되지 않아 파일을 남기지 못했어요.' };
      var cr = closeRowOf(data, ym);
      ctx.repo.update('마감', cr._row, { '보관폴더': archived.url });
      audit(ctx, '보관', ym, '버전 ' + version + ' · ' + archived.url);
      return { archived: archived, error: '' };
    } catch (e) {
      if (e.userFacing && !/보관/.test(e.message)) throw e;
      audit(ctx, '보관 실패', ym, e.message);
      return { archived: null, error: '보관 폴더 저장에 실패했어요: ' + e.message };
    }
  }
  function archiveAgain(ctx, p) {
    var ym = needYm(p.ym);
    if (!isLocked(load(ctx), ym)) fail('확정된 달만 보관할 수 있어요.');
    if (!ctx.archive) fail('이 환경에서는 보관 폴더를 쓸 수 없어요.');
    var a = runArchive(ctx, ym);
    if (a.error) fail(a.error);
    return { archived: a.archived };
  }

  function reopen(ctx, p) {
    needAdmin(ctx);
    var data = load(ctx);
    var ym = needYm(p.ym);
    var c = closeRowOf(data, ym);
    if (!MonthClose.rowLocked(c)) fail('확정된 달이 아니에요.');
    var reason = str(p.reason).slice(0, 500);
    if (reason.length < 5) fail('잠금을 푸는 사유를 구체적으로 적어 주세요.');
    ctx.repo.update('마감', c._row, { '상태': '해제', '해제자': who(ctx), '해제시각': stamp(ctx), '해제사유': reason });
    audit(ctx, '마감 잠금 해제', ym, '버전 ' + c['버전'] + ' 해제 · 사유: ' + reason);
    return { ok: true };
  }

  // ── 서식 ─────────────────────────────

  /** 보수대장(연간): 확정된 달은 확정 사본. 지금 보는 달과 잠금을 풀어 둔 달은 초안으로 덧붙인다. */
  function ledgerHtml(ctx, ym, data) {
    data = data || load(ctx);
    var y = ym.slice(0, 4);
    var months = [];
    for (var i = 1; i <= 12; i++) {
      var x = y + '-' + Dates.pad(i);
      var snap = MonthClose.snapshotOf(x, data);
      if (snap) months.push({ ym: x, locked: true, rows: snap });
      else if (x === ym || closeRowOf(data, x)) months.push({ ym: x, locked: false, rows: MonthClose.payRows(build(ctx, x, data, true)) });
    }
    // 확정된 달의 보수대장은 확정할 때의 기관명으로 찍는다(임금명세서와 같게). 초안은 지금 설정.
    var settings = settingsMap(data);
    var c = closeRowOf(data, ym);
    if (MonthClose.rowLocked(c) && str(c['기관명'])) {
      var fixed = {};
      Object.keys(settings).forEach(function (k) { fixed[k] = settings[k]; });
      fixed['기관명'] = str(c['기관명']);
      settings = fixed;
    }
    return Docs.ledger(y, months, settings);
  }

  function doc(ctx, p) {
    var kind = str(p.kind);
    var ym = needYm(p.ym);
    var pid = str(p.pid);
    if (['17-1', '18', '20', '21', 'system'].indexOf(kind) < 0) fail('알 수 없는 서식이에요.');
    if (kind === '20') return ledgerHtml(ctx, ym);
    var m = build(ctx, ym, null, true);
    if (kind === '17-1') return Docs.worklog(m, pid);
    if (kind === '18') return Docs.leaveForms(m, pid);
    if (kind === '21') return Docs.payslip(m, pid);
    return Docs.systemSheet(m);
  }

  function systemTsv(ctx, p) {
    var m = build(ctx, p.ym, null, true);
    if (!m.locked) fail('전산시스템에는 확정한 값만 옮겨 적어요. 마감을 확정한 뒤에 복사해 주세요.');
    return MonthClose.systemTable(m);
  }

  // ── 서류 점검·평가 준비 ─────────────────────────────

  function inspection(ctx, p) {
    var data = load(ctx);
    var m = build(ctx, p.ym, data);
    var y = m.ym.slice(0, 4);
    var cur = today(ctx).slice(0, 7);
    var months = [];
    for (var i = 1; i <= 12; i++) {
      var x = y + '-' + Dates.pad(i);
      var c = closeRowOf(data, x);
      if (MonthClose.rowLocked(c)) {
        months.push({ ym: x, count: num(c['인원']), wage: num(c['임금합계']), locked: true, checks: checksOf(data, x) });
      } else if (x <= cur) {
        var mx = build(ctx, x, data, true);
        months.push({ ym: x, count: mx.rows.length, wage: mx.totals.wage, locked: false, ongoing: x === cur, checks: checksOf(data, x) });
      } else {
        months.push({ ym: x, count: 0, wage: 0, locked: false, checks: {} });
      }
    }
    return { month: Inspection.month(m, data), year: Inspection.year(y, months, settingsMap(data)) };
  }
  function checksOf(data, ym) {
    var o = {};
    data.checks.forEach(function (r) { if (str(r['연월']) === ym) o[str(r['항목'])] = { value: str(r['값']) }; });
    return o;
  }
  function checkSave(ctx, p) {
    var keys = Inspection.MANUAL.map(function (x) { return x.key; });
    if (keys.indexOf(str(p.key)) < 0) fail('알 수 없는 점검 항목이에요.');
    needYm(p.ym);
    var value = str(p.value).slice(0, 200);
    ctx.repo.append('점검', [{ '연월': str(p.ym), '항목': p.key, '값': value, '입력자': who(ctx), '입력시각': stamp(ctx) }]);
    audit(ctx, '점검 표시', p.ym + ' ' + p.key, value || '(지움)');
    return { ok: true };
  }

  // ── 참여자·배치기관·근무일정 ─────────────────────────────

  function people(ctx) {
    var data = {
      participants: ctx.repo.all('참여자'),
      sites: ctx.repo.all('배치기관'),
      schedules: ctx.repo.all('근무일정'),
      settings: ctx.repo.all('설정')
    };
    var sites = {};
    data.sites.forEach(function (s) { sites[str(s['배치기관ID'])] = str(s['이름']); });
    var sched = Schedule.index(data.schedules);
    var t = today(ctx);
    return {
      today: t,
      participants: data.participants.filter(function (p) { return str(p['상태']) !== '삭제'; }).map(function (p) {
        var o = strip(p);
        o['배치기관'] = sites[str(p['배치기관ID'])] || '';
        o['근무일정'] = Schedule.describe(sched[str(p['참여자ID'])], t);
        o['휴게점검'] = Schedule.restProblems(sched[str(p['참여자ID'])]);
        o['체크방식'] = Attendance.methodName(p['체크방식']);
        return o;
      }),
      sites: data.sites.map(siteOut), same: sameNames(data.participants),
      types: TYPES, methods: METHODS, rules: typeRules(data, t)
    };
  }
  /** 등록 화면에 보여 줄 유형별 기준(작년·올해·내년). 단가가 없는 해는 뺀다. */
  function typeRules(data, t) {
    var out = {};
    var y = +t.slice(0, 4);
    [y - 1, y, y + 1].forEach(function (year) {
      var one = {};
      Object.keys(Rates.LABELS).forEach(function (type) {
        try {
          var a = Rates.resolve(year, type, 1, data.settings);
          var d = Rates.resolve(year, type, 12, data.settings);
          one[type] = {
            hourly: a.hourly, monthly: a.monthly, december: d.monthly, weekly: a.weekly, weeklyDecember: d.weekly,
            capHours: a.capHours, weeklyMax: a.weeklyMax, leave: !!Rates.DAY_HOURS[type]
          };
        } catch (e) { /* 단가가 없는 유형만 제외한다. */ }
      });
      if (Object.keys(one).length) out[year] = one;
    });
    return out;
  }
  /** 근무일정 한 줄을 만든다. 형식이 틀리면 막는다. */
  function scheduleRow(ctx, pid, from, days, memo) {
    var row = { '참여자ID': pid, '적용시작일': from, '메모': str(memo).slice(0, 300), '입력자': who(ctx), '입력시각': stamp(ctx) };
    var any = false;
    Schedule.COLS.forEach(function (c) {
      var v = str((days || {})[c]);
      try { if (Schedule.parseCell(v)) any = true; } catch (e) { fail(c + '요일: ' + e.message); }
      row[c] = v;
    });
    if (!any) fail('근무하는 요일을 하나 이상 넣어 주세요.');
    return row;
  }
  function scheduleText(row) {
    return Schedule.COLS.slice(1).concat('일').map(function (c) { return row[c] ? c + ' ' + row[c] : ''; }).filter(Boolean).join(', ');
  }
  /** 등록할 때 넣은 근무일정이 사업유형 기준과 맞는지. 맞으면 빈 글자, 아니면 이유. */
  function scheduleFit(type, from, row, settings) {
    var rate;
    try {
      rate = Rates.resolve(+from.slice(0, 4), type, +from.slice(5, 7), settings);
    } catch (e) {
      return e.message + ' 근무 시간은 나중에 넣을 수도 있어요.';
    }
    var w = Schedule.rowHours(Schedule.index([row])[str(row['참여자ID'])][0]);
    var name = (+from.slice(5, 7) === 12 && !rate.hourlyOnly ? '12월 ' : '') + Rates.label(type);
    if (rate.weeklyMax && w > rate.weeklyMax + 0.001) {
      return name + ' 기준은 주 ' + rate.weeklyMax + '시간 이내예요. 넣은 근무 시간은 주 ' + w + '시간이에요. 요일이나 시각을 줄여 주세요.';
    }
    if (rate.weekly !== null && Math.abs(w - rate.weekly) > 0.01) {
      return name + ' 기준은 주 ' + rate.weekly + '시간이에요. 넣은 근무 시간은 주 ' + w + '시간이에요. 요일이나 시각을 고쳐 주세요.';
    }
    return '';
  }

  function cleanPersonFields(data, f, id) {
    var clean = {};
    PERSON_FIELDS.forEach(function (k) { if (f[k] !== undefined) clean[k] = str(f[k]).slice(0, 300); });
    if (clean['이름'] !== undefined && !clean['이름']) fail('이름을 넣어 주세요.');
    ['생년월일', '참여시작일', '참여종료일'].forEach(function (k) {
      if (clean[k] && !Dates.isYmd(clean[k])) fail(k + '은 2027-03-02 처럼 넣어 주세요.');
    });
    if (clean['참여시작일'] !== undefined && !clean['참여시작일']) fail('참여시작일을 넣어 주세요.');
    if (clean['사업유형'] !== undefined && TYPES.indexOf(clean['사업유형']) < 0) {
      if (!id || clean['사업유형'] !== '특화형' || str(findPerson(data, str(id))['사업유형']) !== '특화형') {
        fail('사업유형을 골라 주세요. 전일제, 시간제, 복지일자리 중에서 선택할 수 있어요.');
      }
    }
    if (clean['체크방식'] !== undefined && METHODS.indexOf(clean['체크방식']) < 0) fail('출퇴근 확인 방식을 골라 주세요.');
    if (clean['상태'] !== undefined && STATES.indexOf(clean['상태']) < 0) fail('상태는 참여중·종료 중에서 골라 주세요.');
    // 종료일 없이 '종료'로만 바꾸면 그 뒤 달에도 임금이 그대로 계산된다(종이 일지 참여자는 확인 필요도 뜨지 않는다)
    var cur = id ? data.participants.filter(function (x) { return str(x['참여자ID']) === str(id); })[0] : null;
    var nextState = clean['상태'] !== undefined ? clean['상태'] : (cur ? str(cur['상태']) : '');
    var nextEnd = clean['참여종료일'] !== undefined ? clean['참여종료일'] : (cur ? str(Dates.normalize(cur['참여종료일'])) : '');
    if (nextState === '종료' && !nextEnd && (clean['상태'] !== undefined || clean['참여종료일'] !== undefined)) fail('종료로 바꾸려면 참여종료일을 넣어 주세요. 종료일이 없으면 그 뒤에도 임금이 계산돼요.');
    if (clean['배치기관ID'] && !data.sites.some(function (s) { return str(s['배치기관ID']) === clean['배치기관ID']; })) fail('배치기관을 골라 주세요.');
    if (clean['휴대폰'] && !/^01[016789][- ]?\d{3,4}[- ]?\d{4}$/.test(clean['휴대폰'])) fail('휴대폰 번호를 확인해 주세요.');
    return clean;
  }

  function nextPersonNumber(data) {
    return data.participants.reduce(function (max, row) {
      return Math.max(max, Number(str(row['참여자ID']).replace(/\D/g, '')));
    }, 0) + 1;
  }

  function newPersonRow(clean, number, at) {
    return Object.assign({
      '참여자ID': 'P' + String(number).padStart(3, '0'),
      '체크방식': '배치기관', '상태': '참여중', '생성시각': at, '수정시각': at
    }, clean);
  }

  function personSave(ctx, p) {
    var data = load(ctx);
    var clean = cleanPersonFields(data, p.fields || {}, p.id);
    var at = stamp(ctx);
    if (!p.id) {
      if (!clean['이름'] || !clean['참여시작일'] || !clean['사업유형']) fail('이름, 사업유형, 참여시작일은 꼭 넣어 주세요.');
      if (clean['참여종료일'] && clean['참여종료일'] < clean['참여시작일']) fail('참여종료일이 시작일보다 앞이에요.');
      if (clean['상태'] === '삭제') fail('새로 등록하면서 삭제할 수는 없어요.');
      var row = newPersonRow(clean, nextPersonNumber(data), at);
      var id = row['참여자ID'];
      var next = withRows(data, 'participants', data.participants.concat([row]));
      // 등록하면서 근무 시간(참여조건합의서)도 함께 넣는다. 참여시작일부터 적용한다.
      var sRow = null;
      if (p.schedule) {
        sRow = scheduleRow(ctx, id, clean['참여시작일'], p.schedule.days, '참여조건합의서(등록할 때 입력)');
        var misfit = scheduleFit(clean['사업유형'], clean['참여시작일'], sRow, data.settings);
        if (misfit) fail(misfit);
        next = withRows(next, 'schedules', data.schedules.concat([sRow]));
      }
      // 이미 확정된 달에 새 사람이 끼어들지 않게
      guardLocked(ctx, data, next, null, '참여시작일이 확정된 달에 걸리면 그 달 명단이 달라져요.', id);
      ctx.repo.append('참여자', [row]);
      if (sRow) ctx.repo.append('근무일정', [sRow]);
      audit(ctx, '참여자 등록', id + ' ' + clean['이름'], Rates.label(clean['사업유형']) + ' · ' + clean['참여시작일'] + ' 시작' +
        (sRow ? ' · 근무 ' + scheduleText(sRow) : ' · 근무일정은 아직 없음'));
      return { id: id, schedule: !!sRow };
    }
    var cur = findPerson(data, str(p.id));
    var start = clean['참여시작일'] !== undefined ? clean['참여시작일'] : Dates.normalize(cur['참여시작일']);
    var end = clean['참여종료일'] !== undefined ? clean['참여종료일'] : Dates.normalize(cur['참여종료일']);
    if (Dates.isYmd(end) && end < start) fail('참여종료일이 시작일보다 앞이에요.');
    if (clean['상태'] === '삭제' && str(cur['상태']) !== '삭제') {
      needAdmin(ctx);
      var confirmed = {};
      data.closes.forEach(function (c) { confirmed[str(c['연월']) + '|' + str(c['버전'])] = 1; });
      if (data.payrollRows.some(function (r) { return str(r['참여자ID']) === str(p.id) && confirmed[str(r['연월']) + '|' + str(r['버전'])]; })) {
        fail('확정한 적이 있는 달에 기록이 있는 참여자는 지울 수 없어요. 참여종료일을 넣고 상태를 종료로 바꿔 주세요.');
      }
    }
    var diff = Object.keys(clean).filter(function (k) {
      if (k === '체크방식') return Attendance.methodName(cur[k]) !== clean[k]; // 빈칸·옛 값은 배치기관과 같다
      return str(Dates.normalize(cur[k])) !== clean[k];
    });
    if (!diff.length) return { id: p.id, changed: 0 };
    var patch = {};
    diff.forEach(function (k) { patch[k] = clean[k]; });
    var methodNote = '';
    if (patch['체크방식'] !== undefined) {
      // 확인 방식은 바꾼 날부터 적용한다. 그 전 날짜는 예전 방식으로 본다(확정된 달이 바뀌지 않게).
      var mf = str(p.methodFrom) || today(ctx);
      if (!Dates.isYmd(mf)) fail('확인 방식을 바꾸는 날짜를 확인해 주세요.');
      var hist = Attendance.methodHistory(cur);
      if (mf > start) {
        var until = Dates.add(mf, -1);
        if (hist.length && until <= hist[hist.length - 1].until) fail('확인 방식은 ' + hist[hist.length - 1].until + ' 뒤의 날짜부터 바꿀 수 있어요.');
        hist.push({ method: Attendance.methodName(cur['체크방식']), until: until });
        patch['체크방식이력'] = hist.map(function (x) { return x.method + '~' + x.until; }).join(';');
        methodNote = ' (' + mf + '부터)';
      } else {
        patch['체크방식이력'] = '';
      }
    }
    var siteNote = '';
    if (patch['배치기관ID'] !== undefined && str(cur['배치기관ID'])) {
      // 배치기관은 옮긴 날부터 바뀐다. 그 전 날짜의 기록·제출·서류는 예전 기관 것으로 남는다.
      var sf = str(p.siteFrom) || today(ctx);
      if (!Dates.isYmd(sf)) fail('배치기관을 옮기는 날짜를 확인해 주세요.');
      var sh = Attendance.siteHistory(cur);
      // 옮기는 날부터의 기록은 새 기관 것이 된다. 이미 확정했거나 옛 기관이 제출한 달의 기록이 다른 기관으로 넘어가지 않게 막는다.
      var oldSite = str(cur['배치기관ID']);
      var mv = (sf > start ? sf : start).slice(0, 7), mvEnd = today(ctx).slice(0, 7);
      for (; mv <= mvEnd; mv = Dates.ymAdd(mv, 1)) {
        if (isLocked(data, mv)) fail(monthName(mv) + '은 마감이 확정된 달이라, 그 달 안의 날짜부터 배치기관을 옮길 수 없어요. 확정한 달 다음 날짜부터 옮겨 주세요.');
        if (isSubmitted(data, mv, oldSite)) fail(monthName(mv) + ' 체크는 지금 배치기관이 이미 제출했어요. 그 달 안의 날짜부터 옮기려면 “배치기관 제출”에서 제출을 먼저 되돌려 주세요.');
      }
      if (sf <= start && sh.length) fail('이미 배치기관을 옮긴 적이 있어요. ' + Dates.add(sh[sh.length - 1].until, 1) + ' 뒤의 날짜부터 옮길 수 있어요.');
      if (sf > start) {
        var sUntil = Dates.add(sf, -1);
        if (sh.length && sUntil <= sh[sh.length - 1].until) fail('배치기관은 ' + Dates.add(sh[sh.length - 1].until, 1) + ' 뒤의 날짜부터 옮길 수 있어요.');
        sh.push({ site: str(cur['배치기관ID']), until: sUntil });
        patch['배치기관이력'] = sh.map(function (x) { return x.site + '~' + x.until; }).join(';');
        siteNote = ' (' + sf + '부터)';
      } else {
        patch['배치기관이력'] = '';
      }
    }
    patch['수정시각'] = at;
    guardLocked(ctx, data, withRows(data, 'participants', replaced(data.participants, cur, patch)), null,
      patch['사업유형'] !== undefined ? '사업유형이 바뀐 참여자는 기존 참여를 종료(참여종료일)하고 새 참여자로 등록해 주세요.' : '', str(p.id));
    ctx.repo.update('참여자', cur._row, patch);
    audit(ctx, '참여자 수정', p.id + ' ' + str(cur['이름']), diff.map(function (k) {
      return k === '휴대폰' ? '휴대폰 변경' : k + ': ' + (str(Dates.normalize(cur[k])) || '(빈칸)') + ' → ' + (clean[k] || '(빈칸)') + (k === '체크방식' ? methodNote : '') + (k === '배치기관ID' ? siteNote : '');
    }).join(' · '));
    return { id: p.id, changed: diff.length };
  }

  var IMPORT_FIELDS = ['이름', '생년월일', '사업유형', '참여시작일', '참여종료일', '체크방식', '배치기관ID', '주요업무', '휴대폰'];
  var IMPORT_REQUIRED = ['이름', '사업유형', '참여시작일', '체크방식'];

  // Excel은 탭 또는 줄바꿈이 들어간 셀을 큰따옴표로 감싼다.
  function excelRows(text) {
    if (typeof text !== 'string' || !text.trim()) fail('엑셀에서 제목 행과 명단을 복사해 붙여 넣어 주세요.');
    if (text.length > 120000) fail('붙여 넣은 내용이 너무 길어요. 명단을 나눠 주세요.');
    var rows = [], row = [], value = '', quoted = false, closed = false;
    var input = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    for (var i = 0; i < input.length; i++) {
      var c = input[i];
      if (quoted) {
        if (c !== '"') value += c;
        else if (input[i + 1] === '"') { value += '"'; i++; }
        else { quoted = false; closed = true; }
      } else if (c === '\t' || c === '\n') {
        row.push(str(value));
        value = ''; closed = false;
        if (c === '\n') { rows.push(row); row = []; }
      } else if (c === '"' && !value && !closed) quoted = true;
      else if (closed) fail('큰따옴표가 닫힌 뒤에 문자가 있어요. 엑셀 표에서 다시 복사해 주세요.');
      else value += c;
    }
    if (quoted) fail('큰따옴표가 닫히지 않은 셀이 있어요. 엑셀 표에서 다시 복사해 주세요.');
    row.push(str(value));
    rows.push(row);
    return rows;
  }

  function personImportPlan(ctx, text) {
    var data = {
      participants: ctx.repo.all('참여자'),
      sites: ctx.repo.all('배치기관'),
      closes: ctx.repo.all('마감')
    };
    var rows = excelRows(text);
    var headers = rows.shift();
    var badHeaders = headers.filter(function (h, i) { return IMPORT_FIELDS.indexOf(h) < 0 || headers.indexOf(h) !== i; });
    if (badHeaders.length || IMPORT_REQUIRED.some(function (k) { return headers.indexOf(k) < 0; })) {
      fail('머리글이 양식과 달라요. 빈 열 없이 첫 줄의 열 제목부터 복사해 주세요.');
    }

    var locked = MonthClose.lockedMonths(data.closes);
    var nameKey = function (name) { return str(name).normalize('NFC').replace(/\s+/g, '').toLowerCase(); };
    var candidates = Object.create(null);
    data.participants.forEach(function (p) {
      if (str(p['상태']) === '삭제') return;
      var key = nameKey(p['이름']);
      (candidates[key] || (candidates[key] = [])).push({ fields: p, label: str(p['참여자ID']) });
    });

    var entries = [];
    rows.forEach(function (cells, i) {
      if (!cells.some(Boolean)) return;
      if (entries.length >= 100) fail('한 번에 100명까지 등록할 수 있어요. 명단을 나눠 주세요.');
      var fields = {};
      headers.forEach(function (h, j) { fields[h] = cells[j] || ''; });
      var result = { line: i + 2, name: fields['이름'], type: fields['사업유형'], start: fields['참여시작일'], site: fields['배치기관ID'] || '', errors: [], warnings: [] };
      var entry = { fields: fields, result: result, label: result.line + '행' };
      entries.push(entry);
      if (cells.slice(headers.length).some(Boolean)) result.errors.push('머리글보다 값이 많은 행이에요.');
      if (cells.some(function (v) { return v.length > 300; })) result.errors.push('한 셀은 300자까지 입력해 주세요.');
      var missing = IMPORT_REQUIRED.filter(function (k) { return !fields[k]; });
      if (missing.length) result.errors.push('필수값 누락 · ' + missing.join(', '));
      if (fields['사업유형'] === '복지일자리') fields['사업유형'] = '복지';
      if (fields['체크방식'] === '배치기관 체크') fields['체크방식'] = '배치기관';
      if (fields['체크방식'] === '종이 근무상황일지') fields['체크방식'] = '수기';
      ['생년월일', '참여시작일', '참여종료일'].forEach(function (k) {
        if (fields[k]) fields[k] = Dates.normalize(fields[k]);
      });
      result.start = fields['참여시작일'];
      if (fields['체크방식'] === '배치기관' && !fields['배치기관ID']) result.errors.push('배치기관 체크 방식은 배치기관ID가 필요해요.');
      if (Dates.isYmd(fields['생년월일']) && Dates.isYmd(fields['참여시작일']) && fields['생년월일'] > fields['참여시작일']) {
        result.errors.push('생년월일이 참여시작일보다 뒤에 있어요.');
      }
      if (Dates.isYmd(fields['참여종료일']) && Dates.isYmd(fields['참여시작일']) && fields['참여시작일'] > fields['참여종료일']) result.errors.push('참여종료일이 시작일보다 앞이에요.');
      if (Dates.isYmd(fields['참여시작일']) && locked.some(function (ym) {
        return fields['참여시작일'] <= Dates.monthLast(ym) && (!fields['참여종료일'] || fields['참여종료일'] >= Dates.monthFirst(ym));
      })) result.errors.push('참여 기간에 이미 확정된 달이 있어요.');
      // 한 행의 오류를 한 번에 안내하고, 개별 등록과 같은 규칙을 적용한다.
      entry.fields = {};
      headers.forEach(function (k) {
        if (!fields[k]) return;
        var field = {};
        field[k] = fields[k];
        try { Object.assign(entry.fields, cleanPersonFields(data, field, '')); } catch (e) {
          if (!e.userFacing) throw e;
          result.errors.push(e.message);
        }
      });
      if (result.errors.length) return;

      var key = nameKey(fields['이름']);
      var existing = candidates[key] || (candidates[key] = []);
      existing.forEach(function (other) {
        var p = other.fields;
        var start = Dates.normalize(p['참여시작일']), end = Dates.normalize(p['참여종료일']);
        if (Dates.isYmd(end) && end < fields['참여시작일'] ||
            Dates.isYmd(start) && fields['참여종료일'] && fields['참여종료일'] < start) return;
        var birth = Dates.normalize(p['생년월일']);
        if (fields['생년월일'] && Dates.isYmd(birth)) {
          if (birth !== fields['생년월일']) return;
          result.errors.push('중복 · 이름과 생년월일이 같고 참여 기간이 겹쳐요 (' + other.label + ').');
          if (other.result) other.result.errors.push('중복 · 이름과 생년월일이 같고 참여 기간이 겹쳐요 (' + entry.label + ').');
        } else {
          result.warnings.push('중복 의심 · 같은 이름이 있고 생년월일로 구분할 수 없어요 (' + other.label + ').');
          if (other.result) other.result.warnings.push('중복 의심 · 같은 이름이 있어요 (' + entry.label + ').');
        }
      });
      existing.push(entry);
    });
    if (!entries.length) fail('등록할 참여자 행이 없어요.');
    return { data: data, entries: entries };
  }

  function personImport(ctx, p, save) {
    var plan = personImportPlan(ctx, p.text);
    var rows = plan.entries.map(function (entry) { return entry.result; });
    var errors = rows.filter(function (row) { return row.errors.length; }).length;
    var warnings = rows.filter(function (row) { return row.warnings.length; }).length;
    var review = JSON.stringify(rows);
    var report = { rows: rows, errors: errors, warnings: warnings, saved: 0 };
    if (!save || errors || (warnings && p.review !== review)) return report;

    var number = nextPersonNumber(plan.data), at = stamp(ctx);
    var participants = plan.entries.map(function (entry, i) { return newPersonRow(entry.fields, number + i, at); });
    ctx.repo.append('참여자', participants);
    try {
      audit(ctx, '엑셀 참여자 일괄 등록', participants[0]['참여자ID'] + ' ~ ' + participants[participants.length - 1]['참여자ID'], participants.length + '명');
    } catch (e) {
      report.notice = '명단은 등록됐지만 변경 기록을 남기지 못했어요.';
    }
    report.saved = participants.length;
    return report;
  }

  function scheduleAdd(ctx, p) {
    var data = load(ctx);
    var person = findPerson(data, str(p.pid));
    var from = str(p.from);
    if (!Dates.isYmd(from)) fail('적용 시작일을 넣어 주세요.');
    var row = scheduleRow(ctx, str(p.pid), from, p.days, p.memo);
    // 확정된 달의 일정·기록이 바뀌면 막는다. 적용 시작일보다 앞선 달도 본다 —
    // 첫 일정보다 앞선 날은 첫 일정을 쓰므로, 더 이른 일정을 넣으면 앞 달이 바뀔 수 있다.
    guardLocked(ctx, data, withRows(data, 'schedules', data.schedules.concat([row])), null,
      '적용 시작일을 확정되지 않은 달로 잡아 주세요. 근무시간이 같아도 시작·끝 시각이 바뀌면 확정된 달의 지각·조퇴가 달라져요.', str(p.pid));
    ctx.repo.append('근무일정', [row]);
    audit(ctx, '근무일정 등록', str(p.pid) + ' ' + str(person['이름']), from + '부터 · ' + scheduleText(row));
    return { ok: true };
  }

  function siteSave(ctx, p) {
    var data = {
      sites: ctx.repo.all('배치기관')
    };
    var f = p.fields || {};
    var name = str(f['이름']).slice(0, 100);
    if (!name) fail('배치기관 이름을 넣어 주세요.');
    var state = str(f['상태']) || '사용';
    if (['사용', '중지'].indexOf(state) < 0) fail('상태는 사용·중지 중에서 골라 주세요.');
    var clean = { '이름': name, '담당자': str(f['담당자']).slice(0, 50), '담당자메일': str(f['담당자메일']).slice(0, 100), '담당자전화': str(f['담당자전화']).slice(0, 30), '상태': state };
    if (clean['담당자메일'] && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean['담당자메일'])) fail('메일 주소를 확인해 주세요.');
    var at = stamp(ctx);
    if (!p.id) {
      var max = 0;
      data.sites.forEach(function (x) { var n = Number(String(x['배치기관ID']).replace(/\D/g, '')); if (n > max) max = n; });
      var id = 'S' + ('00' + (max + 1)).slice(-3);
      clean['배치기관ID'] = id; clean['생성시각'] = at; clean['수정시각'] = at;
      ctx.repo.append('배치기관', [clean]);
      audit(ctx, '배치기관 등록', id + ' ' + name, [clean['담당자'], clean['담당자메일'], clean['담당자전화']].filter(Boolean).join(' · '));
      return { id: id };
    }
    var cur = data.sites.filter(function (s) { return str(s['배치기관ID']) === str(p.id); })[0];
    if (!cur) fail('배치기관을 찾을 수 없어요.');
    var diff = Object.keys(clean).filter(function (k) { return str(cur[k]) !== clean[k]; });
    if (!diff.length) return { id: p.id, changed: 0 };
    var patch = { '수정시각': at };
    diff.forEach(function (k) { patch[k] = clean[k]; });
    ctx.repo.update('배치기관', cur._row, patch);
    audit(ctx, '배치기관 수정', p.id + ' ' + str(cur['이름']), diff.map(function (k) { return k + ': ' + (str(cur[k]) || '(빈칸)') + ' → ' + (clean[k] || '(빈칸)'); }).join(' · '));
    return { id: p.id, changed: diff.length };
  }

  // ── 배치기관: 접속 링크 · 알린 근태 · 증빙서류 · 월 제출 ─────────────────────────────

  function siteOut(s) {
    var o = strip(s);
    var fails = num(s['접속실패']);
    var has = !!str(s['접속키해시']);
    o.access = { has: has, issued: str(s['접속발급시각']), locked: has && fails >= SiteService.MAX_FAIL, fails: fails, last: str(s['마지막접속']) };
    delete o['접속발급시각']; delete o['접속실패']; delete o['마지막접속'];
    return o;
  }
  function findSite(data, id) {
    var cur = data.sites.filter(function (s) { return str(s['배치기관ID']) === str(id); })[0];
    if (!cur) fail('배치기관을 찾을 수 없어요.');
    return cur;
  }
  /**
   * 배치기관 화면에 들어오는 링크와 확인번호를 만든다(issue) / 끊는다(revoke).
   * 링크와 확인번호는 만든 그때 한 번만 보여 주고, 시트에는 알아보는 값(해시)만 남긴다. 다시 만들면 앞의 것은 못 쓴다.
   */
  function siteAccess(ctx, p) {
    var data = {
      sites: ctx.repo.all('배치기관')
    };
    var cur = findSite(data, p.id);
    var at = stamp(ctx);
    if (str(p.mode) === 'unlock') {
      // 확인번호를 5번 틀려 잠긴 것만 푼다(링크와 확인번호는 그대로). 누가 잠갔는지 모를 때는 링크를 새로 만든다.
      if (!str(cur['접속키해시'])) fail('이 기관은 링크가 없어요.');
      if (!num(cur['접속실패'])) return { ok: true, changed: 0 };
      ctx.repo.update('배치기관', cur._row, { '접속실패': 0, '수정시각': at });
      audit(ctx, '배치기관 잠금 풀기', str(cur['배치기관ID']) + ' ' + str(cur['이름']), '확인번호 틀린 횟수 ' + num(cur['접속실패']) + '번 → 0');
      return { ok: true, changed: 1 };
    }
    if (str(p.mode) === 'revoke') {
      if (!str(cur['접속키해시'])) return { ok: true, changed: 0 };
      ctx.repo.update('배치기관', cur._row, { '접속키해시': '', '확인번호해시': '', '접속실패': 0, '수정시각': at });
      audit(ctx, '배치기관 링크 끊기', str(cur['배치기관ID']) + ' ' + str(cur['이름']), '이 기관의 링크와 확인번호를 더 쓸 수 없게 함');
      return { ok: true, changed: 1 };
    }
    if (typeof ctx.hash !== 'function') fail('이 환경에서는 링크를 만들 수 없어요.');
    if (str(cur['상태']) === '중지') fail('사용을 중지한 배치기관이에요. 상태를 사용으로 바꾼 뒤 만들어 주세요.');
    if (!str(cur['담당자'])) fail('배치기관 담당자 이름을 먼저 넣어 주세요. 체크와 제출에 이 이름이 남아요.');
    var key = '';
    for (var i = 0; i < 5; i++) key += ctx.randomId();
    key = key.toLowerCase().replace(/[^0-9a-f]/g, '0').slice(0, 40);
    var pin = ('000000' + (parseInt(ctx.randomId(), 16) % 1000000)).slice(-6);
    var id = str(cur['배치기관ID']);
    ctx.repo.update('배치기관', cur._row, {
      '접속키해시': SiteService.keyHash(ctx, key), '확인번호해시': SiteService.pinHash(ctx, key, pin),
      '접속발급시각': at, '접속실패': 0, '마지막접속': '', '수정시각': at
    });
    audit(ctx, '배치기관 링크 만들기', id + ' ' + str(cur['이름']), '담당자 ' + str(cur['담당자']) + (str(cur['접속키해시']) ? ' · 앞서 만든 링크는 더 쓸 수 없음' : ''));
    return { key: key, pin: pin, name: str(cur['이름']), person: str(cur['담당자']) };
  }

  function spans(row, first, last) {
    var a = Dates.normalize(row['시작일']);
    var b = Dates.normalize(row['종료일']) || a;
    return Dates.isYmd(a) && Dates.isYmd(b) && a <= last && b >= first;
  }
  /** 배치기관이 알렸고 수행기관이 아직 처리하지 않은 근태. first·last 를 주면 그 기간에 걸친 것만 */
  function pendingNotices(data, first, last) {
    return (data.notices || []).filter(function (n) { return str(n['상태']) === '제출' && (!first || spans(n, first, last)); });
  }
  function inboxCount(data) {
    return { notices: pendingNotices(data).length, files: (data.evidence || []).filter(function (e) { return str(e['상태']) === '제출'; }).length };
  }
  /** 월제출: 같은 연월·기관은 마지막 줄이 현재 상태 */
  function submitRow(data, ym, siteId) {
    var hit = null;
    (data.submits || []).forEach(function (r) { if (str(r['연월']) === ym && str(r['배치기관ID']) === siteId) hit = r; });
    return hit;
  }
  function isSubmitted(data, ym, siteId) { var r = submitRow(data, ym, siteId); return !!r && !str(r['되돌린시각']); }
  /** 그 달에 참여자가 있는 배치기관마다: 인원, 체크가 빠진 날, 제출했는지 */
  function siteStates(data, m) {
    var by = {};
    m.rows.forEach(function (r) {
      var x = by[r.siteId] = by[r.siteId] || { id: r.siteId, name: r.siteName || '(배치기관 없음)', people: 0, checking: 0, missing: 0 };
      x.people++;
      if (r.method !== '수기') x.checking++;
      x.missing += r.flags.filter(function (f) { return f.code === 'NO_RECORD' || f.code === 'NO_OUT' || f.code === 'NO_IN'; }).length;
    });
    var smap = {};
    data.sites.forEach(function (s) { smap[str(s['배치기관ID'])] = s; });
    return Object.keys(by).sort().map(function (id) {
      var x = by[id];
      var s = smap[id] || {};
      var row = submitRow(data, m.ym, id);
      x.person = str(s['담당자']);
      x.link = !!str(s['접속키해시']);
      x.submitted = !!row && !str(row['되돌린시각']);
      x.at = x.submitted ? str(row['제출시각']) : '';
      x.by = x.submitted ? str(row['제출자']) : '';
      x.returned = row && str(row['되돌린시각']) ? { at: str(row['되돌린시각']), by: str(row['되돌린이']), reason: str(row['되돌린사유']) } : null;
      x.pending = pendingNotices(data, m.first, m.last).filter(function (n) { return str(n['배치기관ID']) === id; }).length;
      return x;
    });
  }

  function noticeOut(n, data, punchMap) {
    var p = data.participants.filter(function (x) { return str(x['참여자ID']) === str(n['참여자ID']); })[0] || {};
    var s = data.sites.filter(function (x) { return str(x['배치기관ID']) === str(n['배치기관ID']); })[0] || {};
    var a = Dates.normalize(n['시작일']);
    var b = Dates.normalize(n['종료일']) || a;
    var id = str(n['제출ID']);
    return {
      id: id, siteId: str(n['배치기관ID']), siteName: str(s['이름']), pid: str(n['참여자ID']), name: str(p['이름']), type: str(p['사업유형']),
      kind: str(n['종류']), from: a, to: b, label: Dates.label(a) + (b !== a ? ' – ' + Dates.label(b) : ''), minutes: num(n['분']), reason: str(n['사유']),
      by: str(n['제출자']), at: str(n['제출시각']), state: str(n['상태']), memo: str(n['처리메모']), doneBy: str(n['처리자']), doneAt: str(n['처리시각']), entryId: str(n['입력ID']),
      files: (data.evidence || []).filter(function (e) { return str(e['연결']) === id && str(e['상태']) !== '취소'; }).map(Evidence.fileOut),
      punch: punchOf(punchMap, str(n['참여자ID']), a, b)
    };
  }
  /** 알린 날(하루일 때) 배치기관이 체크한 출퇴근 시각 — 반영하기 전에 기록과 맞는지 보게 */
  function punchOf(punchMap, pid, a, b) {
    if (!punchMap || a !== b) return null;
    var g = punchMap[pid + '|' + a];
    if (!g || !(g.ins.length || g.outs.length)) return null;
    return { in: g.ins.length ? str(g.ins[0]['시각']) : '', out: g.outs.length ? str(g.outs[g.outs.length - 1]['시각']) : '' };
  }

  /** “배치기관 제출” 화면: 처리할 근태 알림, 기관별 월 제출, 이 달에 받을 서류 */
  function inboxView(ctx, p) {
    var data = load(ctx);
    var m = build(ctx, p.ym, data, true);
    var pmap = Attendance.groupPunches(data.punches);
    var notices = (data.notices || []).filter(function (n) { return str(n['상태']) === '제출' || (str(n['상태']) !== '취소' && spans(n, m.first, m.last)); })
      .map(function (n) { return noticeOut(n, data, pmap); })
      .sort(function (x, y) {
        if ((x.state === '제출') !== (y.state === '제출')) return x.state === '제출' ? -1 : 1;
        return x.at < y.at ? 1 : x.at > y.at ? -1 : 0;
      });
    // 다른 달에 확인을 기다리는 서류(그 달로 바로 갈 수 있게)
    var other = {};
    (data.evidence || []).forEach(function (e) { var y = str(e['연월']); if (str(e['상태']) === '제출' && y !== m.ym) other[y] = (other[y] || 0) + 1; });
    return {
      ym: m.ym, first: m.first, last: m.last, today: today(ctx), locked: m.locked,
      more: Object.keys(other).sort().map(function (y) { return { ym: y, files: other[y] }; }),
      waiting: (data.evidence || []).filter(function (e) { return str(e['연월']) === m.ym && str(e['상태']) === '제출'; }).length, // 이 달에 열어 보고 확인할 파일
      notices: notices, sites: siteStates(data, m), docs: Evidence.checklist(m, data), count: inboxCount(data),
      kinds: Attendance.DAY_TYPES.concat(Attendance.MIN_TYPES, [Attendance.OFF_TYPE]).filter(function (k) { return k !== '근무'; }),
      docKinds: Evidence.KINDS.map(function (k) { return [k, Evidence.LABEL[k]]; }),
      files: !!ctx.files
    };
  }

  function findNotice(data, id) {
    var n = (data.notices || []).filter(function (x) { return str(x['제출ID']) === str(id); })[0];
    if (!n) fail('알림을 찾을 수 없어요.');
    return n;
  }
  /** 결근 → 결근으로, 병가 → 병가로 */
  function ro(word) {
    var c = word.charCodeAt(word.length - 1) - 0xAC00;
    if (!(c >= 0 && c <= 11171)) return word + '(으)로';
    return word + (c % 28 === 0 || c % 28 === 8 ? '로' : '으로');
  }
  /** 배치기관이 알린 근태를 근태 입력으로 반영한다. 수행기관이 종류·분·사유를 고쳐서 반영할 수 있다. */
  function noticeApprove(ctx, p) {
    var data = load(ctx);
    var n = findNotice(data, p.id);
    if (str(n['상태']) !== '제출') fail('이미 처리한 알림이에요(' + str(n['상태']) + ').');
    var id = str(n['제출ID']);
    var kind = str(p.kind) || str(n['종류']);
    var files = (data.evidence || []).filter(function (e) { return str(e['연결']) === id && str(e['상태']) !== '취소'; }).length;
    var a = Dates.normalize(n['시작일']);
    var res = entryAdd(ctx, {
      pid: str(n['참여자ID']), kind: kind, from: a, to: Dates.normalize(n['종료일']) || a,
      minutes: Attendance.MIN_TYPES.indexOf(kind) < 0 ? '' : p.minutes !== undefined && str(p.minutes) !== '' ? p.minutes : n['분'],
      reason: str(p.reason) || str(n['사유']),
      basis: '배치기관 알림 ' + id + ' · ' + str(n['제출자']).replace(/^배치기관 /, '') + ' · ' + str(n['제출시각']).slice(0, 16) + (files ? ' · 서류 ' + files + '건' : '')
    });
    var memo = str(p.memo).slice(0, 300) || (kind !== str(n['종류']) ? ro(str(n['종류'])) + ' 알렸고 ' + ro(kind) + ' 반영' : '');
    ctx.repo.update('근태제출', n._row, { '상태': '반영', '처리자': who(ctx), '처리시각': stamp(ctx), '처리메모': memo, '입력ID': res.id });
    audit(ctx, '배치기관 알림 반영', id + ' ' + str(n['참여자ID']) + ' ' + a, kind + ' · 근태 입력 ' + res.id + (memo ? ' · ' + memo : ''));
    return { id: id, entryId: res.id };
  }
  function noticeReject(ctx, p) {
    var data = load(ctx);
    var n = findNotice(data, p.id);
    if (str(n['상태']) !== '제출') fail('이미 처리한 알림이에요(' + str(n['상태']) + ').');
    var memo = str(p.memo).slice(0, 300);
    if (memo.length < 2) fail('돌려보내는 까닭을 적어 주세요. 배치기관 화면에 그대로 보여요.');
    ctx.repo.update('근태제출', n._row, { '상태': '반려', '처리자': who(ctx), '처리시각': stamp(ctx), '처리메모': memo });
    audit(ctx, '배치기관 알림 돌려보냄', str(n['제출ID']) + ' ' + str(n['참여자ID']) + ' ' + Dates.normalize(n['시작일']), str(n['종류']) + ' · 까닭: ' + memo);
    return { ok: true };
  }

  function findFile(data, id) {
    var e = (data.evidence || []).filter(function (x) { return str(x['서류ID']) === str(id); })[0];
    if (!e) fail('서류를 찾을 수 없어요.');
    return e;
  }
  /** 서류가 무엇에 붙는지(연결)가 그 참여자의 것인지 확인한다. siteId 를 주면 그 기관이 알린 것만. */
  function linkCheck(data, pid, link, siteId) {
    link = str(link);
    if (!link) return '';
    if (/^\d{4}-\d{2}-\d{2} (지각|조퇴)$/.test(link)) return link;
    if (/^Q/.test(link) && (data.notices || []).some(function (n) { return str(n['제출ID']) === link && str(n['참여자ID']) === pid && (!siteId || str(n['배치기관ID']) === siteId); })) return link;
    if (/^E/.test(link) && data.entries.some(function (e) { return str(e['입력ID']) === link && str(e['참여자ID']) === pid && !str(e['취소시각']); })) return link;
    fail('서류를 붙일 근태를 찾을 수 없어요. 화면을 새로 고친 뒤 다시 해 주세요.');
  }
  /**
   * 서류 한 건을 받는다(파일은 드라이브 증빙 폴더로, 시트에는 위치만).
   * o = { ym, person, kind, link, file | paper, state('제출'·'확인') }
   */
  function fileStore(ctx, data, o) {
    if (Evidence.KINDS.indexOf(o.kind) < 0) fail('서류 종류를 골라 주세요.');
    var pid = str(o.person['참여자ID']);
    var siteId = str(o.siteId) || Attendance.siteOn(o.person, Dates.monthLast(o.ym));
    var site = data.sites.filter(function (s) { return str(s['배치기관ID']) === siteId; })[0] || {};
    var f = o.paper ? null : Evidence.checkFile(o.file);
    var id = 'D' + ctx.randomId();
    var fileId = '';
    if (f) {
      if (!ctx.files || typeof ctx.files.save !== 'function') fail('서류를 둘 폴더가 아직 준비되지 않았어요. 수행기관에 알려 주세요.');
      var saved = ctx.files.save({
        ym: o.ym, site: str(site['이름']) || '배치기관 없음', mime: f.mime, data: f.data,
        name: o.ym + ' ' + str(o.person['이름']) + ' ' + Evidence.LABEL[o.kind] + ' ' + id + '.' + f.ext
      });
      fileId = str(saved && saved.id);
      if (!fileId) fail('파일을 저장하지 못했어요. 잠시 뒤 다시 해 주세요.');
    }
    var at = stamp(ctx);
    var done = o.state === '확인';
    var row = {
      '서류ID': id, '연월': o.ym, '배치기관ID': siteId, '참여자ID': pid, '종류': o.kind, '연결': str(o.link),
      '파일ID': fileId, '파일이름': f ? f.name : '종이로 받음', '형식': f ? f.mime : '', '크기': f ? f.size : '',
      '올린이': who(ctx), '올린시각': at, '상태': done ? '확인' : '제출', '처리자': done ? who(ctx) : '', '처리시각': done ? at : '', '처리메모': ''
    };
    ctx.repo.append('증빙서류', [row]);
    audit(ctx, done ? '서류 받음' : '서류 올림', id + ' ' + o.ym + ' ' + str(o.person['이름']), Evidence.LABEL[o.kind] + (o.link ? ' · ' + o.link : '') + ' · ' + row['파일이름']);
    return row;
  }
  /** 수행기관이 직접 받은 서류를 올리거나(file), 종이로 받았다고 적는다(paper). 바로 '확인'이 된다. */
  function fileAdd(ctx, p) {
    var data = load(ctx);
    var ym = needYm(p.ym);
    var person = findPerson(data, str(p.pid));
    var row = fileStore(ctx, data, { ym: ym, person: person, kind: str(p.kind), link: linkCheck(data, str(p.pid), p.link), file: p.file, paper: !!p.paper, state: '확인' });
    return { id: row['서류ID'] };
  }
  /** 배치기관이 올린 서류를 열어 보고 확인하거나 돌려보낸다. */
  function fileCheck(ctx, p) {
    var data = load(ctx);
    var e = findFile(data, p.id);
    if (str(e['상태']) !== '제출') fail('이미 처리한 서류예요(' + str(e['상태']) + ').');
    var memo = str(p.memo).slice(0, 300);
    if (!p.ok && memo.length < 2) fail('돌려보내는 까닭을 적어 주세요. 배치기관 화면에 그대로 보여요.');
    ctx.repo.update('증빙서류', e._row, { '상태': p.ok ? '확인' : '반려', '처리자': who(ctx), '처리시각': stamp(ctx), '처리메모': memo });
    audit(ctx, p.ok ? '서류 확인' : '서류 돌려보냄', str(e['서류ID']) + ' ' + str(e['연월']) + ' ' + str(e['참여자ID']), (Evidence.LABEL[str(e['종류'])] || str(e['종류'])) + (memo ? ' · ' + memo : ''));
    return { ok: true };
  }
  /** 잘못 받은 서류를 뺀다(줄과 파일은 남는다). */
  function fileCancel(ctx, p) {
    var data = load(ctx);
    var e = findFile(data, p.id);
    if (str(e['상태']) === '취소') fail('이미 뺀 서류예요.');
    var memo = str(p.memo).slice(0, 300);
    if (memo.length < 2) fail('빼는 까닭을 적어 주세요.');
    ctx.repo.update('증빙서류', e._row, { '상태': '취소', '처리자': who(ctx), '처리시각': stamp(ctx), '처리메모': memo });
    audit(ctx, '서류 뺌', str(e['서류ID']) + ' ' + str(e['연월']) + ' ' + str(e['참여자ID']), (Evidence.LABEL[str(e['종류'])] || str(e['종류'])) + ' · 까닭: ' + memo);
    return { ok: true };
  }
  /** 서류 파일을 연다. 누가 언제 열었는지 남긴다. */
  function fileGet(ctx, p) {
    var data = load(ctx);
    var e = findFile(data, p.id);
    if (!str(e['파일ID'])) fail('종이로 받은 서류라 파일이 없어요.');
    if (!ctx.files || typeof ctx.files.read !== 'function') fail('서류 폴더가 준비되지 않았어요(스크립트 속성 EVIDENCE_FOLDER_ID).');
    var f = ctx.files.read(str(e['파일ID']));
    if (!f || !f.data) fail('파일을 찾을 수 없어요. 드라이브 증빙 폴더에서 지워졌는지 확인해 주세요.');
    audit(ctx, '서류 열람', str(e['서류ID']) + ' ' + str(e['연월']) + ' ' + str(e['참여자ID']), (Evidence.LABEL[str(e['종류'])] || str(e['종류'])) + ' · ' + str(e['파일이름']));
    var mime = str(e['형식']) || f.mime;
    return { name: Evidence.safeName(str(e['파일이름']), mime), mime: mime, data: f.data };
  }
  /** 배치기관이 낸 월 제출을 되돌린다(배치기관이 그 달 체크를 다시 고칠 수 있게). */
  function monthReturn(ctx, p) {
    var data = load(ctx);
    var ym = needYm(p.ym);
    var site = findSite(data, p.siteId);
    assertOpen(data, ym + '-01');
    var row = submitRow(data, ym, str(site['배치기관ID']));
    if (!row || str(row['되돌린시각'])) fail('이 달은 제출된 상태가 아니에요.');
    var reason = str(p.reason).slice(0, 300);
    if (reason.length < 2) fail('되돌리는 까닭을 적어 주세요. 배치기관 화면에 그대로 보여요.');
    ctx.repo.update('월제출', row._row, { '되돌린이': who(ctx), '되돌린시각': stamp(ctx), '되돌린사유': reason });
    audit(ctx, '월 제출 되돌림', ym + ' ' + str(site['이름']), '까닭: ' + reason);
    return { ok: true };
  }

  // ── 휴일 ─────────────────────────────

  function holidays(ctx, p) {
    var data = load(ctx);
    var y = str(p.year) || today(ctx).slice(0, 4);
    if (!/^(19|20)\d{2}$/.test(y)) fail('연도를 확인해 주세요.');
    var list = data.holidays.filter(function (h) { return String(Dates.normalize(h['날짜'])).slice(0, 4) === y && str(h['종류']) !== '삭제'; })
      .map(function (h) { return { date: Dates.normalize(h['날짜']), label: Dates.label(Dates.normalize(h['날짜'])), name: str(h['이름']), kind: str(h['종류']), locked: isLocked(data, String(Dates.normalize(h['날짜'])).slice(0, 7)) }; })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var have = {};
    list.forEach(function (h) { have[h.date] = 1; });
    var preset = (Holidays.PRESETS[y] || []).filter(function (x) { return !have[x[0]]; })
      .map(function (x) { return { date: x[0], label: Dates.label(x[0]), name: x[1], locked: isLocked(data, x[0].slice(0, 7)) }; });
    return { year: y, list: list, missingPreset: preset };
  }
  function holidayAdd(ctx, p) {
    var data = load(ctx);
    var bulk = !!p.items;
    var items = p.items || [{ date: p.date, name: p.name, kind: p.kind }];
    var rows = [];
    var skipped = [];
    var have = Holidays.map(data.holidays);
    items.forEach(function (it) {
      var d = str(it.date);
      if (!Dates.isYmd(d)) fail('날짜를 확인해 주세요.');
      if (have[d]) return;
      if (isLocked(data, d.slice(0, 7))) {
        if (!bulk) assertOpen(data, d);
        skipped.push(d); // 여러 날을 한꺼번에 넣을 때는 확정된 달의 날짜만 건너뛴다
        return;
      }
      rows.push({ '날짜': d, '이름': str(it.name).slice(0, 50) || '휴일', '종류': str(it.kind).slice(0, 20) || '공휴일' });
      have[d] = 1;
    });
    if (rows.length) {
      var min = rows.reduce(function (a, r) { return r['날짜'] < a ? r['날짜'] : a; }, '9999-12-31');
      var max = rows.reduce(function (a, r) { return r['날짜'] > a ? r['날짜'] : a; }, '0000-01-01');
      guardLocked(ctx, data, withRows(data, 'holidays', data.holidays.concat(rows)), reach(min, max));
      ctx.repo.append('휴일', rows);
      audit(ctx, '휴일 추가', rows.length + '일', rows.map(function (r) { return r['날짜'] + ' ' + r['이름']; }).join(', '));
    }
    return { added: rows.length, skipped: skipped };
  }
  function holidayRemove(ctx, p) {
    var data = load(ctx);
    var d = str(p.date);
    if (!Dates.isYmd(d)) fail('날짜를 확인해 주세요.');
    assertOpen(data, d);
    var hit = data.holidays.filter(function (h) { return Dates.normalize(h['날짜']) === d && str(h['종류']) !== '삭제'; });
    if (!hit.length) fail('그 날짜의 휴일이 없어요.');
    var next = data.holidays.map(function (h) { return hit.indexOf(h) >= 0 ? { '날짜': h['날짜'], '이름': h['이름'], '종류': '삭제' } : h; });
    guardLocked(ctx, data, withRows(data, 'holidays', next), reach(d, d));
    hit.forEach(function (h) { ctx.repo.update('휴일', h._row, { '종류': '삭제' }); });
    audit(ctx, '휴일 삭제', d, hit.map(function (h) { return str(h['이름']) + ' (' + str(h['종류']) + ')'; }).join(', '));
    return { removed: hit.length };
  }

  // ── 설정·관리자·기록 ─────────────────────────────

  function settings(ctx) {
    var data = load(ctx);
    var m = settingsMap(data);
    var years = rateYears(ctx);
    var keys = years.reduce(function (a, y) { return a.concat(payKeys(y)); }, SETTING_KEYS);
    var known = keys.map(function (k) { return { key: k[0], value: m[k[0]] === Schema.NO_ORG ? '' : m[k[0]] || '', note: k[1] }; });
    var extra = Object.keys(m).filter(function (k) { return !Deductions.RATE_KEY.test(k) && !keys.some(function (x) { return x[0] === k; }); })
      .map(function (k) { return { key: k, value: m[k], note: '' }; });
    var rates = [];
    var all = Object.keys(Rates.DEFAULTS).concat(years.map(String).filter(function (y) { return !Rates.DEFAULTS[y]; }));
    // 4대보험 요율: 들어 있는 값과 설정에서 바꾼 값을 함께 보여 준다
    var insurance = all.map(function (y) {
      var base = Deductions.DEFAULTS[y] || {}, now = Deductions.ratesOf(y, m);
      return { year: y, items: Deductions.RATES.map(function (r) {
        var key = y + '.' + r.name + '요율';
        return { key: key, name: r.name, what: r.what, value: m[key] || '', base: base[r.name] === undefined ? null : base[r.name] / 10000, now: now[r.name] === null ? null : now[r.name] / 10000 };
      }) };
    });
    all.forEach(function (y) {
      var d = Rates.DEFAULTS[y] || Rates.DEFAULTS[2027];
      Object.keys(d.types).forEach(function (t) {
        var r, dec;
        try {
          r = Rates.resolve(+y, t, 1, data.settings);
          dec = Rates.resolve(+y, t, 12, data.settings);
        } catch (e) { return; } // 아직 새해 단가를 넣지 않은 유형
        rates.push({ year: y, type: t, hourly: r.hourly, monthly: r.monthly, december: dec.monthly, hourlyOnly: r.hourlyOnly, capHours: r.capHours,
          weekly: r.weekly, weeklyDecember: dec.weekly, source: r.source === dec.source ? r.source : r.source + ' / 12월 ' + dec.source });
      });
    });
    return {
      items: known.concat(extra), rates: rates, insurance: insurance,
      admins: ctx.repo.all('관리자').map(strip), owner: ctx.owner || '',
      canEdit: ctx.user.role === '관리자'
    };
  }
  function dedMark(month) { return JSON.stringify(month.rows.map(function (r) { return [r.id, r.deductions]; })); }
  function settingSave(ctx, p) {
    needAdmin(ctx);
    var data = load(ctx);
    var key = str(p.key);
    if (!key || key.length > 60) fail('항목 이름을 확인해 주세요.');
    var value = str(p.value).slice(0, 200);
    var rate = RATE_KEY.test(key);
    var insured = Deductions.RATE_KEY.test(key);
    if (/^\d{4}\./.test(key) && !rate && !insured) fail('알 수 없는 단가 항목이에요. 예: 2027.시급, 2027.시간제.월임금, 2027.시간제.12월임금, 2027.고용보험요율');
    if (value !== '') {
      if (insured) {
        var wrong = Deductions.rateError(key, value);
        if (wrong) fail(wrong);
        value = String(Deductions.rateNum(value) / 10000);
      }
      if (rate || key === '정원' || key === '연간인건비예산') {
        var n = Rates.num(value);
        if (n === null || n <= 0) fail(key + '은(는) 숫자로 넣어 주세요.');
        if (/주시간$/.test(key)) {
          if (n > 60 || Math.round(n * 2) !== n * 2) fail(key + '은(는) 60 이하, 0.5시간 단위로 넣어 주세요.');
        } else {
          if (n !== Math.round(n)) fail(key + '은(는) 소수점 없이 넣어 주세요.');
          var lo = 1, hi = 1e12;
          if (/시급$/.test(key)) { lo = 1000; hi = 100000; }
          else if (rate) { lo = 100000; hi = 10000000; }
          else if (key === '정원') { hi = 100000; }
          if (n < lo || n > hi) fail(key + ' 값이 범위(' + Payroll.won(lo) + ' ~ ' + Payroll.won(hi) + ')를 벗어났어요. 다시 확인해 주세요.');
        }
        value = String(n);
      }
      if (key === '임금지급일' && !/^([1-9]|1\d|2[0-8])$/.test(value)) fail('임금지급일은 1~28 사이 숫자로 넣어 주세요.');
    }
    var cur = data.settings.filter(function (s) { return str(s['키']) === key; })[0];
    if (cur && str(cur['값']) === value) return { ok: true, changed: 0 };
    if (rate || insured) {
      var next = cur ? replaced(data.settings, cur, { '값': value }) : data.settings.concat([{ '키': key, '값': value }]);
      var year = key.slice(0, 4);
      // 요율은 임금이 아니라 공제액을 바꾸므로, 확정된 달의 공제액이 달라지는지를 본다
      if (insured) guardLocked(ctx, data, withRows(data, 'settings', next), { from: year + '-01', to: year + '-12' }, '그 달만 금액이 다르면 요율 대신 인건비 검토 칸에 직접 넣어 주세요.', '', dedMark);
      else guardLocked(ctx, data, withRows(data, 'settings', next), null, '단가는 확정되지 않은 달부터 적용돼요.');
    }
    if (cur) ctx.repo.update('설정', cur._row, { '값': value });
    else ctx.repo.append('설정', [{ '키': key, '값': value, '설명': '' }]);
    audit(ctx, '설정 변경', key, (cur ? str(cur['값']) || '(빈칸)' : '(빈칸)') + ' → ' + (value || '(빈칸)'));
    return { ok: true, changed: 1 };
  }
  function adminSave(ctx, p) {
    needAdmin(ctx);
    var email = str(p.email).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 100) fail('메일 주소를 확인해 주세요.');
    var role = str(p.role) === '관리자' ? '관리자' : '담당자';
    var state = str(p.state) === '중지' ? '중지' : '사용';
    if (ctx.owner && email === String(ctx.owner).toLowerCase() && (role !== '관리자' || state !== '사용')) fail('이 앱을 배포한 기관 계정은 늘 관리자예요. 권한을 내리거나 중지할 수 없어요.');
    var rows = ctx.repo.all('관리자');
    var cur = rows.filter(function (r) { return str(r['이메일']).toLowerCase() === email; })[0];
    if (cur && email === ctx.user.email.toLowerCase() && (role !== '관리자' || state !== '사용')) fail('내 권한은 내가 내릴 수 없어요.');
    var row = { '이메일': email, '이름': str(p.name).slice(0, 50), '권한': role, '상태': state };
    if (cur) ctx.repo.update('관리자', cur._row, row); else ctx.repo.append('관리자', [row]);
    audit(ctx, '관리자 ' + (cur ? '변경' : '추가'), email,
      (cur ? (str(cur['이름']) || '(이름 없음)') + ' · ' + str(cur['권한']) + ' · ' + str(cur['상태']) + ' → ' : '') + (row['이름'] || '(이름 없음)') + ' · ' + role + ' · ' + state);
    return { ok: true };
  }
  function setup(ctx) {
    needAdmin(ctx);
    var log = ctx.repo.setup();
    audit(ctx, '시트 준비', '전체', log.length ? log.join(' · ') : '바뀐 것 없음');
    return { log: log };
  }
  function auditList(ctx, p) {
    var rows = ctx.repo.all('감사로그');
    var q = str(p.q);
    if (q) rows = rows.filter(function (r) { return [r['사용자'], r['행동'], r['대상'], r['내용']].join(' ').indexOf(q) >= 0; });
    return rows.slice(-300).reverse().map(strip);
  }

  var ACTIONS = {
    boot: boot, month: monthView, person: personView,
    'entry.add': entryAdd, 'entry.cancel': entryCancel, 'settle.save': settleSave, 'settle.prev': settlePrev, setup: setup,
    close: close, reopen: reopen, archive: archiveAgain, doc: doc, system: systemTsv,
    inspection: inspection, 'check.save': checkSave,
    people: people, 'person.save': personSave,
    'people.import.preview': function (ctx, p) { return personImport(ctx, p, false); },
    'people.import.save': function (ctx, p) { return personImport(ctx, p, true); }, 'schedule.add': scheduleAdd, 'site.save': siteSave,
    holidays: holidays, 'holiday.add': holidayAdd, 'holiday.remove': holidayRemove,
    settings: settings, 'setting.save': settingSave, 'admin.save': adminSave, audit: auditList,
    inbox: inboxView, 'notice.approve': noticeApprove, 'notice.reject': noticeReject,
    'file.add': fileAdd, 'file.check': fileCheck, 'file.cancel': fileCancel, 'file.get': fileGet,
    'month.return': monthReturn, 'site.access': siteAccess
  };
  var WRITE = {
    'entry.add': 1, 'entry.cancel': 1, 'settle.save': 1, close: 1, reopen: 1, archive: 1, 'check.save': 1, 'person.save': 1, 'people.import.save': 1,
    'schedule.add': 1, 'site.save': 1, 'holiday.add': 1, 'holiday.remove': 1, 'setting.save': 1, 'admin.save': 1, setup: 1,
    'notice.approve': 1, 'notice.reject': 1, 'file.add': 1, 'file.check': 1, 'file.cancel': 1, 'file.get': 1, 'month.return': 1, 'site.access': 1
  };

  function handle(ctx, action, payload) {
    // 참여자 등록을 비롯한 이 서비스의 모든 일은 수행기관 계정만 한다.
    // 참여자·배치기관 화면을 붙이더라도 그쪽 신원으로는 여기를 부를 수 없다.
    if (!ctx || !ctx.user || !str(ctx.user.email) || STAFF.indexOf(ctx.user.role) < 0) fail('수행기관 담당자 계정으로만 할 수 있어요.');
    var fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
    if (!fn) fail('알 수 없는 요청이에요.');
    var p = payload && typeof payload === 'object' ? payload : {};
    if (WRITE[action]) return ctx.lock(function () { return fn(ctx, p); });
    return fn(ctx, p);
  }

  // 배치기관 화면(SiteService)이 같은 검사·잠금 대조·기록 남기기를 쓰도록 내어 준다. 화면에서 직접 부를 수는 없다.
  var core = {
    ro: ro,
    fail: fail, str: str, num: num, today: today, stamp: stamp, who: who, audit: audit, monthName: monthName,
    load: load, build: build, needYm: needYm, isLocked: isLocked, assertOpen: assertOpen, guardLocked: guardLocked,
    withRows: withRows, reach: reach, findPerson: findPerson, entryCheck: entryCheck,
    isSubmitted: isSubmitted, submitRow: submitRow, pendingNotices: pendingNotices, linkCheck: linkCheck, fileStore: fileStore, spans: spans
  };
  return { handle: handle, ACTIONS: ACTIONS, core: core };
})();
