// 지침 계산 예시로 인건비 엔진을 검증한다.
// 2026년 값: 「2026년 장애인일자리사업 안내」 일반형 보수 일할계산 예시(본문 61~64쪽) 12건.
// 2027년 값: 2027 단가(개정사항 안)로 같은 방식 계산 — 시안 화면의 금액.
const test = require('node:test');
const assert = require('node:assert');
const { loadShared, plain } = require('../tools/gas-loader');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js
const { Payroll, Rates, Schedule } = G;

// 요일별 시간 { 1:월, 2:화, … 0:일 }
function weekly(hoursByDow) {
  const row = { '참여자ID': 'X', '적용시작일': '2020-01-01' };
  Schedule.COLS.forEach((c, i) => { row[c] = hoursByDow[i] ? String(hoursByDow[i]) : ''; });
  const list = Schedule.index([row]).X;
  return (d) => Schedule.hoursOn(list, d);
}

function run({ ym, type, sched, start, end, absent = [], deductMinutes = 0, statuses = {} }) {
  const [y, m] = ym.split('-').map(Number);
  const rate = Rates.resolve(y, type, m, []);
  const res = Payroll.compute({
    ym, type, rate, start, end,
    hoursOn: weekly(sched),
    statusOn: (d) => statuses[d] || (absent.includes(d) ? '결근' : '근무'),
    deductMinutes
  });
  return plain(res);
}

const PART_2026 = { 1: 6, 2: 6, 3: 4, 4: 4 };          // 시간제 월6·화6·수4·목4
const PART_DEC = { 1: 4, 2: 4, 3: 4, 4: 4, 5: 3 };      // 시간제 12월 월~목 4, 금 3
const FULL = { 1: 8, 2: 8, 3: 8, 4: 8, 5: 8 };          // 전일제 월~금 8
const FULL_DEC = { 1: 8, 2: 8, 3: 8, 4: 8, 5: 5.5 };    // 전일제 12월 월~목 8, 금 5.5
const PART_2027 = { 1: 4, 2: 4, 3: 4, 4: 4, 5: 4 };     // 시간제 월~금 4

const cases2026 = [
  ['시간제 결근 2.4(수)', { ym: '2026-02', type: '시간제', sched: PART_2026, start: '2026-01-01', absent: ['2026-02-04'] }, 995880],
  ['시간제 중도참여 4.13(월)', { ym: '2026-04', type: '시간제', sched: PART_2026, start: '2026-04-13' }, 706920],
  ['시간제 중도종료 5.20(수)', { ym: '2026-05', type: '시간제', sched: PART_2026, start: '2026-01-01', end: '2026-05-20' }, 748200],
  ['전일제 결근 2.5(목)', { ym: '2026-02', type: '전일제', sched: FULL, start: '2026-01-01', absent: ['2026-02-05'] }, 1991760],
  ['전일제 중도참여 4.7(화)', { ym: '2026-04', type: '전일제', sched: FULL, start: '2026-04-07' }, 1744080],
  ['전일제 중도종료 6.19(금)', { ym: '2026-06', type: '전일제', sched: FULL, start: '2026-01-01', end: '2026-06-19' }, 1496400],
  ['전일제 12월 결근 12.10(목)', { ym: '2026-12', type: '전일제', sched: FULL_DEC, start: '2026-01-01', absent: ['2026-12-10'] }, 1862760],
  ['전일제 12월 중도참여 12.16(수)', { ym: '2026-12', type: '전일제', sched: FULL_DEC, start: '2026-12-16' }, 1011360],
  ['전일제 12월 중도종료 12.22(화)', { ym: '2026-12', type: '전일제', sched: FULL_DEC, start: '2026-01-01', end: '2026-12-22' }, 1393200],
  ['시간제 12월 결근 12.10(목)', { ym: '2026-12', type: '시간제', sched: PART_DEC, start: '2026-01-01', absent: ['2026-12-10'] }, 942220],
  ['시간제 12월 중도참여 12.14(월)', { ym: '2026-12', type: '시간제', sched: PART_DEC, start: '2026-12-14' }, 593400],
  ['시간제 12월 중도종료 12.23(수)', { ym: '2026-12', type: '시간제', sched: PART_DEC, start: '2026-01-01', end: '2026-12-23' }, 746140]
];

