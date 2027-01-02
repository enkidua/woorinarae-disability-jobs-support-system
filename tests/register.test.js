// 참여자 등록: 수행기관이 사업유형과 근무 시간을 함께 넣고, 그 뒤 계산은 등록한 유형을 따른다.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { loadShared, plain } = require('../tools/gas-loader');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js
const WEEK = ['월', '화', '수', '목', '금'];
const days = (cell, names = WEEK) => { const d = {}; names.forEach((w) => { d[w] = cell; }); return d; };

function book(now = '2027-03-02T10:00:00+09:00', user = { email: 'staff@example.org', name: '이지원', role: '담당자' }) {
  const repo = G.Repo.MemoryRepo({});
  const ctx = { repo, now: Date.parse(now), user, owner: 'owner@example.org', lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex') };
  const call = (a, p) => plain(G.AdminService.handle(ctx, a, p));
  return { repo, ctx, call, at: (t) => { ctx.now = Date.parse(t); } };
}
const person = (type, more = {}) => ({ '이름': '한결', '사업유형': type, '참여시작일': '2027-03-01', '체크방식': '수기', ...more });
const flagsOf = (m, code) => m.flags.filter((f) => f.code === code);

test('등록하면서 근무 시간을 넣으면 참여자와 근무일정이 함께 생기고, 임금은 등록한 유형대로 계산된다', () => {
  const cases = [
    ['전일제', days('09:00-18:00 휴게60'), 2236300, '월 임금에서 차감'],
    ['시간제', days('09:00-13:30 휴게30'), 1123500, '월 임금에서 차감'],
    ['복지', days('09:00-12:30', ['월', '화', '수', '목']), 599200, null] // 근로시간 × 시급, 월 56시간까지
  ];
  cases.forEach(([type, d, wage, method]) => {
    const b = book('2027-04-02T10:00:00+09:00');
    const r = b.call('person.save', { fields: person(type), schedule: { days: d } });
    assert.deepStrictEqual(r, { id: 'P001', schedule: true });
    const sched = b.repo.all('근무일정');
    assert.strictEqual(sched.length, 1);
    assert.strictEqual(sched[0]['참여자ID'], 'P001');
    assert.strictEqual(sched[0]['적용시작일'], '2027-03-01'); // 참여시작일부터 적용
    const m = b.call('month', { ym: '2027-03' });
    assert.strictEqual(m.pay[0].type, type);
    assert.strictEqual(m.pay[0].wage, wage, type);
    if (method) assert.strictEqual(m.pay[0].method, method);
    assert.deepStrictEqual(flagsOf(m, 'NO_SCHEDULE'), []);
    // 일반형은 근무시간 기준에 걸리지 않고, 복지일자리는 56시간을 넘는 달에 '근무 없는 날'을 넣으라고 알린다
    const hours = flagsOf(m, 'HOURS');
    if (type === '복지') { assert.strictEqual(hours.length, 1); assert.match(hours[0].text, /근무 없는 날/); } else assert.deepStrictEqual(hours, []);
  });
});

test('등록한 유형에 따라 연가가 갈린다 — 일반형은 연가를 넣을 수 있고 복지일자리는 넣을 수 없다', () => {
  const a = book('2027-04-02T10:00:00+09:00');
  a.call('person.save', { fields: person('시간제'), schedule: { days: days('09:00-13:30 휴게30') } });
  a.call('entry.add', { pid: 'P001', from: '2027-03-10', kind: '연가', basis: '근태신청서' });
  assert.strictEqual(a.call('month', { ym: '2027-03' }).pay[0].wage, 1123500);
  const w = book('2027-04-02T10:00:00+09:00');
  w.call('person.save', { fields: person('복지'), schedule: { days: days('09:00-12:30', ['월', '화', '수', '목']) } });
  assert.throws(() => w.call('entry.add', { pid: 'P001', from: '2027-03-10', kind: '연가', basis: '근태신청서' }), /복지일자리는 연가가 없어요/);
});

test('사업유형 기준과 다른 근무 시간은 등록되지 않고, 참여자도 만들어지지 않는다', () => {
  const b = book();
  // 시간제인데 주 22.5시간
  assert.throws(() => b.call('person.save', { fields: person('시간제'), schedule: { days: days('09:00-14:00 휴게30') } }), /일반형 시간제 기준은 주 20시간이에요. 넣은 근무 시간은 주 22.5시간/);
  // 전일제인데 시간제 시간
  assert.throws(() => b.call('person.save', { fields: person('전일제'), schedule: { days: days('09:00-13:30 휴게30') } }), /일반형 전일제 기준은 주 40시간/);
  // 복지일자리는 주 14시간 이내
  assert.throws(() => b.call('person.save', { fields: person('복지'), schedule: { days: days('09:00-12:30') } }), /복지일자리 기준은 주 14시간 이내예요. 넣은 근무 시간은 주 17.5시간/);
  // 형식이 틀린 값, 근무 요일이 없는 일정
  assert.throws(() => b.call('person.save', { fields: person('시간제'), schedule: { days: { '월': '아침부터' } } }), /월요일: 근무일정 형식/);
  assert.throws(() => b.call('person.save', { fields: person('시간제'), schedule: { days: {} } }), /근무하는 요일을 하나 이상/);
  assert.strictEqual(b.repo.all('참여자').length, 0);
  assert.strictEqual(b.repo.all('근무일정').length, 0);
  // 복지일자리는 14시간보다 적어도 된다
  assert.strictEqual(b.call('person.save', { fields: person('복지'), schedule: { days: days('10:00-13:00', ['월', '수', '금']) } }).schedule, true);
});

test('12월에 시작하면 12월 기준(시간제 주 19시간)으로 본다', () => {
  const b = book('2027-11-25T10:00:00+09:00');
  const dec = person('시간제', { '참여시작일': '2027-12-01' });
  assert.throws(() => b.call('person.save', { fields: dec, schedule: { days: days('09:00-13:30 휴게30') } }), /12월 일반형 시간제 기준은 주 19시간/);
  assert.strictEqual(b.call('person.save', { fields: dec, schedule: { days: days('09:00-12:48') } }).schedule, true);
  b.at('2028-01-03T10:00:00+09:00');
  const m = b.call('month', { ym: '2027-12' });
  assert.strictEqual(m.pay[0].wage, 1059300);
  assert.deepStrictEqual(flagsOf(m, 'HOURS'), []);
});

test('사업유형을 고르지 않으면 등록되지 않는다', () => {
  const b = book();
  assert.throws(() => b.call('person.save', { fields: { '이름': '한결', '참여시작일': '2027-03-01' }, schedule: { days: days('09:00-13:30 휴게30') } }), /사업유형/);
  assert.throws(() => b.call('person.save', { fields: person(''), schedule: { days: days('09:00-13:30 휴게30') } }), /사업유형을 골라/);
  assert.throws(() => b.call('person.save', { fields: person('공공형') }), /사업유형을 골라/);
  assert.strictEqual(b.repo.all('참여자').length, 0);
});

test('근무 시간 없이 등록하면 참여자만 생기고, 월 마감에서 근무일정 없음으로 걸린다', () => {
  const b = book('2027-04-02T10:00:00+09:00');
  assert.deepStrictEqual(b.call('person.save', { fields: person('시간제') }), { id: 'P001', schedule: false });
  assert.strictEqual(b.repo.all('근무일정').length, 0);
  assert.strictEqual(flagsOf(b.call('month', { ym: '2027-03' }), 'NO_SCHEDULE').length, 1);
});

test('참여자 등록은 수행기관 계정만 할 수 있다 — 참여자·배치기관 신원으로는 부를 수 없다', () => {
  const fields = { fields: person('시간제'), schedule: { days: days('09:00-13:30 휴게30') } };
  [
    { email: 'p001@example.org', name: '참여자', role: '참여자' },
    { email: 'site@example.org', name: '배치기관', role: '배치기관' },
    { email: 'x@example.org', name: '', role: '' },
    { email: '', name: '이지원', role: '관리자' } // 로그인하지 않은 요청
  ].forEach((user) => {
    const b = book(undefined, user);
    assert.throws(() => b.call('person.save', fields), /수행기관 담당자 계정으로만/);
    assert.throws(() => b.call('people'), /수행기관 담당자 계정으로만/);
    assert.strictEqual(b.repo.all('참여자').length, 0);
  });
  const none = book();
  none.ctx.user = null;
  assert.throws(() => none.call('person.save', fields), /수행기관 담당자 계정으로만/);
  // 담당자와 관리자는 등록할 수 있고, 누가 등록했는지 남는다
  ['담당자', '관리자'].forEach((role) => {
    const b = book(undefined, { email: 'staff@example.org', name: '이지원', role });
    assert.strictEqual(b.call('person.save', fields).id, 'P001');
    const log = b.repo.all('감사로그').filter((r) => r['행동'] === '참여자 등록')[0];
    assert.match(log['사용자'], /이지원 \(staff@example\.org\)/);
    assert.match(log['내용'], /일반형 시간제 · 2027-03-01 시작 · 근무 월 09:00-13:30 휴게30/);
    assert.strictEqual(b.repo.all('근무일정')[0]['입력자'], '이지원 (staff@example.org)');
  });
});

test('확정된 달에 걸리는 등록은 근무 시간과 함께여도 막히고 아무것도 남지 않는다', () => {
  const b = book('2027-02-02T10:00:00+09:00');
  b.call('person.save', { fields: person('시간제', { '이름': '김하늘', '참여시작일': '2027-01-01' }), schedule: { days: days('09:00-13:30 휴게30') } });
  b.call('close', { ym: '2027-01', confirm: true });
  assert.throws(() => b.call('person.save', { fields: person('전일제', { '참여시작일': '2027-01-18' }), schedule: { days: days('09:00-18:00 휴게60') } }), /확정된 2027년 1월/);
  assert.strictEqual(b.repo.all('참여자').length, 1);
  assert.strictEqual(b.repo.all('근무일정').length, 1);
  // 확정되지 않은 달부터 시작하면 된다
  assert.strictEqual(b.call('person.save', { fields: person('전일제', { '참여시작일': '2027-02-01' }), schedule: { days: days('09:00-18:00 휴게60') } }).id, 'P002');
});

test('복지일자리 근무일정이 주 14시간을 넘으면 월 마감에서 걸린다', () => {
  const b = book('2027-03-02T10:00:00+09:00');
  b.call('person.save', { fields: person('복지', { '참여시작일': '2027-02-01' }) });
  b.call('schedule.add', { pid: 'P001', from: '2027-02-01', days: days('09:00-12:30') }); // 주 17.5시간
  const hours = flagsOf(b.call('month', { ym: '2027-02' }), 'HOURS').map((f) => f.text);
  assert.ok(hours.some((t) => /주 17.5시간이에요. 복지일자리 기준은 주 14시간 이내예요/.test(t)), hours.join(' / '));
});

test('시트에서 사업유형을 지운 참여자는 조용히 시간제로 계산되지 않고 확인 필요로 뜬다', () => {
  const b = book('2027-04-02T10:00:00+09:00');
  b.call('person.save', { fields: person('전일제'), schedule: { days: days('09:00-18:00 휴게60') } });
  const row = b.repo.all('참여자')[0];
  b.repo.update('참여자', row._row, { '사업유형': '' });
  const m = b.call('month', { ym: '2027-03' });
  assert.ok(flagsOf(m, 'DATA').some((f) => /사업유형이 비어 있어/.test(f.text)));
  // 고치기 전에는 확정되지 않는다
  assert.throws(() => b.call('close', { ym: '2027-03', confirm: true }), /확인 필요/);
});

test('등록 화면에 보여 줄 유형별 기준과 이름을 내려 준다', () => {
  const b = book('2027-03-02T10:00:00+09:00');
  const p = b.call('people');
  assert.deepStrictEqual(p.types, ['전일제', '시간제', '복지']);
  assert.deepStrictEqual(Object.keys(p.rules), ['2026', '2027']); // 2028 단가는 아직 없다
  assert.deepStrictEqual(p.rules['2027']['시간제'], { hourly: 10700, monthly: 1123500, december: 1059300, weekly: 20, weeklyDecember: 19, capHours: null, weeklyMax: null, leave: true });
  assert.deepStrictEqual(p.rules['2027']['전일제'].weekly, 40);
  assert.deepStrictEqual(p.rules['2027']['복지'], { hourly: 10700, monthly: 599200, december: 599200, weekly: null, weeklyDecember: null, capHours: 56, weeklyMax: 14, leave: false });
  assert.deepStrictEqual(b.call('boot').typeLabels, { '전일제': '일반형 전일제', '시간제': '일반형 시간제', '복지': '복지일자리', '특화형': '특화형일자리' });
});

test('신규 특화형 등록은 막고 기존 특화형의 수정과 계산은 유지한다', () => {
  const b = book('2027-04-02T10:00:00+09:00');
  assert.throws(() => b.call('person.save', { fields: person('특화형') }), /사업유형/);
  b.repo.append('참여자', [person('특화형', { '참여자ID': 'P001', '상태': '참여중' })]);
  b.repo.append('근무일정', [{ '참여자ID': 'P001', '적용시작일': '2027-03-01', ...days('09:00-14:30 휴게30') }]);
  b.call('person.save', { id: 'P001', fields: { '사업유형': '특화형', '메모': '유지' } });
  assert.strictEqual(b.repo.all('참여자')[0]['메모'], '유지');
  assert.strictEqual(b.call('month', { ym: '2027-03' }).pay[0].wage, 1401700);
});

test('예전 기본 기관명이 남은 장부도 새 이름으로 표시하고 원본은 보존한다', (t) => {
  const b = book();
  const org = '새 수행기관';
  const saved = { org: G.Brand.org, oldOrgs: G.Brand.oldOrgs };
  t.after(() => Object.assign(G.Brand, saved));
  Object.assign(G.Brand, { org, oldOrgs: ['옛 수행기관'] });
  assert.strictEqual(b.call('boot').org, org);
  const old = '옛 수행기관';
  b.repo.append('설정', [{ '키': '기관명', '값': old }]);
  assert.strictEqual(b.call('boot').org, org);
  assert.strictEqual(b.call('settings').items.find(x => x.key === '기관명').value, org);
  assert.strictEqual(b.repo.all('설정')[0]['값'], old);
});

test('다른 유형의 단가가 없어도 복지일자리 기준은 표시한다', () => {
  const b = book();
  b.repo.append('설정', [{ '키': '2028.시급', '값': '11000' }]);
  const rules = b.call('people').rules['2028'];
  assert.deepStrictEqual(Object.keys(rules), ['복지']);
  assert.strictEqual(rules['복지'].hourly, 11000);
});

for (const [ym, full, part, welfare, hourly] of [
  ['2026-02', 2156880, 1078440, 577920, 10320],
  ['2026-12', 2022720, 1022720, 278640, 10320],
  ['2027-02', 2236300, 1123500, 599200, 10700],
  ['2027-12', 2097200, 1059300, 256800, 10700]
]) {
  test(ym + ' 세 유형의 등록·월 마감·임금명세서·보수대장 금액이 일치한다', () => {
    const dec = ym.endsWith('12');
    const year = Number(ym.slice(0, 4));
    const b = book((dec ? year + 1 + '-01' : year + '-03') + '-03T10:00:00+09:00');
    const rows = [
      ['전일제', days(dec ? '09:00-17:30 휴게60' : '09:00-18:00 휴게60'), full],
      ['시간제', days(dec ? '09:00-12:48' : '09:00-13:30 휴게30'), part],
      ['복지', dec ? days('09:00-12:00', ['월', '화']) : days('09:00-12:30', WEEK.slice(0, 4)), welfare]
    ];
    // 2026년 2월 1일은 일요일이므로 전월부터 참여한 경우로 월 전액을 비교한다.
    const start = dec ? ym + '-01' : year + '-01-01';
    for (const [type, schedule] of rows) {
      b.call('person.save', { fields: person(type, { '이름': type + '검증', '참여시작일': start }), schedule: { days: schedule } });
    }
    b.call('close', { ym, confirm: true });
    const m = b.call('month', { ym });
    const ledger = b.call('doc', { ym, kind: '20' });
    for (const [type, , wage] of rows) {
      const pay = m.pay.find(row => row.type === type);
      assert.strictEqual(pay.wage, wage);
      assert.strictEqual(pay.hourly, hourly);
      if (type === '복지') assert.strictEqual(pay.A, wage / hourly);
      const slip = b.call('doc', { ym, kind: '21', pid: pay.id });
      const formatted = wage.toLocaleString('en-US');
      assert.ok(slip.includes(type === '복지' ? '복지일자리' : '일반형일자리(' + type + ')'));
      assert.ok(slip.includes('임금 ①</th><td class="r">' + formatted + ' 원'));
      assert.ok(ledger.includes('>' + formatted + '</td>'));
    }
  });
}

test('주 근무시간 기준 없이 월임금만 설정한 해에는 잘못된 근무일정으로 마감할 수 없다', () => {
  const b = book('2028-04-02T10:00:00+09:00');
  b.repo.append('설정', [{ '키': '2028.시급', '값': '11000' }, { '키': '2028.전일제.월임금', '값': '2300000' }]);
  const fields = person('전일제', { '참여시작일': '2028-03-01' });
  assert.throws(() => b.call('person.save', { fields, schedule: { days: days('09:00-13:30 휴게30') } }), /주 근무시간 기준/);
  const { id } = b.call('person.save', { fields });
  b.call('schedule.add', { pid: id, from: '2028-03-01', days: days('09:00-13:30 휴게30') });
  assert.ok(flagsOf(b.call('month', { ym: '2028-03' }), 'RATE').length);
  assert.throws(() => b.call('close', { ym: '2028-03', confirm: true }), /확인|기준/);
});

test('2027년 유형별 근로자 부담금·세금·실지급액이 확정 사본과 명세서에 이어진다', () => {
  const b = book('2027-03-02T10:00:00+09:00');
  const ym = '2027-02';
  const examples = [
    ['전일제', days('09:00-18:00 휴게60'), [111800, 80390, 11170, 22360, 29600], 1980980],
    ['시간제', days('09:00-13:30 휴게30'), [56150, 40380, 5610, 11230, 2060], 1008070],
    ['복지', days('09:00-12:30', WEEK.slice(0, 4)), [0, 0, 0, 5990, 0], 593210]
  ];
  for (const [type, schedule] of examples) {
    const fields = person(type, { '참여시작일': '2027-01-01', '생년월일': '1991-10-08' });
    b.call('person.save', { fields, schedule: { days: schedule } });
  }
  b.call('close', { ym, confirm: true });
  const m = b.call('month', { ym });
  assert.deepStrictEqual(m.changedSinceLock, []);
  for (const [type, , amounts, net] of examples) {
    const row = m.pay.find(x => x.type === type);
    assert.deepStrictEqual(Object.values(row.deductions), amounts);
    assert.strictEqual(row.net, net);
    assert.ok(b.call('doc', { ym, kind: '21', pid: row.id }).includes('<b>' + net.toLocaleString('en-US') + ' 원'));
    assert.ok(b.call('doc', { ym, kind: '20' }).includes('>' + net.toLocaleString('en-US') + '</td>'));
  }
});

test('개인별 월 기준 변경, 직접 입력 0원, 빈칸 자동 복귀, 건강보험 변경 시 요양 재계산', () => {
  const b = book('2027-04-02T10:00:00+09:00');
  const ym = '2027-03';
  const { id } = b.call('person.save', { fields: person('전일제'), schedule: { days: days('09:00-18:00 휴게60') } });
  const save = values => b.call('settle.save', { ym, items: [{ pid: id, values }] });
  const pay = () => b.call('month', { ym }).pay[0];
  save({ '건강보험': 71900, '국민연금': 0, '공제가족수': 2, '공제자녀수': 1 });
  assert.deepStrictEqual(Object.values(pay().deductions), [0, 71900, 9990, 22360, 0]);
  save({ '공제자녀수': 0, '원천징수율': 80 });
  assert.strictEqual(pay().deductions['소득세'], 17510);
  assert.throws(() => save({ '공제자녀수': 2 }), /자녀 수/);
  assert.throws(() => save({ '원천징수율': 130 }), /원천징수율/);
  save({ '건강보험': '', '국민연금': '', '비과세액': 100000, '기준소득월액': 2000000, '보수월액': 2000000 });
  assert.deepStrictEqual(Object.values(pay().deductions).slice(0, 4), [100000, 71900, 9990, 21360]);
});

test('2026년 보험료율과 월 중 입사, 고령 신규 취득 예외를 적용한다', () => {
  const r = { type: '전일제', pay: { monthly: 2156880, wage: 2156880 }, start: '2026-02-01', birth: '1990-06-10' };
  const amounts = () => Object.values(G.Deductions.calculate('2026-02', r, {}, '2026-03-10').values);
  assert.deepStrictEqual(amounts(), [102410, 77530, 10180, 19410, 26770]);
  r.birth = '1963-05-10';
  assert.strictEqual(amounts()[0], 0);
  r.birth = '1958-05-10';
  r.start = '2026-02-03';
  assert.deepStrictEqual(amounts().slice(0, 4), [0, 0, 0, 0]);
});

test('고용보험은 2026년 0.9%, 2027년 1월부터 1.0%이고 해가 바뀌어도 앞 해의 달은 그대로다', () => {
  const r = { type: '복지', pay: { monthly: 577920, wage: 577920 }, start: '2026-01-01', birth: '1990-06-10' };
  const amount = (ym, payDay) => G.Deductions.calculate(ym, r, {}, payDay).values['고용보험'];
  assert.strictEqual(amount('2026-12', '2027-01-08'), 5200); // 12월 근무분은 1월에 지급해도 0.9%
  assert.strictEqual(amount('2027-01', '2027-02-10'), 5770); // 복지일자리는 80만원 미만이어도 3개월 이상 계속 근로라 계속 든다
});

test('4대보험 요율을 설정에서 바꾸면 그 해 계산에 쓰이고, 빈칸으로 두면 들어 있는 값으로 돌아간다', () => {
  const admin = { email: 'boss@example.org', name: '관리자', role: '관리자' };
  const b = book('2027-04-02T10:00:00+09:00', admin);
  const ym = '2027-03';
  b.call('person.save', { fields: person('전일제', { '생년월일': '1991-10-08' }), schedule: { days: days('09:00-18:00 휴게60') } });
  const ded = () => Object.values(b.call('month', { ym }).pay[0].deductions).slice(0, 4);
  const base = ded();
  assert.deepStrictEqual(base, [111800, 80390, 11170, 22360]);
  b.call('setting.save', { key: '2027.고용보험요율', value: '0.9%' });
  assert.strictEqual(ded()[3], 20120);
  b.call('setting.save', { key: '2027.건강보험요율', value: '3.7' });
  assert.strictEqual(ded()[1], 82740); // 2,236,300 × 3.7% = 82,743.1
  const year = b.call('settings').insurance.find((x) => x.year === '2027');
  assert.deepStrictEqual(year.items.map((i) => [i.name, i.base, i.now]), [['국민연금', 5, 5], ['건강보험', 3.595, 3.7], ['장기요양', 0.9994, 0.9994], ['고용보험', 1, 0.9]]);
  b.call('setting.save', { key: '2027.고용보험요율', value: '' });
  b.call('setting.save', { key: '2027.건강보험요율', value: '' });
  assert.deepStrictEqual(ded(), base);
  // 노사 합계를 넣거나 장기요양을 건강보험료 대비 비율로 넣는 실수를 막는다
  for (const [key, value] of [['건강보험', '7.19'], ['국민연금', '10'], ['고용보험', '2.0'], ['장기요양', '13.9'], ['고용보험', '일'], ['고용보험', '1.00001']]) {
    assert.throws(() => b.call('setting.save', { key: '2027.' + key + '요율', value }), /퍼센트/, key + value);
  }
  // 담당자는 바꿀 수 없다
  b.ctx.user = { email: 'staff@example.org', name: '이지원', role: '담당자' };
  assert.throws(() => b.call('setting.save', { key: '2027.고용보험요율', value: '1' }), /관리자/);
});

test('확정된 달의 공제액을 바꾸는 요율은 막고, 금액이 그대로면 저장된다', () => {
  const b = book('2027-04-02T10:00:00+09:00', { email: 'boss@example.org', name: '관리자', role: '관리자' });
  b.call('person.save', { fields: person('시간제', { '생년월일': '1991-10-08' }), schedule: { days: days('09:00-13:30 휴게30') } });
  b.call('close', { ym: '2027-03', confirm: true });
  const before = b.call('month', { ym: '2027-03' }).pay[0].net;
  assert.throws(() => b.call('setting.save', { key: '2027.고용보험요율', value: '0.9' }), /확정된 2027년 3월/);
  assert.strictEqual(b.repo.all('설정').filter((s) => s['키'] === '2027.고용보험요율').length, 0);
  b.call('setting.save', { key: '2027.고용보험요율', value: '1' });
  b.call('setting.save', { key: '2028.고용보험요율', value: '1.1' }); // 다른 해는 상관없다
  const m = b.call('month', { ym: '2027-03' });
  assert.deepStrictEqual([m.pay[0].net, m.changedSinceLock], [before, []]);
});

test('프로그램에 요율이 없는 해는 0원으로 지나가지 않고, 설정에 넣으면 계산된다 — 소득세는 지어내지 않는다', () => {
  const b = book('2028-04-03T10:00:00+09:00', { email: 'boss@example.org', name: '관리자', role: '관리자' });
  for (const [k, v] of [['시급', '11000'], ['전일제.월임금', '2300000'], ['전일제.주시간', '40']]) b.call('setting.save', { key: '2028.' + k, value: v });
  b.call('person.save', { fields: person('전일제', { '참여시작일': '2028-02-01', '생년월일': '1991-10-08' }), schedule: { days: days('09:00-18:00 휴게60') } });
  const month = () => b.call('month', { ym: '2028-03' });
  const missing = (m) => flagsOf(m, 'DEDUCTION').map((f) => f.text.split(' ')[0]);
  assert.deepStrictEqual(missing(month()), ['국민연금', '건강보험', '장기요양보험', '고용보험', '소득세']);
  for (const [k, v] of [['국민연금', '5.25'], ['건강보험', '3.6'], ['장기요양', '1.0'], ['고용보험', '1']]) b.call('setting.save', { key: '2028.' + k + '요율', value: v });
  const m = month();
  assert.deepStrictEqual(missing(m), ['소득세']);
  assert.deepStrictEqual(Object.values(m.pay[0].deductions).slice(0, 4), [120750, 82800, 11500, 23000]);
});

test('새해 단가·요율 칸은 10월부터 설정 화면에 열린다', () => {
  const keys = (now) => { const s = book(now).call('settings'); return [s.items.some((i) => i.key === '2028.시급'), s.insurance.map((x) => x.year)]; };
  assert.deepStrictEqual(keys('2027-09-30T10:00:00+09:00'), [false, ['2026', '2027']]);
  assert.deepStrictEqual(keys('2027-10-01T10:00:00+09:00'), [true, ['2026', '2027', '2028']]);
});

test('시트에 직접 적은 요율·단가를 읽지 못하면 확인 필요로 알린다', () => {
  const b = book('2027-04-02T10:00:00+09:00');
  b.call('person.save', { fields: person('시간제'), schedule: { days: days('09:00-13:30 휴게30') } });
  b.repo.append('설정', [{ '키': '2027.건강보험요율', '값': '7.19' }, { '키': '2027.시급', '값': '만원' }, { '키': '2028.시급', '값': '모름' }]);
  const m = b.call('month', { ym: '2027-03' });
  const text = flagsOf(m, 'DATA').map((f) => f.text).join('|');
  assert.match(text, /건강보험요율은 근로자 몫/);
  assert.match(text, /2027\.시급 값 “만원”/);
  assert.ok(!/2028/.test(text));
  assert.strictEqual(m.pay[0].deductions['건강보험'], 40380);
});

test('간이세액표의 급여 구간 경계와 자녀 세액공제를 적용한다', () => {
  const tax = G.Deductions.incomeTax;
  assert.strictEqual(tax(1119999, 1, 0, 100, '2027-02-10'), 1810);
  assert.strictEqual(tax(1120000, 1, 0, 100, '2027-02-10'), 1880);
  assert.strictEqual(tax(2236300, 2, 1, 100, '2026-02-10'), 7410);
  assert.strictEqual(tax(2236300, 2, 1, 100, '2026-03-10'), 0);
  assert.strictEqual(tax(599200, 1, 0, 100, '2027-03-10'), 0);
});

test('기존 수기 확정본은 자동공제 도입 후에도 빈칸을 0원으로 대조한다', () => {
  const b = book('2027-04-02T10:00:00+09:00');
  const ym = '2027-03';
  const { id } = b.call('person.save', { fields: person('시간제'), schedule: { days: days('09:00-13:30 휴게30') } });
  const zero = { '국민연금': 0, '건강보험': 0, '장기요양보험': 0, '고용보험': 0, '소득세': 0 };
  b.call('settle.save', { ym, items: [{ pid: id, values: zero }] });
  b.call('close', { ym, confirm: true });
  b.repo.update('마감', b.repo.all('마감')[0]._row, { '자동공제': '' });
  b.repo.update('월정산', b.repo.all('월정산')[0]._row, Object.fromEntries(Object.keys(zero).map(k => [k, ''])));
  const m = b.call('month', { ym });
  assert.deepStrictEqual(m.changedSinceLock, []);
  assert.strictEqual(m.pay[0].net, 1123500);
});

const importHeader = '이름\t생년월일\t사업유형\t참여시작일\t참여종료일\t체크방식\t배치기관ID\t주요업무\t휴대폰';
const roster = (...rows) => [importHeader, ...rows].join('\r\n');

test('엑셀 미리보기는 쓰지 않고, 누락·양식 오류가 있으면 한 명도 등록하지 않는다', () => {
  const b = book();
  const text = roster(
    '김가상\t1980. 1. 1.\t전일제\t2027/3/1\t\t수기',
    '',
    '\t1990-02-30\t\t\t\t배치기관'
  );
  const report = b.call('people.import.preview', { text });
  assert.deepStrictEqual(report.rows.map(r => r.line), [2, 4]);
  assert.match(report.rows[1].errors.join(' '), /필수값 누락.*이름.*사업유형.*참여시작일/);
  assert.match(report.rows[1].errors.join(' '), /배치기관ID/);
  assert.strictEqual(b.repo.all('참여자').length, 0);
  assert.equal(b.call('people.import.save', { text }).saved, 0);
  assert.strictEqual(b.repo.all('참여자').length, 0);
  assert.throws(() => b.call('people.import.preview', { text: '열 이름\t알 수 없음\n값\t값' }), /머리글/);
});

test('파일 안의 중복을 두 행에 표시하고 저장 시 기존 장부를 다시 대조한다', () => {
  const b = book();
  const text = roster('김 가상\t1980/1/1\t전일제\t2027-03-01\t\t수기', '김가상\t1980-01-01\t시간제\t2027-04-01\t\t수기');
  const internal = b.call('people.import.preview', { text });
  assert.equal(internal.errors, 2);
  assert.match(internal.rows[0].errors[0], /3행/);
  assert.match(internal.rows[1].errors[0], /2행/);
  const clean = roster(text.split('\r\n')[1]);
  assert.equal(b.call('people.import.preview', { text: clean }).errors, 0);
  b.call('person.save', { fields: person('전일제', { '이름': '김가상', '생년월일': '1980-01-01' }) });
  const report = b.call('people.import.save', { text: clean });
  assert.equal(report.saved, 0);
  assert.match(report.rows[0].errors[0], /P001/);
});

test('중복 의심은 확인 뒤 등록하고 복지일자리와 엑셀 인용 셀을 읽는다', () => {
  const b = book();
  const text = roster('김가상\t\t전일제\t2027-03-01\t\t수기', '김가상\t1980-01-01\t복지일자리\t2027-03-01\t\t수기\t\t"안내\n자료 정리"\t010-1234-5678');
  const report = b.call('people.import.preview', { text });
  assert.equal(report.errors, 0);
  assert.equal(report.warnings, 2);
  assert.equal(b.call('people.import.save', { text }).saved, 0);
  assert.equal(b.call('people.import.save', { text, review: JSON.stringify(report.rows) }).saved, 2);
  const rows = b.repo.all('참여자');
  assert.deepStrictEqual(plain(rows.map(r => r['참여자ID'])), ['P001', 'P002']);
  assert.strictEqual(rows[1]['사업유형'], '복지');
  assert.strictEqual(rows[1]['주요업무'], '안내\n자료 정리');
  assert.strictEqual(rows[1]['휴대폰'], '010-1234-5678');
  assert.strictEqual(b.repo.all('근무일정').length, 0);
  assert.strictEqual(b.call('people.import.save', { text, review: JSON.stringify(report.rows) }).saved, 0);
});

test('확정월에 걸치는 등록은 막고, 동일인의 겹치지 않는 참여 기간은 허용한다', () => {
  const b = book('2027-04-02T10:00:00+09:00');
  b.call('person.save', { fields: person('시간제', { '이름': '김가상', '생년월일': '1980-01-01', '참여종료일': '2027-03-31' }),
    schedule: { days: days('09:00-13:30 휴게30') } });
  b.call('close', { ym: '2027-03', confirm: true });
  const locked = roster('이새로\t\t전일제\t2027-03-01\t\t수기');
  assert.match(b.call('people.import.preview', { text: locked }).rows[0].errors.join(' '), /이미 확정된 달/);
  const clean = roster('김가상\t1980-01-01\t시간제\t2027-04-01\t\t수기');
  assert.equal(b.call('people.import.save', { text: clean }).saved, 1);
});

test('일괄 등록은 같은 행의 누락과 잘못된 날짜·연락처·기관을 함께 표시한다', () => {
  const b = book();
  const text = roster('\t1990-02-30\t시간제\t2027-03-01\t\t배치기관\t없는기관\t\t---------');
  const errors = b.call('people.import.preview', { text }).rows[0].errors.join(' ');
  for (const key of ['이름', '생년월일', '휴대폰', '배치기관']) assert.ok(errors.includes(key), errors);
  assert.equal(b.call('people.import.save', { text }).saved, 0);
  assert.equal(b.repo.all('참여자').length, 0);
});

test('101명은 저장하지 않고 100명은 고유 번호로 한 번에 등록한다', () => {
  const b = book();
  const rows = Array.from({length: 101}, (_, i) =>
    '가상' + i + '\t1980-01-01\t' + ['전일제','시간제','복지일자리'][i%3] + '\t2027-03-01\t\t수기');
  assert.throws(() => b.call('people.import.save', {text: roster(...rows)}), /100명/);
  assert.equal(b.repo.all('참여자').length, 0);
  const text = roster(...rows.slice(0,100));
  assert.equal(b.call('people.import.preview', {text}).errors, 0);
  assert.equal(b.call('people.import.save', {text}).saved, 100);
  assert.equal(new Set(b.repo.all('참여자').map(r => r['참여자ID'])).size, 100);
  assert.equal(b.call('people.import.save', {text}).errors, 100);
  assert.equal(b.repo.all('참여자').length, 100);
});
