// 월 마감 전체 흐름: 확인 필요 → 근태 입력으로 해결 → 정산 → 확정·잠금 → 서식 → 잠금 해제
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { loadShared, plain } = require('../tools/gas-loader');
const seed = require('../tools/seed');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js

function setup(now = '2027-03-02T10:00:00+09:00', role = '관리자') {
  const { repo } = seed.makeRepo(G);
  const ctx = {
    repo, now: Date.parse(now), user: { email: 'staff@example.org', name: '이지원', role },
    lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex')
  };
  const call = (a, p) => plain(G.AdminService.handle(ctx, a, p));
  return { repo, ctx, call };
}

test('1월은 확정되어 있고 보수 사본이 남아 있다', () => {
  const { call, repo } = setup();
  const jan = call('month', { ym: '2027-01' });
  assert.strictEqual(jan.locked, true);
  assert.strictEqual(jan.pay.length, 5);
  assert.ok(jan.pay.every((p) => p.wage === 1123500), JSON.stringify(jan.pay.map((p) => [p.name, p.wage, p.formula])));
  assert.strictEqual(repo.all('월보수').length, 5);
  assert.strictEqual(jan.payDay, '2027-02-10');
});

test('2월 초안: 지침 산식대로 계산되고 확인 필요가 모인다', () => {
  const { call } = setup();
  const feb = call('month', { ym: '2027-02' });
  const byName = Object.fromEntries(feb.pay.map((p) => [p.name, p]));
  assert.strictEqual(byName['김하늘'].wage, 1037900);
  assert.strictEqual(byName['정민서'].wage, 609900);
  assert.strictEqual(byName['송민재'].wage, 866700);
  assert.strictEqual(byName['이도윤'].wage, 1123500); // 병가는 유급
  const codes = feb.flags.map((f) => f.name + ':' + f.code).sort();
  assert.deepStrictEqual(codes, ['박서준:NO_OUT', '송민재:NO_RECORD', '최유나:LATE']);
  assert.strictEqual(feb.canClose.ok, false);
  assert.strictEqual(feb.docs.received, 4);
  assert.strictEqual(feb.payDay, '2027-03-10');
});

test('지각은 자동으로 분을 세고, 처리 방식을 정하면 확인 필요에서 빠진다', () => {
  const { call } = setup();
  const p = call('person', { ym: '2027-02', pid: 'P004' });
  assert.strictEqual(p.row.lateTotal, 40);
  call('settle.save', { ym: '2027-02', items: [{ pid: 'P004', values: { '지각처리': '연가' } }] });
  const feb = call('month', { ym: '2027-02' });
  assert.ok(!feb.flags.some((f) => f.code === 'LATE'));
  assert.strictEqual(feb.pay.find((x) => x.name === '최유나').wage, 1123500);
  // 공제로 바꾸면 40분 × 10,700/60 = 7,133.3 → 7,130원
  call('settle.save', { ym: '2027-02', items: [{ pid: 'P004', values: { '지각처리': '공제' } }] });
  const f2 = call('month', { ym: '2027-02' });
  assert.strictEqual(f2.pay.find((x) => x.name === '최유나').wage, 1123500 - 7130);
});

test('근태 입력으로 해결 → 사유 없으면 거절, 취소는 사유와 함께 남는다', () => {
  const { call, repo } = setup();
  assert.throws(() => call('entry.add', { pid: 'P002', from: '2027-02-17', kind: '퇴근시각', time: '13:30' }), /사유/);
  call('entry.add', { pid: 'P002', from: '2027-02-17', kind: '퇴근시각', time: '13:30', reason: '배치기관 확인: 정시 퇴근' });
  const r = call('entry.add', { pid: 'P006', from: '2027-02-10', kind: '결근', reason: '무단 결근(본인 통화)' });
  let feb = call('month', { ym: '2027-02' });
  assert.ok(!feb.flags.some((f) => f.code === 'NO_OUT' || f.code === 'NO_RECORD'));
  // 송민재 2.10 결근 → 그 주 주휴 미발생 → 4h + 4h 더 빠짐
  assert.strictEqual(feb.pay.find((x) => x.name === '송민재').wage, 866700 - 10700 * 8);
  call('entry.cancel', { id: r.id, reason: '연가 신청서 확인' });
  call('entry.add', { pid: 'P006', from: '2027-02-10', kind: '연가', reason: '개인 사정', basis: '근태신청서 2.9' });
  feb = call('month', { ym: '2027-02' });
  assert.strictEqual(feb.pay.find((x) => x.name === '송민재').wage, 866700);
  const canceled = repo.all('근태입력').find((e) => e['입력ID'] === r.id);
  assert.ok(canceled['취소시각'] && canceled['취소사유'] === '연가 신청서 확인');
  assert.ok(repo.all('감사로그').some((a) => a['행동'] === '근태 입력 취소'));
});

