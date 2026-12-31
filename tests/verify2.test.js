// 두 번째 독립 검증(2026-12-10)에서 나온 문제들이 다시 생기지 않는지 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { loadShared, plain } = require('../tools/gas-loader');
const seed = require('../tools/seed');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js
const D4 = '09:00-13:30 휴게30'; // 4시간
const WEEK = ['월', '화', '수', '목', '금'];

function ctxFor(repo, now, role = '관리자') {
  return {
    repo, now: Date.parse(now), user: { email: 'staff@example.org', name: '이지원', role }, owner: 'owner@example.org',
    lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex')
  };
}
function setup(now = '2027-03-02T10:00:00+09:00') {
  const { repo } = seed.makeRepo(G);
  const ctx = ctxFor(repo, now);
  const call = (a, p) => plain(G.AdminService.handle(ctx, a, p));
  return { repo, ctx, call };
}
function days(cell, names = WEEK) { const d = {}; names.forEach((w) => { d[w] = cell; }); return d; }
/** 종이 일지(수기) 참여자 한 명만 있는 작은 장부. schedule 을 주지 않으면 시작일부터 월~금 4시간 */
function tiny({ now, type = '시간제', start = '2027-01-01', end = '', schedule }) {
  const repo = G.Repo.MemoryRepo({});
  const ctx = ctxFor(repo, now);
  const call = (a, p) => plain(G.AdminService.handle(ctx, a, p));
  const p = call('person.save', { fields: { '이름': '한결', '사업유형': type, '참여시작일': start, '참여종료일': end, '체크방식': '수기' } });
  (schedule || [{ from: start, days: days(D4) }]).forEach((s) => call('schedule.add', { pid: p.id, from: s.from, days: s.days }));
  return { repo, ctx, call, pid: p.id, at: (t) => { ctx.now = Date.parse(t); } };
}
const flagsOf = (m, code) => m.flags.filter((f) => f.code === code);

test('복지일자리는 지각·조퇴를 연가에서 뺄 수 없다(연가가 없다) — 임금에서 공제한다', () => {
  const t = tiny({ now: '2027-03-02T10:00:00+09:00', type: '복지', schedule: [{ from: '2027-01-01', days: days('09:00-12:30', ['월', '화', '수', '목']) }] });
  t.call('entry.add', { pid: t.pid, from: '2027-02-03', kind: '지각', minutes: 120, reason: '병원' });
  assert.throws(() => t.call('settle.save', { ym: '2027-02', items: [{ pid: t.pid, values: { '지각처리': '연가' } }] }), /연가가 없어요/);
  // 시트에 직접 '연가'라고 적어도 정하지 않은 것으로 본다
  t.repo.append('월정산', [{ '연월': '2027-02', '참여자ID': t.pid, '지각처리': '연가' }]);
  const m = t.call('month', { ym: '2027-02' });
  const late = flagsOf(m, 'LATE');
  assert.strictEqual(late.length, 1);
  assert.strictEqual(late[0].only, '공제');
  assert.strictEqual(m.canClose.ok, false);
  t.call('settle.save', { ym: '2027-02', items: [{ pid: t.pid, values: { '지각처리': '공제' } }] });
  const m2 = t.call('month', { ym: '2027-02' });
  assert.strictEqual(m2.pay[0].wage, 577800); // 56시간 599,200 − 2시간 21,400
  assert.deepStrictEqual(m2.flags, []);
});

test('남은 연가가 없으면 지각·조퇴를 연가에서 뺄 수 없다', () => {
  const t = tiny({ now: '2027-11-02T10:00:00+09:00' });
  ['2027-02-03', '2027-03-03', '2027-04-07', '2027-05-06', '2027-06-02', '2027-07-07', '2027-08-04', '2027-09-01', '2027-10-06', '2027-10-13', '2027-10-20']
    .forEach((d) => t.call('entry.add', { pid: t.pid, from: d, kind: '연가', basis: '근태신청서' }));
  t.call('entry.add', { pid: t.pid, from: '2027-10-27', kind: '지각', minutes: 180, reason: '늦잠' });
  t.call('settle.save', { ym: '2027-10', items: [{ pid: t.pid, values: { '지각처리': '연가' } }] });
  const m = t.call('month', { ym: '2027-10' });
  const over = flagsOf(m, 'LEAVE_OVER');
  assert.strictEqual(over.length, 1, JSON.stringify(m.flags));
  assert.strictEqual(over[0].only, '공제');
  assert.match(over[0].text, /남은 연가가 없어요/);
  t.call('settle.save', { ym: '2027-10', items: [{ pid: t.pid, values: { '지각처리': '공제' } }] });
  const m2 = t.call('month', { ym: '2027-10' });
  assert.deepStrictEqual(flagsOf(m2, 'LEAVE_OVER'), []);
  assert.strictEqual(m2.pay[0].wage, 1123500 - 32100);
});