for (const [name, input, expected] of cases2026) {
  test('2026 지침 예시: ' + name, () => {
    const r = run(input);
    assert.strictEqual(r.wage, expected, r.formula + ' / ' + r.lines.map((l) => l.text).join(', '));
  });
}

test('2026 지침 예시의 항목 수(미근로일·미발생 주휴일)가 지침과 같다', () => {
  // 시간제 중도참여 4.13: 6시간 미근로 2일, 4시간 미근로 4일, 미발생 주휴 2일
  const r = run(cases2026[1][1]);
  const count = (kind, h) => r.items.filter((i) => i.kind.includes(kind) && i.hours === h).length;
  assert.strictEqual(count('미근로', 6), 2);
  assert.strictEqual(count('미근로', 4), 4);
  assert.strictEqual(count('미발생 주휴', 4), 2);
  // 전일제 중도종료 6.19: 미근로 7일, 미발생 주휴 1일 (6.21 주휴는 생김)
  const f = run(cases2026[5][1]);
  assert.strictEqual(f.items.filter((i) => i.kind.includes('미근로')).length, 7);
  assert.deepStrictEqual(f.items.filter((i) => i.kind === '미발생 주휴').map((i) => i.date), ['2026-06-28']);
});

test('2026 12월 시간제 주휴는 3.8시간 → 39,220원(10원 단위)', () => {
  const r = run(cases2026[9][1]);
  const wk = r.items.find((i) => i.kind === '미발생 주휴');
  assert.strictEqual(wk.hours, 3.8);
  assert.strictEqual(wk.amount, 39220);
});

// 2027 단가 — 시안 화면 금액
const cases2027 = [
  ['김하늘 결근 2.4(목)', { ym: '2027-02', type: '시간제', sched: PART_2027, start: '2027-01-01', absent: ['2027-02-04'] }, 1037900, { C: 4, D: 4 }],
  ['정민서 2.15(월) 참여 시작', { ym: '2027-02', type: '시간제', sched: PART_2027, start: '2027-02-15' }, 609900, { C: 40, D: 8 }],
  ['송민재 2.19(금) 참여 종료', { ym: '2027-02', type: '시간제', sched: PART_2027, start: '2027-01-01', end: '2027-02-19' }, 866700, { C: 20, D: 4 }],
  ['빠진 날 없음', { ym: '2027-02', type: '시간제', sched: PART_2027, start: '2027-01-01' }, 1123500, { C: 0, D: 0 }]
];
for (const [name, input, expected, cd] of cases2027) {
  test('2027 단가: ' + name, () => {
    const r = run(input);
    assert.strictEqual(r.wage, expected, r.formula);
    assert.strictEqual(r.C, cd.C);
    assert.strictEqual(r.D, cd.D);
    // 서식21 산식과 일치: 1,123,500 − 10,700 × (C + D)
    assert.strictEqual(r.wage, 1123500 - 10700 * (r.C + r.D));
  });
}

test('2027 서식21 산식 문구', () => {
  const r = run(cases2027[0][1]);
  assert.strictEqual(r.formula, '1,123,500 − 10,700 × (C 4 + D 4) = 1,037,900원');
});

test('유급 휴가(연가·병가·공가)와 공휴일은 빼지 않고 주휴도 유지된다', () => {
  const r = run({
    ym: '2027-02', type: '시간제', sched: PART_2027, start: '2027-01-01',
    statuses: { '2027-02-03': '병가', '2027-02-04': '연가', '2027-02-08': '유급휴일', '2027-02-09': '유급휴일', '2027-02-10': '공가' }
  });
  assert.strictEqual(r.wage, 1123500);
  assert.strictEqual(r.D, 0);
});

test('근로일 5일 이하: 1일 임금액 × (근로일 + 주휴일)', () => {
  // 2.24(수) 참여 시작 → 24·25·26 근무 3일 + 2.28 주휴 1일 = 4 × 42,800
  const r = run({ ym: '2027-02', type: '시간제', sched: PART_2027, start: '2027-02-24' });
  assert.strictEqual(r.method, '근로일 5일 이하');
  assert.strictEqual(r.wage, 171200);
});

test('지각·조퇴를 임금에서 빼면 미근로시간(C)에 들어가고 주휴는 유지된다', () => {
  const r = run({ ym: '2027-02', type: '시간제', sched: PART_2027, start: '2027-01-01', deductMinutes: 30 });
  assert.strictEqual(r.wage, 1123500 - 5350);
  assert.strictEqual(r.C, 0.5);
  assert.strictEqual(r.D, 0);
});