test('확정 → 잠금 → 바꾸기 거절 → 관리자 해제 → 다시 확정하면 버전 2', () => {
  const { call, repo, ctx } = setup();
  assert.throws(() => call('close', { ym: '2027-02' }), /확인 필요/);
  call('entry.add', { pid: 'P002', from: '2027-02-17', kind: '퇴근시각', time: '13:30', reason: '배치기관 확인' });
  call('entry.add', { pid: 'P006', from: '2027-02-10', kind: '연가', reason: '개인 사정', basis: '근태신청서' });
  call('settle.save', { ym: '2027-02', items: [{ pid: 'P004', values: { '지각처리': '연가' } }] });
  assert.throws(() => call('close', { ym: '2027-02' }), /근무상황일지/);
  const res = call('close', { ym: '2027-02', confirm: true });
  assert.strictEqual(res.version, 1);
  const feb = call('month', { ym: '2027-02' });
  assert.strictEqual(feb.locked, true);
  assert.strictEqual(feb.totals.wage, 1037900 + 1123500 * 3 + 609900 + 866700);
  assert.throws(() => call('entry.add', { pid: 'P001', from: '2027-02-05', kind: '연가' }), /확정/);
  assert.throws(() => call('settle.save', { ym: '2027-02', items: [{ pid: 'P001', values: { '소득세': 100 } }] }), /확정/);
  ctx.user.role = '담당자';
  assert.throws(() => call('reopen', { ym: '2027-02', reason: '소득세 정정 필요' }), /관리자/);
  ctx.user.role = '관리자';
  assert.throws(() => call('reopen', { ym: '2027-02', reason: '정정' }), /구체적/);
  call('reopen', { ym: '2027-02', reason: '소득세 정정 필요(세무서 안내)' });
  call('settle.save', { ym: '2027-02', items: [{ pid: 'P001', values: { '소득세': 1200 } }] });
  const res2 = call('close', { ym: '2027-02', confirm: true });
  assert.strictEqual(res2.version, 2);
  assert.strictEqual(repo.all('월보수').filter((r) => r['연월'] === '2027-02').length, 12); // v1 6줄 + v2 6줄 (지우지 않음)
  const after = call('month', { ym: '2027-02' });
  assert.strictEqual(after.pay.find((x) => x.name === '김하늘').net, 1037900 - (56150 + 40380 + 5610 + 11230) - 1200);
});

test('끝나지 않은 달은 확정할 수 없다', () => {
  const { call } = setup('2027-02-20T10:00:00+09:00');
  const feb = call('month', { ym: '2027-02' });
  assert.ok(feb.canClose.blockers.some((b) => b.includes('아직 끝나지')));
});

test('서식: 근무상황일지·임금명세서·보수대장·근태신청서·전산표가 만들어진다', () => {
  const { call } = setup();
  const w = call('doc', { kind: '17-1', ym: '2027-02', pid: 'P001' });
  assert.match(w, /근무상황일지/);
  assert.match(w, /결근/);
  assert.match(w, /초안/);
  const s = call('doc', { kind: '21', ym: '2027-01', pid: 'P001' });
  assert.match(s, /임금명세서/);
  assert.match(s, /1,123,500 원/);
  assert.doesNotMatch(s, /class="draft"/); // 1월은 확정본
  const l = call('doc', { kind: '20', ym: '2027-02' });
  assert.match(l, /보수대장/);
  assert.match(l, /2월 \(초안\)/);
  const f = call('doc', { kind: '18', ym: '2027-02', pid: 'P003' });
  assert.match(f, /■ 병가/);
  const t = call('system', { ym: '2027-01' });
  assert.strictEqual(t.rows.length, 5);
  assert.match(t.tsv.split('\n')[0], /성명\t생년월일/);
});

test('서류 점검: 점검표 항목을 자동으로 확인한다', () => {
  const { call } = setup();
  const r = call('inspection', { ym: '2027-02' });
  const item = (t) => r.month.items.find((i) => i.title.startsWith(t));
  assert.strictEqual(item('월별 근무상황일지').status, 'warn');
  assert.strictEqual(item('월별 근무상황일지').value, '4 / 6');
  assert.strictEqual(item('휴게시간').status, 'ok');
  // 최유나의 지각 2건은 출퇴근 기록으로만 잡혀 근태 신청서 근거가 아직 없다
  assert.strictEqual(item('연가·조퇴·공가').status, 'warn');
  assert.ok(item('연가·조퇴·공가').detail.some((t) => /최유나 · 2\.3\(수\) 지각 25분/.test(t)), item('연가·조퇴·공가').detail.join('|'));
  assert.strictEqual(item('월 마감 확정').status, 'todo');
  assert.strictEqual(r.year.months[0].state, '확정');
  assert.strictEqual(r.year.months[0].system, true);
  assert.strictEqual(r.year.months[0].wage, 1123500 * 5);
  assert.strictEqual(r.year.spent, 1123500 * 5);
  assert.strictEqual(r.year.execution, 7);
  assert.strictEqual(r.year.months[1].state, '초안');
  assert.strictEqual(r.year.months[2].state, '진행 중');
});

test('휴게시간이 없는 일정은 점검에서 걸린다', () => {
  const { call } = setup();
  call('schedule.add', { pid: 'P002', from: '2027-03-01', days: { '월': '09:00-13:00', '수': '4' } });
  const r = call('inspection', { ym: '2027-03' });
  const rest = r.month.items.find((i) => i.title.startsWith('휴게시간'));
  assert.strictEqual(rest.status, 'warn');
  assert.ok(rest.detail.some((d) => d.includes('30분 이상')));
  assert.ok(rest.detail.some((d) => d.includes('적혀 있지 않아요')));
});

test('참여자 등록·수정과 확정된 달 보호', () => {
  const { call } = setup();
  const r = call('person.save', { fields: { '이름': '한지우', '사업유형': '시간제', '참여시작일': '2027-03-02', '배치기관ID': 'S002' } });
  assert.strictEqual(r.id, 'P007');
  assert.throws(() => call('person.save', { id: 'P001', fields: { '참여시작일': '2027-01-10' } }), /확정/);
  call('person.save', { id: 'P001', fields: { '주요업무': '민원 안내' } });
  const people = call('people');
  assert.strictEqual(people.participants.find((p) => p['참여자ID'] === 'P001')['주요업무'], '민원 안내');
  assert.ok(!('비밀번호해시' in people.participants[0]));
});