test('지침 예시: 연가 11일을 당겨 쓰고 12월에 하루 결근 → 12월 임금에서 2일분 165,120원을 더 뺀다', () => {
  const t = tiny({
    now: '2027-01-04T10:00:00+09:00', type: '전일제', start: '2026-01-01',
    schedule: [
      { from: '2026-01-01', days: days('09:00-18:00 휴게60') },
      { from: '2026-12-01', days: Object.assign(days('09:00-18:00 휴게60', ['월', '화', '수', '목']), { '금': '09:00-15:30 휴게60' }) } // 12월 주 37.5시간
    ]
  });
  ['2026-02-04', '2026-03-04', '2026-04-01', '2026-05-06', '2026-06-10', '2026-07-01', '2026-08-05', '2026-09-02', '2026-10-07', '2026-11-04', '2026-11-18']
    .forEach((d) => t.call('entry.add', { pid: t.pid, from: d, kind: '연가', basis: '근태신청서' }));
  t.call('entry.add', { pid: t.pid, from: '2026-12-10', kind: '결근', reason: '무단 결근' });
  const m = t.call('month', { ym: '2026-12' });
  assert.deepStrictEqual(m.flags, []);
  const p = m.pay[0];
  // 12월 결근: 8시간 + 주휴 7.5시간 = 159,960원. 여기에 발생하지 않은 연가 1일(11.18) 8시간 + 그 주 주휴 8시간 = 165,120원
  assert.strictEqual(p.wage, 2022720 - 159960 - 165120);
  assert.strictEqual(p.wage, 1697640);
  assert.match(p.formula, /= 1,697,640원$/);
  assert.ok(p.lines.some((l) => /연가 초과 사용\(결근 처리\) 16시간 = 165,120원/.test(l.text)), JSON.stringify(p.lines));
  assert.ok(m.notes.some((n) => /연가 정산/.test(n.text) && /11\.18/.test(n.text)), JSON.stringify(m.notes));
  // 11월에는 아직 당겨쓰기 안내만 있고 임금은 그대로
  assert.strictEqual(t.call('month', { ym: '2026-11' }).pay[0].wage, 2156880);
  // 확정하면 정산한 값이 그대로 잠긴다
  t.call('close', { ym: '2026-12', confirm: true, stamp: m.stamp });
  const locked = t.call('month', { ym: '2026-12' });
  assert.strictEqual(locked.pay[0].wage, 1697640);
  assert.deepStrictEqual(locked.changedSinceLock, []);
});

test('연가를 쓴 뒤 참여종료일이 당겨져 최대일수를 넘어도 마지막 달이 막히지 않고 정산된다', () => {
  const t = tiny({ now: '2027-07-02T10:00:00+09:00' });
  ['2027-02-03', '2027-02-10', '2027-03-03', '2027-03-10', '2027-04-07', '2027-05-06']
    .forEach((d) => t.call('entry.add', { pid: t.pid, from: d, kind: '연가', basis: '근태신청서' }));
  ['2027-01', '2027-02', '2027-03', '2027-04', '2027-05'].forEach((ym) => t.call('close', { ym, confirm: true }));
  t.call('person.save', { id: t.pid, fields: { '참여종료일': '2027-06-30', '상태': '종료' } });
  const m = t.call('month', { ym: '2027-06' });
  assert.deepStrictEqual(m.flags, []);
  assert.strictEqual(m.canClose.ok, true, JSON.stringify(m.canClose));
  // 최대 5일인데 6일 사용 → 마지막에 쓴 5.6(목) 하루가 결근이 된다: 4시간 + 주휴 4시간 = 85,600원
  assert.strictEqual(m.pay[0].wage, 1123500 - 85600);
  t.call('close', { ym: '2027-06', confirm: true, stamp: m.stamp });
  // 확정된 5월은 그대로다
  assert.deepStrictEqual(t.call('month', { ym: '2027-05' }).changedSinceLock, []);
  assert.strictEqual(t.call('month', { ym: '2027-05' }).pay[0].wage, 1123500);
});

