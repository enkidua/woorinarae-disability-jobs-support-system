// 독립 검증(2026-12-10)에서 나온 문제들이 다시 생기지 않는지 확인한다.
// 핵심: 확정(잠금)된 달은 어떤 길로도 조용히 바뀌지 않는다.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { loadShared, plain } = require('../tools/gas-loader');
const seed = require('../tools/seed');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js

function ctxFor(repo, now, role = '관리자') {
  return {
    repo, now: Date.parse(now), user: { email: 'staff@example.org', name: '이지원', role }, owner: 'owner@example.org',
    lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex')
  };
}
function setup(now = '2027-03-02T10:00:00+09:00', role = '관리자') {
  const { repo } = seed.makeRepo(G);
  const ctx = ctxFor(repo, now, role);
  const call = (a, p) => plain(G.AdminService.handle(ctx, a, p));
  return { repo, ctx, call };
}
/** 종이 일지(수기) 참여자 한 명만 있는 작은 장부 */
function tiny({ now, type = '시간제', day = '09:00-13:30 휴게30', days = ['월', '화', '수', '목', '금'], start = '2027-01-01' }) {
  const repo = G.Repo.MemoryRepo({});
  const ctx = ctxFor(repo, now);
  const call = (a, p) => plain(G.AdminService.handle(ctx, a, p));
  const p = call('person.save', { fields: { '이름': '한결', '사업유형': type, '참여시작일': start, '체크방식': '수기' } });
  const d = {};
  days.forEach((w) => { d[w] = day; });
  call('schedule.add', { pid: p.id, from: start, days: d });
  return { repo, ctx, call, pid: p.id };
}

test('확정된 달의 근무상황일지·근태 신청서는 확정 사본으로 만든다(이름·업무·배치기관을 바꿔도 그대로)', () => {
  const { call } = setup();
  const before = call('doc', { kind: '17-1', ym: '2027-01', pid: 'P003' });
  assert.doesNotMatch(before, /초안/);
  call('person.save', { id: 'P003', fields: { '이름': '이도윤(개명)', '주요업무': '다른 업무', '배치기관ID': 'S001' } });
  call('site.save', { id: 'S002', fields: { '이름': '이름 바뀐 기관' } });
  assert.strictEqual(call('doc', { kind: '17-1', ym: '2027-01', pid: 'P003' }), before);
  const jan = call('month', { ym: '2027-01' });
  assert.deepStrictEqual(jan.changedSinceLock, []);
  assert.ok(jan.pay.some((p) => p.name === '이도윤'));
  // 아직 확정 전인 2월에는 새 이름이 쓰인다
  assert.match(call('doc', { kind: '17-1', ym: '2027-02', pid: 'P003' }), /이도윤\(개명\)/);
});

test('확정된 달에 새 참여자가 끼어들 수 없고, 근무일정으로 확정된 달을 바꿀 수도 없다', () => {
  const { call } = setup();
  assert.throws(() => call('person.save', { fields: { '이름': '새 사람', '사업유형': '시간제', '참여시작일': '2027-01-04' } }), /확정된 2027년 1월/);
  // 2월부터 참여하는 사람은 등록된다. 근무일정 적용일이 1월이어도 1월 명단에 없으니 괜찮다.
  const p = call('person.save', { fields: { '이름': '새 사람', '사업유형': '시간제', '참여시작일': '2027-02-22', '체크방식': '수기' } });
  const d = '09:00-13:30 휴게30';
  call('schedule.add', { pid: p.id, from: '2027-01-01', days: { '월': d, '화': d, '수': d, '목': d, '금': d } });
  // 기존 참여자의 1월 일정을 바꾸는 것은 막힌다
  assert.throws(() => call('schedule.add', { pid: 'P001', from: '2027-01-11', days: { '월': d, '수': d } }), /확정된 2027년 1월/);
  const jan = call('month', { ym: '2027-01' });
  assert.strictEqual(jan.totals.count, 5);
  assert.strictEqual(jan.totals.wage, jan.pay.reduce((s, x) => s + x.wage, 0));
});