test('복지일자리: 근로시간(A) × 시급', () => {
  const r = run({ ym: '2027-02', type: '복지', sched: { 1: 3.5, 3: 3.5, 5: 3.5, 2: 3.5 }, start: '2027-01-01', absent: ['2027-02-03'] });
  // 2월 월·화·수·금 = 16일 × 3.5 = 56시간, 결근 1일 → 52.5시간
  assert.strictEqual(r.A, 52.5);
  assert.strictEqual(r.wage, 561750);
});

test('결근한 주의 주휴만 빠지고 다른 주는 그대로', () => {
  const r = run({ ym: '2027-02', type: '시간제', sched: PART_2027, start: '2027-01-01', absent: ['2027-02-04', '2027-02-05'] });
  assert.strictEqual(r.items.filter((i) => i.kind === '미발생 주휴').length, 1);
  assert.strictEqual(r.wage, 1123500 - 10700 * (8 + 4));
});

// ── 독립 검증에서 나온 경우들 ─────────────────────────────
const SPECIAL_DEC = { 1: 5, 2: 5, 3: 5, 4: 5, 5: 3.5 }; // 특화형 12월 월~목 5, 금 3.5 (주 23.5시간)
const SPECIAL = { 1: 5, 2: 5, 3: 5, 4: 5, 5: 5 };

test('10원 미만은 올린다: 2026 특화형 12월 예시 3건(주휴 4.7시간 = 48,504 → 48,510원)', () => {
  assert.strictEqual(run({ ym: '2026-12', type: '특화형', sched: SPECIAL_DEC, start: '2026-01-01', absent: ['2026-12-10'] }).wage, 1169250);
  assert.strictEqual(run({ ym: '2026-12', type: '특화형', sched: SPECIAL_DEC, start: '2026-12-15' }).wage, 687300);
  assert.strictEqual(run({ ym: '2026-12', type: '특화형', sched: SPECIAL_DEC, start: '2026-01-01', end: '2026-12-23' }).wage, 926730);
});

test('2027 특화형: 결근 하루는 5시간 + 주휴 5시간', () => {
  assert.strictEqual(run({ ym: '2027-03', type: '특화형', sched: SPECIAL, start: '2027-01-01', absent: ['2027-03-10'] }).wage, 1401700 - 10700 * 10);
});

test('지각·조퇴 공제는 10원 미만을 버린다(일하지 않은 시간보다 더 빼지 않는다)', () => {
  const r = run({ ym: '2027-03', type: '시간제', sched: PART_2027, start: '2027-01-01', deductMinutes: 10 });
  assert.strictEqual(r.wage, 1123500 - 1780); // 10분 × 10,700/60 = 1,783.3
});

test('한 달 내내 휴직이어도 앞 주 개근으로 생긴 첫 일요일 주휴는 지급한다', () => {
  const statuses = {};
  for (let d = 2; d <= 31; d++) statuses['2027-08-' + String(d).padStart(2, '0')] = '휴직';
  const r = run({ ym: '2027-08', type: '시간제', sched: PART_2027, start: '2027-01-01', statuses });
  assert.strictEqual(r.B, 4);
  assert.strictEqual(r.wage, 42800);
});

test('복지일자리: 지각 공제가 산식에 보이고, 월 56시간 상한을 넘겨 지급하지 않는다', () => {
  const r = run({ ym: '2027-03', type: '복지', sched: { 1: 4, 3: 4, 5: 4 }, start: '2027-01-01', deductMinutes: 60 });
  assert.match(r.formula, /− 지각·조퇴 10,700원 = /);
  const over = run({ ym: '2027-03', type: '복지', sched: { 1: 5, 3: 5, 5: 4 }, start: '2027-01-01' });
  assert.strictEqual(over.wage, 599200);
});

test('단가 설정: 쉼표·원이 붙어도 숫자로 읽고, 숫자가 아니면 덮어쓰지 않는다', () => {
  assert.strictEqual(Rates.resolve(2027, '시간제', 3, [{ '키': '2027.시급', '값': '10,800원' }]).hourly, 10800);
  const bad = Rates.resolve(2027, '시간제', 3, [{ '키': '2027.시급', '값': '모름' }]);
  assert.strictEqual(bad.hourly, 10700);
  assert.strictEqual(bad.source, '2027년 개정사항(안)');
});