test('근무시간이 같아도 시작·끝 시각을 바꾸는 일정은 확정된 달에 넣을 수 없다', () => {
  const { call } = setup();
  assert.throws(() => call('schedule.add', { pid: 'P004', from: '2027-01-04', days: days('08:30-13:00 휴게30') }), /확정된 2027년 1월/);
  assert.deepStrictEqual(call('month', { ym: '2027-01' }).changedSinceLock, []);
});

test('첫 일정보다 이른 일정을 넣어 앞선 확정 달을 바꿀 수 없다', () => {
  const t = tiny({ now: '2027-03-02T10:00:00+09:00', schedule: [{ from: '2027-02-03', days: days(D4) }] });
  t.call('close', { ym: '2027-01', confirm: true });
  const before = t.call('month', { ym: '2027-01' }).pay[0];
  assert.throws(() => t.call('schedule.add', { pid: t.pid, from: '2027-02-01', days: days('09:00-14:30 휴게30', ['월', '화', '수', '목']) }), /확정된 2027년 1월/);
  const after = t.call('month', { ym: '2027-01' });
  assert.deepStrictEqual(after.changedSinceLock, []);
  assert.strictEqual(after.pay[0].wage, before.wage);
});

test('확정 사본(월보수·마감 시트)을 시트에서 직접 고치면 알린다', () => {
  for (const tamper of [
    (repo) => { const r = repo.all('월보수').find((x) => x['연월'] === '2027-01' && x['참여자ID'] === 'P002'); repo.update('월보수', r._row, { '이름': '다른 이름' }); },
    (repo) => { const r = repo.all('월보수').find((x) => x['연월'] === '2027-01' && x['참여자ID'] === 'P002'); repo.update('월보수', r._row, { '산식': '1,123,500원' + ' ' }); repo.update('월보수', r._row, { '근거': '{}' }); },
    (repo) => { const r = repo.all('마감').find((x) => x['연월'] === '2027-01'); repo.update('마감', r._row, { '임금지급일': '2027-02-25' }); },
    (repo) => { const r = repo.all('마감').find((x) => x['연월'] === '2027-01'); repo.update('마감', r._row, { '확정자': '다른 사람' }); }
  ]) {
    const { call, repo } = setup();
    assert.deepStrictEqual(call('month', { ym: '2027-01' }).changedSinceLock, []);
    tamper(repo);
    const jan = call('month', { ym: '2027-01' });
    assert.ok(jan.changedSinceLock.some((c) => /확정 사본\(월보수·마감 시트\)/.test(c.what.join(' '))), JSON.stringify(jan.changedSinceLock));
  }
});

test('마감 시트의 상태 칸을 지워도 잠금이 풀리지 않는다', () => {
  const { call, repo } = setup();
  const r = repo.all('마감').find((x) => x['연월'] === '2027-01');
  repo.update('마감', r._row, { '상태': '' });
  const jan = call('month', { ym: '2027-01' });
  assert.strictEqual(jan.locked, true);
  assert.ok(jan.changedSinceLock.some((c) => /상태 칸/.test(c.what.join(' '))));
  assert.throws(() => call('entry.add', { pid: 'P001', from: '2027-01-12', kind: '결근', reason: '무단 결근' }), /확정되어/);
  // 화면에서 사유를 적고 풀면 풀린다
  call('reopen', { ym: '2027-01', reason: '1월 결근 누락 정정' });
  assert.strictEqual(call('month', { ym: '2027-01' }).locked, false);
});