test('확정된 달의 화면 합계는 확정 사본의 합계다(나중에 단가·정산을 건드려도)', () => {
  const { call, repo } = setup();
  // 시트에서 직접 1월 정산을 고친 경우
  const row = repo.all('월정산').find((s) => s['연월'] === '2027-01' && s['참여자ID'] === 'P001');
  repo.update('월정산', row._row, { '소득세': 500000 });
  const jan = call('month', { ym: '2027-01' });
  assert.strictEqual(jan.totals.net, jan.pay.reduce((s, x) => s + x.net, 0));
  assert.strictEqual(jan.changedSinceLock.length, 1);
  assert.match(jan.changedSinceLock[0].what.join(' '), /공제·실지급액/);
  // 단가 변경은 확정된 달이 바뀌므로 막힌다
  assert.throws(() => call('setting.save', { key: '2027.시간제.월임금', value: '1200000' }), /확정된 2027년 1월/);
});

test('확정 사본(월보수 시트)을 직접 고치면 드러난다', () => {
  const { call, repo } = setup();
  const snap = repo.all('월보수').find((r) => r['참여자ID'] === 'P002');
  repo.update('월보수', snap._row, { '실지급액': Number(snap['실지급액']) + 50000 });
  const jan = call('month', { ym: '2027-01' });
  assert.ok(jan.changedSinceLock.some((c) => /합계가 마감 기록과 달라요/.test(c.what.join(' '))), JSON.stringify(jan.changedSinceLock));
  const check = call('inspection', { ym: '2027-01' }).month.items.find((i) => i.title.startsWith('월 마감 확정'));
  assert.strictEqual(check.status, 'warn');
});

test('임금지급일은 확정할 때 값으로 남는다', () => {
  const { call } = setup();
  call('setting.save', { key: '임금지급일', value: '5' });
  assert.strictEqual(call('month', { ym: '2027-01' }).payDay, '2027-02-10');
  assert.match(call('doc', { kind: '21', ym: '2027-01', pid: 'P001' }), /2027\. 2\. 10\./);
  assert.strictEqual(call('month', { ym: '2027-02' }).payDay, '2027-03-05');
  assert.throws(() => call('setting.save', { key: '임금지급일', value: '31' }), /1~28/);
});

