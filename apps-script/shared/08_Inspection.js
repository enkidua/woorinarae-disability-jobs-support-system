/**
 * 서류 점검 — 지도점검표(참여자 관리·보수지급·예산관리) 항목을 데이터로 자동 확인한다.
 * 상태: ok(갖춤) · warn(고칠 것 있음) · todo(담당자가 직접 표시할 일)
 */
var Inspection = (function () {
  var MANUAL = [
    { key: '임금명세서 전달', group: '보수지급', title: '임금명세서 참여자 전달', basis: '매월 임금명세서(서식21)' },
    { key: '전산 입력', group: '보수지급', title: '전산시스템 실적·임금 입력', basis: '다음 달 10일까지 · 11일 01시 마감' },
    { key: '근무상황일지 제출', group: '참여자 관리', title: '근무상황일지 지자체 제출', basis: '협약서 제10조 · 다음 달 지자체가 정한 날까지' },
    { key: '원천세 신고', group: '보수지급', title: '근로소득세 원천징수 신고·납부', basis: '협약서 제11조 · 보수 지급 다음 달 10일까지' }
  ];

  function str(v) { return v === undefined || v === null ? '' : String(v).trim(); }
  function yes(v) { return /^(Y|예|받음|완료|O|o|y|TRUE|true)$/.test(str(v)); }

  function month(m, data) {
    var items = [];
    var people = MonthClose.payRows(m); // 확정된 달은 확정 사본 기준
    var n = people.length;
    var sched = Schedule.index(data.schedules);
    var pmap = {};
    (data.participants || []).forEach(function (p) { pmap[str(p['참여자ID'])] = p; });

    // 1. 근무상황일지 관리
    var notReceived = people.filter(function (r) { return !yes(r.docReceived); });
    items.push({
      group: '참여자 관리', title: '월별 근무상황일지(서명·확인) 받음', basis: '서식17-1 · 참여자 및 확인자 본인확인(자필서명, 도장 등)',
      status: notReceived.length ? 'warn' : 'ok', value: (n - notReceived.length) + ' / ' + n,
      detail: notReceived.map(function (r) { return r.name + ' · ' + r.siteName; })
    });
    var missing = [];
    people.forEach(function (r) {
      var lack = [];
      if (!r.type) lack.push('사업유형');
      if (!r.siteName) lack.push('배치기관');
      if (!r.job) lack.push('주요업무(직무명)');
      if (lack.length) missing.push(r.name + ' — ' + lack.join(', ') + ' 없음');
    });
    items.push({
      group: '참여자 관리', title: '사업유형·배치기관·직무명·성명 작성', basis: '근무상황일지 검토사항',
      status: missing.length ? 'warn' : 'ok', value: missing.length ? missing.length + '명 빠짐' : '모두 있음', detail: missing
    });
    var open = m.flags.filter(function (f) { return f.code !== 'LATE'; });
    var noSched = people.filter(function (r) { return !sched[r.id]; });
    items.push({
      group: '참여자 관리', title: '업무내용·근무시간 관리(합의서와 대조)', basis: '근무일정(참여조건합의서) 대비 출퇴근 기록',
      status: open.length || noSched.length ? 'warn' : 'ok',
      value: open.length ? '확인 필요 ' + open.length + '건' : (noSched.length ? '근무일정 없음 ' + noSched.length + '명' : '맞음'),
      detail: open.map(function (f) { return f.name + ' · ' + (f.label ? f.label + ' ' : '') + f.text; })
        .concat(noSched.map(function (r) { return r.name + ' · 근무일정 없음'; }))
    });
    var rest = [];
    people.forEach(function (r) {
      Schedule.restProblems(sched[r.id]).forEach(function (t) { rest.push(r.name + ' · ' + t); });
    });
    items.push({
      group: '참여자 관리', title: '휴게시간 부여(4시간 이상 참여자)', basis: '4시간 이상 30분, 8시간 이상 1시간 · 근무요일별 근무·휴게시간 기재',
      status: rest.length ? 'warn' : 'ok', value: rest.length ? rest.length + '건' : '맞음', detail: rest
    });
    // 근태 신청서: 담당자 입력 + 출퇴근 기록으로 잡힌 지각·조퇴(연가에서 빼든 임금에서 빼든 신청서를 받는다)
    var noBasis = [];
    var leaveCount = 0;
    MonthClose.payRows(m).forEach(function (p) {
      (p.forms || []).forEach(function (f) {
        leaveCount++;
        if (!str(f.basis)) noBasis.push(p.name + ' · ' + Dates.label(f.from) + ' ' + f.kind + (f.minutes ? ' ' + f.minutes + '분' : '') + (f.auto ? ' (출퇴근 기록)' : ''));
      });
    });
    items.push({
      group: '참여자 관리', title: '연가·조퇴·공가 등 근태관리(근태신청서와 대조)', basis: '서식18 근태 신청서 · 병가는 연속 5일을 넘으면 진단서 등',
      status: noBasis.length ? 'warn' : 'ok', value: leaveCount ? (leaveCount - noBasis.length) + ' / ' + leaveCount + '건 근거 있음' : '해당 없음',
      detail: noBasis.map(function (t) { return t + ' — 신청서를 받았으면 근태 입력의 근거에 적어 주세요'; })
    });
    var roster = [];
    people.forEach(function (r) {
      var p = pmap[r.id] || {};
      var lack = [];
      if (!Dates.isYmd(Dates.normalize(p['생년월일']))) lack.push('생년월일');
      if (!str(p['휴대폰']) && !str(p['선호연락'])) lack.push('연락처');
      if (lack.length) roster.push(r.name + ' — ' + lack.join(', ') + ' 없음');
    });
    items.push({
      group: '참여자 관리', title: '참여자 명부', basis: '서식19 · 성명, 생년월일, 연락처, 참여개시일·종료일',
      status: roster.length ? 'warn' : 'ok', value: roster.length ? roster.length + '명 빠짐' : '모두 있음', detail: roster
    });

    // 2. 보수지급
    items.push({
      group: '보수지급', title: '월 마감 확정(보수대장·임금명세서)', basis: '서식20 · 서식21 · 근무상황일지 상 근무시간 확인 후 계산',
      status: m.locked ? (m.changedSinceLock.length ? 'warn' : 'ok') : 'todo',
      value: m.locked ? (m.changedSinceLock.length ? '확정 후 기록 바뀜 ' + m.changedSinceLock.length + '명' : '확정됨') : '아직 초안',
      detail: m.changedSinceLock.map(function (c) { return c.name + ' · ' + c.what.join(' · '); })
    });
    MANUAL.forEach(function (x) {
      var c = m.checks[x.key];
      items.push({ group: x.group, title: x.title, basis: x.basis, key: x.key, manual: true,
        status: c && c.value ? 'ok' : 'todo', value: c && c.value ? c.value : '아직', by: c ? c.by : '', at: c ? c.at : '', detail: [] });
    });

    var deadlines = [
      { title: '임금 지급', date: m.payDay },
      { title: '전산시스템 실적·임금 입력', date: Dates.ymAdd(m.ym, 1) + '-10', note: '11일 01시 마감' },
      { title: '원천세 신고·납부', date: Dates.ymAdd(m.ym, 2) + '-10' }
    ];
    var counts = { ok: 0, warn: 0, todo: 0 };
    items.forEach(function (i) { counts[i.status]++; });
    return { ym: m.ym, items: items, counts: counts, deadlines: deadlines };
  }

  /**
   * 한 해 요약 — 월별 인원·임금·마감 상태, 예산 집행률, 정원 대비 참여율.
   * @param months [{ym, count, wage, locked, checks}]
   */
  function year(y, months, settings) {
    var budget = Number(String(settings['연간인건비예산'] || '').replace(/,/g, '')) || 0;
    var quota = Number(settings['정원'] || 0) || 0;
    var spent = 0;     // 확정된 달만
    var expected = 0;  // 확정 + 끝난 달의 초안
    var list = months.map(function (m) {
      if (m.locked) spent += m.wage;
      if (m.locked || !m.ongoing) expected += m.wage;
      return {
        ym: m.ym, month: +m.ym.slice(5, 7), count: m.count, wage: m.wage, cumulative: spent,
        locked: m.locked, state: m.locked ? '확정' : (m.ongoing ? '진행 중' : (m.count ? '초안' : '—')),
        rate: quota && m.count ? Math.round(m.count / quota * 1000) / 10 : null,
        system: !!(m.checks['전산 입력'] && m.checks['전산 입력'].value),
        worklog: !!(m.checks['근무상황일지 제출'] && m.checks['근무상황일지 제출'].value)
      };
    });
    return {
      year: y, months: list, budget: budget, quota: quota, spent: spent, expected: expected,
      execution: budget ? Math.round(spent / budget * 1000) / 10 : null,
      expectedExecution: budget ? Math.round(expected / budget * 1000) / 10 : null
    };
  }

  return { month: month, year: year, MANUAL: MANUAL };
})();