test('확정 화면을 연 뒤에 기록이 바뀌면 그 화면으로는 확정되지 않는다', () => {
  const t = tiny({ now: '2027-03-02T10:00:00+09:00' });
  const seen = t.call('month', { ym: '2027-02' });
  assert.strictEqual(seen.totals.wage, 1123500);
  // 다른 사람이 그 사이 결근과 소득세를 넣었다
  t.call('entry.add', { pid: t.pid, from: '2027-02-22', to: '2027-02-26', kind: '결근', reason: '무단 결근' });
  assert.throws(() => t.call('close', { ym: '2027-02', confirm: true, stamp: seen.stamp }), /화면을 연 뒤에/);
  assert.strictEqual(t.call('month', { ym: '2027-02' }).locked, false);
  const fresh = t.call('month', { ym: '2027-02' });
  t.call('settle.save', { ym: '2027-02', items: [{ pid: t.pid, values: { '소득세': 33000 } }] });
  assert.throws(() => t.call('close', { ym: '2027-02', confirm: true, stamp: fresh.stamp }), /화면을 연 뒤에/);
  const now = t.call('month', { ym: '2027-02' });
  const r = t.call('close', { ym: '2027-02', confirm: true, stamp: now.stamp });
  assert.strictEqual(r.version, 1);
  const locked = t.call('month', { ym: '2027-02' });
  assert.strictEqual(locked.totals.wage, now.totals.wage);
  assert.strictEqual(locked.totals.net, now.totals.net);
});

test('근무시간 기준은 근무일정 줄마다 본다 — 같은 시간으로 바꾸는 것은 걸리지 않고, 중간 주만 줄인 일정은 걸린다', () => {
  // 월~금 4시간 → 4.5(월)부터 월~목 5시간(둘 다 주 20시간)
  const a = tiny({ now: '2027-07-02T10:00:00+09:00', schedule: [{ from: '2027-01-01', days: days(D4) }, { from: '2027-04-05', days: days('09:00-14:30 휴게30', ['월', '화', '수', '목']) }] });
  assert.deepStrictEqual(flagsOf(a.call('month', { ym: '2027-04' }), 'HOURS'), []);
  // 수요일(6.30)부터 바꿔도 두 일정이 각각 기준과 같으면 된다
  const b = tiny({ now: '2027-07-02T10:00:00+09:00', schedule: [{ from: '2027-01-01', days: days(D4) }, { from: '2027-06-28', days: days('09:00-14:30 휴게30', ['월', '화', '수', '목']) }] });
  assert.deepStrictEqual(flagsOf(b.call('month', { ym: '2027-06' }), 'HOURS'), []);
  // 3.8~3.21만 주 12시간, 앞뒤 주는 20시간
  const c = tiny({ now: '2027-04-02T10:00:00+09:00', schedule: [{ from: '2027-01-01', days: days(D4) }, { from: '2027-03-08', days: days(D4, ['월', '수', '금']) }, { from: '2027-03-22', days: days(D4) }] });
  const hc = flagsOf(c.call('month', { ym: '2027-03' }), 'HOURS');
  assert.strictEqual(hc.length, 1);
  assert.match(hc[0].text, /3\.8\(월\)부터 적용한 근무일정이 주 12시간/);
});

test('11월 말에 참여한 사람에게 12월 일정만 있으면 11월 일정을 따로 넣으라고 알린다', () => {
  const dec = Object.assign(days(D4, ['월', '화', '수', '목']), { '금': '09:00-12:00' }); // 주 19시간
  const t = tiny({ now: '2028-01-03T10:00:00+09:00', start: '2027-11-29', schedule: [{ from: '2027-12-01', days: dec }] });
  const nov = flagsOf(t.call('month', { ym: '2027-11' }), 'HOURS');
  assert.strictEqual(nov.length, 1);
  assert.match(nov[0].text, /이달에 적용할 근무일정이 없어/);
  t.call('schedule.add', { pid: t.pid, from: '2027-11-29', days: days(D4) });
  assert.deepStrictEqual(flagsOf(t.call('month', { ym: '2027-11' }), 'HOURS'), []);
  assert.deepStrictEqual(flagsOf(t.call('month', { ym: '2027-12' }), 'HOURS'), []);
});