test('확정 도중 실패해도 같은 버전 번호를 다시 쓰지 않는다', () => {
  const { call, repo } = setup();
  call('entry.add', { pid: 'P002', from: '2027-02-17', kind: '퇴근시각', time: '13:30', reason: '배치기관 확인' });
  call('entry.add', { pid: 'P006', from: '2027-02-10', kind: '연가', reason: '', basis: '근태신청서' });
  call('settle.save', { ym: '2027-02', items: [{ pid: 'P004', values: { '지각처리': '연가' } }] });
  const append = repo.append;
  repo.append = (name, rows) => { if (name === '마감') throw new Error('시트 시간 초과'); return append(name, rows); };
  assert.throws(() => call('close', { ym: '2027-02', confirm: true }), /시간 초과/);
  repo.append = append;
  assert.strictEqual(call('month', { ym: '2027-02' }).locked, false);
  const r = call('close', { ym: '2027-02', confirm: true });
  assert.strictEqual(r.version, 2);
  const feb = call('month', { ym: '2027-02' });
  assert.strictEqual(feb.pay.length, 6);
  assert.strictEqual((call('doc', { kind: '21', ym: '2027-02' }).match(/<section class="sheet/g) || []).length, 6);
  assert.strictEqual(call('system', { ym: '2027-02' }).rows.length, 6);
});

test('다시 확정하면 새 줄이 생기고 예전 확정·해제 기록이 남는다', () => {
  const { call, repo } = setup();
  call('reopen', { ym: '2027-01', reason: '소득세 정정 필요' });
  call('close', { ym: '2027-01', confirm: true });
  const rows = repo.all('마감').filter((c) => c['연월'] === '2027-01');
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0]['상태'], '해제');
  assert.match(rows[0]['해제사유'], /소득세 정정/);
  assert.strictEqual(rows[1]['상태'], '확정');
  assert.strictEqual(Number(rows[1]['버전']), 2);
});

test('유급휴일에는 결근을 넣어도 휴일이 우선한다', () => {
  const { call, repo } = setup();
  // 2027-02-08(월)·02-09(화)는 설 연휴
  assert.throws(() => call('entry.add', { pid: 'P002', from: '2027-02-08', kind: '결근', reason: '무단' }), /근무일이 없어요/);
  // 체크가 있는 날에는 결근을 넣지 못한다 — 배치기관이 그날 체크를 지운 뒤에 넣는다
  assert.throws(() => call('entry.add', { pid: 'P002', from: '2027-02-08', to: '2027-02-12', kind: '결근', reason: '무단 결근' }), /출퇴근을 체크한 날/);
  repo.all('출퇴근원본').filter((r) => r['참여자ID'] === 'P002' && r['날짜'] >= '2027-02-10' && r['날짜'] <= '2027-02-12' && r['종류'] !== '취소').forEach((r) => {
    repo.append('출퇴근원본', [{ '기록ID': 'X' + r['기록ID'], '서버시각': '2027-03-02T09:00:00+09:00', '날짜': r['날짜'], '시각': '', '참여자ID': 'P002', '종류': '취소', '대상기록ID': r['기록ID'], '입력주체': '배치기관', '입력자': '테스트', '비고': '배치기관이 지움' }]);
  });
  call('entry.add', { pid: 'P002', from: '2027-02-08', to: '2027-02-12', kind: '결근', reason: '무단 결근' });
  // 같은 날 하루 단위 근태는 하나만
  assert.throws(() => call('entry.add', { pid: 'P002', from: '2027-02-11', kind: '병가', reason: '감기' }), /이미 결근으로 넣은 날/);
  call('entry.add', { pid: 'P002', from: '2027-02-17', kind: '퇴근시각', time: '13:30', reason: '배치기관 확인' });
  const p = call('month', { ym: '2027-02' }).pay.find((x) => x.id === 'P002');
  // 결근 3일(2.10~12) 12시간 + 그 주 주휴 4시간
  assert.strictEqual(p.C, 12);
  assert.strictEqual(p.D, 4);
  assert.strictEqual(p.wage, 1123500 - 10700 * 16);
});

test('지각·조퇴 분은 그날 근무시간을 넘을 수 없고, 근무일이 아닌 날에는 넣을 수 없다', () => {
  const { call } = setup();
  assert.throws(() => call('entry.add', { pid: 'P001', from: '2027-02-03', kind: '지각', minutes: 840 }), /근무시간\(4시간\)보다 길어요/);
  assert.throws(() => call('entry.add', { pid: 'P001', from: '2027-02-06', kind: '지각', minutes: 10 }), /근무일이 아니에요/);
  call('entry.add', { pid: 'P001', from: '2027-02-03', kind: '지각', minutes: 30, basis: '근태신청서' });
});

test('병가 10일, 연가 최대일수를 넘으면 확정 전에 걸린다', () => {
  const t = tiny({ now: '2027-06-01T10:00:00+09:00' });
  t.call('entry.add', { pid: t.pid, from: '2027-05-03', to: '2027-05-21', kind: '병가', reason: '입원', basis: '진단서' });
  const may = t.call('month', { ym: '2027-05' });
  assert.ok(may.flags.some((f) => f.code === 'SICK_OVER'), JSON.stringify(may.flags));
  assert.strictEqual(may.canClose.ok, false);
  // 연가: 1.1~12.31 참여자는 최대 11일. 4월까지 발생 3일(1·2·3월 개근)
  const t2 = tiny({ now: '2027-05-03T10:00:00+09:00' });
  t2.call('entry.add', { pid: t2.pid, from: '2027-04-05', to: '2027-04-09', kind: '연가', reason: '', basis: '근태신청서' });
  const apr = t2.call('month', { ym: '2027-04' });
  assert.ok(apr.notes.some((n) => /연가 5일 사용 · 지금까지 발생 3일/.test(n.text)), JSON.stringify(apr.notes));
  assert.strictEqual(apr.flags.length, 0);
  t2.call('entry.add', { pid: t2.pid, from: '2027-04-12', to: '2027-04-20', kind: '연가', reason: '', basis: '근태신청서' });
  assert.ok(t2.call('month', { ym: '2027-04' }).flags.some((f) => f.code === 'LEAVE_OVER'));
});

test('복지일자리: 연가는 넣을 수 없고, 근무일정이 월 56시간을 넘으면 걸린다', () => {
  const t = tiny({ now: '2027-04-01T10:00:00+09:00', type: '복지', day: '09:00-14:00', days: ['월', '수', '금'] });
  assert.throws(() => t.call('entry.add', { pid: t.pid, from: '2027-03-03', kind: '연가' }), /복지일자리는 연가가 없어요/);
  const mar = t.call('month', { ym: '2027-03' });
  assert.ok(mar.flags.some((f) => f.code === 'HOURS' && /월 56시간/.test(f.text)), JSON.stringify(mar.flags));
});

test('주 소정근로시간이 사업유형 기준과 다르면 걸린다(주 15시간 미만, 12월 단축)', () => {
  const t = tiny({ now: '2027-04-01T10:00:00+09:00', days: ['월', '수', '금'] }); // 주 12시간
  const mar = t.call('month', { ym: '2027-03' });
  assert.ok(mar.flags.some((f) => f.code === 'HOURS' && /주 12시간/.test(f.text)), JSON.stringify(mar.flags));
  // 12월: 평소 일정(주 20시간) 그대로면 걸리고, 주 19시간 일정을 넣으면 풀린다
  const d = tiny({ now: '2028-01-03T10:00:00+09:00' });
  assert.ok(d.call('month', { ym: '2027-12' }).flags.some((f) => f.code === 'HOURS' && /12월/.test(f.text)));
  const day = '09:00-13:30 휴게30';
  d.call('schedule.add', { pid: d.pid, from: '2027-12-01', days: { '월': day, '화': day, '수': day, '목': day, '금': '09:00-12:00' } });
  const dec = d.call('month', { ym: '2027-12' });
  assert.deepStrictEqual(dec.flags.filter((f) => f.code === 'HOURS'), []);
  assert.strictEqual(dec.pay[0].wage, 1059300);
});

test('앞 달을 다시 열어 고친 것이 이미 확정된 다음 달을 바꾸면 막는다', () => {
  // 2027-03-31(수)이 든 주의 일요일은 4월 4일 — 3월 30일 결근은 4월 첫 주휴를 없앤다
  const t = tiny({ now: '2027-05-03T10:00:00+09:00' });
  t.call('close', { ym: '2027-03', confirm: true });
  t.call('close', { ym: '2027-04', confirm: true });
  t.call('reopen', { ym: '2027-03', reason: '3월 결근 누락 정정' });
  assert.throws(() => t.call('entry.add', { pid: t.pid, from: '2027-03-30', kind: '결근', reason: '무단 결근' }), /확정된 2027년 4월/);
  // 4월과 무관한 3월 10일 결근은 들어간다
  t.call('entry.add', { pid: t.pid, from: '2027-03-10', kind: '결근', reason: '무단 결근' });
  assert.strictEqual(t.call('month', { ym: '2027-04' }).changedSinceLock.length, 0);
});

test('사업유형·확인 방식 변경이 확정된 달을 바꾸지 않는다', () => {
  const { call } = setup();
  assert.throws(() => call('person.save', { id: 'P001', fields: { '사업유형': '전일제' } }), /새 참여자로 등록/);
  // 정민서(2.15 참여, 종이 일지)는 1월 명단에 없어 1월과 무관. 3월 2일부터 앱으로 바꾼다.
  call('person.save', { id: 'P005', fields: { '체크방식': '배치기관' }, methodFrom: '2027-03-02' });
  const feb = call('month', { ym: '2027-02' });
  assert.ok(!feb.flags.some((f) => f.pid === 'P005'), JSON.stringify(feb.flags)); // 2월은 종이 일지 그대로
  const mar = call('person', { pid: 'P005', ym: '2027-03' });
  assert.strictEqual(mar.row.days.find((d) => d.date === '2027-03-02').status, '오늘');
});

test('참여자 상태: 아무 값이나 넣을 수 없고, 확정 기록이 있으면 지울 수 없다', () => {
  const staff = setup('2027-03-02T10:00:00+09:00', '담당자');
  assert.throws(() => staff.call('person.save', { id: 'P001', fields: { '상태': '삭제' } }), /관리자 권한/);
  assert.throws(() => staff.call('person.save', { id: 'P001', fields: { '상태': '아무거나' } }), /상태는/);
  const admin = setup();
  assert.throws(() => admin.call('person.save', { id: 'P001', fields: { '상태': '삭제' } }), /지울 수 없어요/);
});

test('공제 저장은 한 사람이라도 틀리면 아무도 저장하지 않고, 실지급액이 음수면 확정할 수 없다', () => {
  const { call, repo } = setup();
  const before = JSON.stringify(repo.all('월정산'));
  assert.throws(() => call('settle.save', { ym: '2027-02', items: [
    { pid: 'P001', values: { '국민연금': '50000' } }, { pid: 'P002', values: { '국민연금': '오만원' } }
  ] }), /박서준 · 국민연금/);
  assert.strictEqual(JSON.stringify(repo.all('월정산')), before);
  call('settle.save', { ym: '2027-02', items: [{ pid: 'P001', values: { '소득세': '5000000' } }] });
  const feb = call('month', { ym: '2027-02' });
  assert.ok(feb.canClose.blockers.some((b) => /김하늘의 실지급액이 0원보다 작아요/.test(b)), feb.canClose.blockers.join('|'));
});

test('없는 연월·날짜는 받지 않는다', () => {
  const { call } = setup();
  assert.throws(() => call('close', { ym: '2027-00' }), /연월 형식/);
  assert.throws(() => call('month', { ym: '0000-01' }), /연월 형식/);
  assert.throws(() => call('entry.add', { pid: 'P001', from: '2027-02-30', kind: '연가' }), /날짜를 확인/);
  assert.throws(() => call('doc', { kind: '<script>', ym: '2027-02' }), /알 수 없는 서식/);
});

test('전산시스템 입력표는 확정한 달만 복사할 수 있다', () => {
  const { call } = setup();
  assert.throws(() => call('system', { ym: '2027-02' }), /확정한 뒤/);
  const t = call('system', { ym: '2027-01' });
  // 임금 − 4대보험 − 소득세 + 환급·환수 = 실지급액
  t.rows.forEach((r) => assert.strictEqual(r[7] - r[8] - r[9] + r[10], r[11]));
});

test('서식18: 기간에 일수·시간이 들어가고, 출퇴근 기록으로 잡힌 지각도 신청서가 나온다', () => {
  const { call } = setup();
  const sick = call('doc', { kind: '18', ym: '2027-02', pid: 'P003' });
  assert.match(sick, /2027\. 2\. 18\. ~ 2027\. 2\. 19\. \( 2일 8시간 \)/);
  const late = call('doc', { kind: '18', ym: '2027-02', pid: 'P004' });
  assert.match(late, /■ 지각/);
  assert.match(late, /\( 25분 \)/);
});

test('서식20: 소득세·환급환수가 있으면 실지급액이 어떻게 나왔는지 적힌다', () => {
  const { call } = setup();
  const l = call('doc', { kind: '20', ym: '2027-01' });
  assert.match(l, /실지급액 = 보수월액 − 4대보험 공제액 − 소득세/);
});

test('감사로그: 배치기관·관리자·휴일 변경에 전 값이 남는다', () => {
  const { call, repo } = setup();
  call('site.save', { id: 'S001', fields: { '이름': '새 이름', '담당자': '', '담당자메일': '', '담당자전화': '', '상태': '사용' } });
  call('admin.save', { email: 'staff@example.org', name: '이지원', role: '관리자', state: '사용' });
  call('holiday.remove', { date: '2027-03-01' });
  const log = repo.all('감사로그').slice(-3).map((r) => r['행동'] + '|' + r['내용']);
  assert.match(log[0], /배치기관 수정\|.*이름: .+ → 새 이름/);
  assert.match(log[1], /관리자 변경\|.+ → 이지원 · 관리자 · 사용/);
  assert.match(log[2], /휴일 삭제\|삼일절/);
});

test('휴일 한꺼번에 넣기: 확정된 달의 날짜는 건너뛴다', () => {
  const { call } = setup();
  call('holiday.remove', { date: '2027-03-01' });
  const r = call('holiday.add', { items: [{ date: '2027-01-15', name: '임시' }, { date: '2027-03-01', name: '삼일절' }] });
  assert.strictEqual(r.added, 1);
  assert.deepStrictEqual(r.skipped, ['2027-01-15']);
});