test('복지일자리: 월 56시간을 넘는 달은 근무 없는 날을 넣어 맞춘다', () => {
  const t = tiny({ now: '2027-04-02T10:00:00+09:00', type: '복지', schedule: [{ from: '2027-01-01', days: days('09:00-12:30', ['월', '화', '수', '목']) }] });
  const m = t.call('month', { ym: '2027-03' });
  const h = flagsOf(m, 'HOURS');
  assert.strictEqual(h.length, 1);
  assert.match(h[0].text, /66\.5시간/);
  assert.match(h[0].text, /근무 없는 날/);
  assert.match(m.pay[0].formula, /월 상한 599,200원/);
  assert.throws(() => t.call('entry.add', { pid: t.pid, from: '2027-03-29', to: '2027-03-31', kind: '휴무' }), /사유/);
  t.call('entry.add', { pid: t.pid, from: '2027-03-29', to: '2027-03-31', kind: '휴무', reason: '월 56시간 근무일 조정' });
  const m2 = t.call('month', { ym: '2027-03' });
  assert.deepStrictEqual(m2.flags, []);
  assert.strictEqual(m2.pay[0].A, 56);
  assert.strictEqual(m2.pay[0].wage, 599200);
  assert.strictEqual(m2.pay[0].formula, '56시간 × 10,700원 = 599,200원');
  // 월 임금을 받는 유형에는 쓸 수 없다(결근 공제를 피하는 데 쓰이지 않게)
  const s = tiny({ now: '2027-04-02T10:00:00+09:00' });
  assert.throws(() => s.call('entry.add', { pid: s.pid, from: '2027-03-29', kind: '휴무', reason: '조정' }), /복지일자리/);
});

test('확정된 달의 참여자 화면은 확정본 임금을 보여 주고, 지금 기록과 다르면 알린다', () => {
  const { call, repo } = setup();
  repo.append('근태입력', [{ '입력ID': 'EX1', '참여자ID': 'P002', '시작일': '2027-01-12', '종료일': '2027-01-12', '종류': '결근', '사유': '시트에 직접 넣음', '입력자': '?', '입력시각': '2027-02-20 09:00:00' }]);
  const v = call('person', { pid: 'P002', ym: '2027-01' });
  assert.strictEqual(v.locked, true);
  assert.strictEqual(v.row.pay.wage, 1123500);
  assert.ok(v.row.changed.length > 0);
  assert.match(v.row.changed.join(' '), /임금 1,123,500원 → /);
});

test('시트에 손으로 적은 날짜도 읽고, 읽을 수 없는 날짜는 조용히 빠지지 않고 확인 필요로 뜬다', () => {
  const { call, repo } = setup();
  const p1 = repo.all('참여자').find((x) => x['참여자ID'] === 'P001');
  repo.update('참여자', p1._row, { '참여시작일': '2027. 1. 1' });
  repo.append('휴일', [{ '날짜': '2027/02/22', '이름': '임시 휴일', '종류': '지자체지정' }]);
  const feb = call('month', { ym: '2027-02' });
  assert.strictEqual(feb.totals.count, 6);
  assert.deepStrictEqual(flagsOf(feb, 'DATA'), []);
  const day = call('person', { pid: 'P002', ym: '2027-02' }).row.days.find((d) => d.date === '2027-02-22');
  assert.strictEqual(day.status, '유급휴일');
  // 읽을 수 없는 값
  repo.update('참여자', p1._row, { '참여시작일': '2027.13.45' });
  repo.append('휴일', [{ '날짜': '삼일절', '이름': '삼일절', '종류': '공휴일' }]);
  const bad = call('month', { ym: '2027-02' });
  const data = flagsOf(bad, 'DATA');
  assert.strictEqual(data.length, 2, JSON.stringify(data));
  assert.match(data[0].text, /참여시작일 “2027\.13\.45”/);
  assert.strictEqual(bad.canClose.ok, false);
});

test('확정된 달의 서식은 기관명 설정을 바꿔도 그대로다', () => {
  const { call } = setup();
  const before = call('doc', { kind: '21', ym: '2027-01' });
  assert.ok(before.includes(G.Brand.org || '○○장애인복지관'));
  call('setting.save', { key: '기관명', value: '다른 복지관' });
  assert.strictEqual(call('doc', { kind: '21', ym: '2027-01' }), before);
  assert.match(call('doc', { kind: '21', ym: '2027-02' }), /다른 복지관/);
  assert.deepStrictEqual(call('month', { ym: '2027-01' }).changedSinceLock, []);
});

test('산식 글자와 금액이 맞는다(근로일 5일 이하 + 지각 공제)', () => {
  const t = tiny({ now: '2027-03-02T10:00:00+09:00', start: '2027-02-22' });
  t.call('entry.add', { pid: t.pid, from: '2027-02-24', kind: '지각', minutes: 25, reason: '버스 지연' });
  t.call('settle.save', { ym: '2027-02', items: [{ pid: t.pid, values: { '지각처리': '공제' } }] });
  const p = t.call('month', { ym: '2027-02' }).pay[0];
  assert.strictEqual(p.wage, 252350);
  assert.strictEqual(p.formula, '1일 임금액 × (근로일 5 + 주휴일 1) = 256,800원 − 지각·조퇴 4,450원 = 252,350원');
});

test('단가 설정은 정수·범위를 확인하고, 확정된 달이 있으면 바꿀 수 없다', () => {
  const { call } = setup();
  assert.throws(() => call('setting.save', { key: '2028.시급', value: '10700.5' }), /소수점/);
  assert.throws(() => call('setting.save', { key: '2028.시급', value: '12345678901234567890' }), /범위/);
  assert.throws(() => call('setting.save', { key: '2028.시간제.주시간', value: '20.3' }), /0\.5시간 단위/);
  call('setting.save', { key: '2028.시급', value: '11,000' });
  // 1월은 모두 월 임금 그대로였어도 시급이 사본에 찍혀 있으므로 막는다
  assert.throws(() => call('setting.save', { key: '2027.시급', value: '11000' }), /확정된 2027년 1월/);
});

test('잠금을 푼 달도 보수대장에 초안으로 남는다', () => {
  const { call } = setup();
  call('reopen', { ym: '2027-01', reason: '1월 결근 누락 정정' });
  const html = call('doc', { kind: '20', ym: '2027-02' });
  assert.match(html, /1월 \(초안\)/);
  assert.match(html, /2월 \(초안\)/);
});

test('확정 중간에 실패해 남은 사본 줄은 참여자 삭제를 막지 않는다', () => {
  const t = tiny({ now: '2027-03-02T10:00:00+09:00', start: '2027-02-01' });
  const append = t.repo.append;
  t.repo.append = (name, rows) => { if (name === '마감') throw new Error('시간 초과'); return append(name, rows); };
  assert.throws(() => t.call('close', { ym: '2027-02', confirm: true }), /시간 초과/);
  t.repo.append = append;
  assert.strictEqual(t.repo.all('월보수').length, 1);
  t.call('person.save', { id: t.pid, fields: { '상태': '삭제' } });
  assert.strictEqual(t.call('month', { ym: '2027-02' }).totals.count, 0);
});

test('근태 신청서는 종이에 초안을 찍지 않는다(확정 전에 서명받는 서류)', () => {
  const { call } = setup();
  const html = call('doc', { kind: '18', ym: '2027-02' });
  assert.doesNotMatch(html, /class="draft"/);
  assert.match(html, /초안\(확정 전\)/); // 화면 위 띠에만
});

test('앞 달을 다시 열어 넣은 결근이 이미 확정된 마지막 달의 연가 정산을 바꾸면 막는다', () => {
  const t = tiny({ now: '2027-07-02T10:00:00+09:00', end: '2027-06-30' });
  ['2027-02-03', '2027-02-10', '2027-03-03', '2027-03-10', '2027-04-07'].forEach((d) => t.call('entry.add', { pid: t.pid, from: d, kind: '연가', basis: '근태신청서' }));
  ['2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06'].forEach((ym) => t.call('close', { ym, confirm: true }));
  assert.strictEqual(t.call('month', { ym: '2027-06' }).pay[0].wage, 1123500); // 최대 5일을 5일 사용 — 정산할 것 없음
  t.call('reopen', { ym: '2027-03', reason: '3월 결근 누락 정정' });
  // 3.17 결근 → 3월분 연가가 발생하지 않아 6월(마지막 달, 확정됨)에서 하루를 더 빼야 한다 → 6월을 먼저 풀어야 한다
  assert.throws(() => t.call('entry.add', { pid: t.pid, from: '2027-03-17', kind: '결근', reason: '무단 결근' }), /확정된 2027년 6월/);
  assert.deepStrictEqual(t.call('month', { ym: '2027-06' }).changedSinceLock, []);
});
