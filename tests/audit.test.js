// 2026-12-31 전체 검증에서 나온 문제의 회귀 테스트.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { loadShared, plain } = require('../tools/gas-loader');
const seed = require('../tools/seed');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js
const { Payroll, Rates, Schedule, Holidays } = G;

function hoursOn(rows) {
  const list = Schedule.index(rows.map((r) => Object.assign({ '참여자ID': 'X' }, r))).X;
  return (d) => Schedule.hoursOn(list, d);
}
const even = (from, h) => ({ '적용시작일': from, '월': h, '화': h, '수': h, '목': h, '금': h });
function pay(ym, type, rows, absent) {
  const [y, m] = ym.split('-').map(Number);
  return plain(Payroll.compute({
    ym, type, rate: Rates.resolve(y, type, m, []), start: '2027-01-01',
    hoursOn: hoursOn(rows), statusOn: (d) => (absent.includes(d) ? '결근' : '근무')
  }));
}

test('12월 첫 주가 11월과 걸쳐도 주휴 1일분은 12월 기준이다 — 시간제 3.8시간, 전일제 7.5시간', () => {
  // 2027.12.1은 수요일: 11.29(월)·11.30(화)는 11월 일정(4·8시간), 12.1부터 3.8·7.5시간 → 그 주 합은 19.4·38.5시간
  const part = pay('2027-12', '시간제', [even('2027-01-01', '4'), even('2027-12-01', '3.8')], ['2027-12-02']);
  assert.strictEqual(part.D, 3.8);
  assert.strictEqual(part.wage, 1059300 - 40660 - 40660, part.formula);
  const full = pay('2027-12', '전일제', [even('2027-01-01', '8'), even('2027-12-01', '7.5')], ['2027-12-02']);
  assert.strictEqual(full.D, 7.5);
  assert.strictEqual(full.wage, 2097200 - 80250 - 80250, full.formula);
});

test('2027 휴일 목록에 제헌절과 그 대체공휴일이 들어 있다', () => {
  const days = Holidays.PRESETS[2027].map((x) => x[0]);
  assert.ok(days.includes('2027-07-17') && days.includes('2027-07-19'));
  assert.ok(Holidays.PRESETS[2026].map((x) => x[0]).includes('2026-07-17'));
  assert.strictEqual(new Set(days).size, days.length);
});

function world() {
  const { repo } = seed.makeRepo(G);
  const state = { now: '2027-03-02T10:00:00+09:00', secret: 'local-secret-0123456789abcdef0123456789abcdef' };
  const base = () => ({ repo, now: Date.parse(state.now), lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex'), hash: seed.sha256, secret: () => state.secret, files: seed.memoryFiles() });
  const admin = (a, p) => plain(G.AdminService.handle(Object.assign(base(), { user: { email: 'staff@example.org', name: '이지원', role: '관리자' }, owner: 'owner@example.org' }), a, p));
  const link = admin('site.access', { id: 'S001', mode: 'issue' });
  const site = (a, p) => plain(G.SiteService.handle(base(), a, Object.assign({ k: link.key, pin: link.pin }, p || {})));
  return { repo, base, state, link, site };
}

test('근무상황일지 표는 주소에 담긴 값(키·표)만으로 확인번호를 맞혀 볼 수 없다', () => {
  const w = world();
  const { t } = w.site('doc.link', { ym: '2027-02' });
  const [exp, sig] = t.split('.');
  // 예전 방식: sha256('doc|기관ID|sha256(pin|키|확인번호)|연월|만료') — 맞는 확인번호를 넣어도 표와 같지 않아야 한다
  const pinHash = seed.sha256('pin|' + w.link.key + '|' + w.link.pin);
  assert.notStrictEqual(seed.sha256('doc|S001|' + pinHash + '|2027-02|' + exp), sig);
  // 서버의 비밀값이 다르면 같은 표가 나오지 않는다(다른 곳에서 만들 수 없다)
  w.state.secret = 'another-secret-0123456789abcdef0123456789abcdef';
  assert.throws(() => G.SiteService.doc(w.base(), { k: w.link.key, t, ym: '2027-02' }), /다시 열어야 해요/);
});

test('비밀값이 준비되지 않았으면 표를 만들지 않는다', () => {
  const w = world();
  w.state.secret = '';
  assert.throws(() => w.site('doc.link', { ym: '2027-02' }), /아직 준비되지 않았어요/);
});

test('서식의 생년월일·지급일 칸은 날짜가 아닌 값을 그대로 찍지 않는다', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'shared', '09_Docs.js'), 'utf8');
  assert.ok(/function dot\(ymd\).*Dates\.isYmd\(ymd\)/.test(src) && /function birth\(ymd\).*Dates\.isYmd\(ymd\)/.test(src));
});

function adminWorld() {
  const { repo } = seed.makeRepo(G);
  const ctx = () => ({ repo, now: Date.parse('2027-03-02T10:00:00+09:00'), lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex'), hash: seed.sha256, files: seed.memoryFiles(), user: { email: 'staff@example.org', name: '이지원', role: '관리자' }, owner: 'owner@example.org' });
  return { repo, call: (a, p) => plain(G.AdminService.handle(ctx(), a, p)) };
}

test('참여종료일 없이 상태만 종료로 바꿀 수 없다 — 종료일이 없으면 그 뒤 달에도 임금이 계산된다', () => {
  const w = adminWorld();
  assert.throws(() => w.call('person.save', { id: 'P005', fields: { '상태': '종료' } }), /참여종료일을 넣어 주세요/);
  w.call('person.save', { id: 'P005', fields: { '상태': '종료', '참여종료일': '2027-03-31' } });
  // 종료일이 이미 있는 사람의 다른 칸 수정은 그대로 된다
  w.call('person.save', { id: 'P005', fields: { '주요업무': '자료 정리·스캔' } });
});

test('지각을 넣은 날에 결근을 넣을 수 없다(순서를 바꿔도 같은 날 근태가 겹치지 않는다)', () => {
  const w = adminWorld();
  w.call('entry.add', { pid: 'P001', from: '2027-03-02', kind: '지각', minutes: 30, reason: '버스 지연' });
  assert.throws(() => w.call('entry.add', { pid: 'P001', from: '2027-03-02', kind: '결근', reason: '결근으로 정정' }), /지각 입력이 있어요/);
});

test('시트에 날짜 값으로 들어온 옛 생년월일도 하루 어긋나지 않는다(서울 +8:30 시기, 서머타임 시기)', () => {
  // 서울 자정을 가리키는 시각: 1957년은 UTC+8:30, 1988년 여름은 UTC+10 (Apps Script 쪽 Date 로 만든다)
  const at = (...a) => require('vm').runInContext('new Date(' + Date.UTC(...a) + ')', G);
  assert.strictEqual(G.Dates.normalize(at(1957, 2, 9, 15, 30)), '1957-03-10');
  assert.strictEqual(G.Dates.normalize(at(1988, 5, 14, 14, 0)), '1988-06-15');
  assert.strictEqual(G.Dates.normalize(at(2027, 0, 4, 15, 0)), '2027-01-05');
});

test('마감 시트의 봉인 칸을 지우면 알린다(봉인이 없으면 확정 사본을 고쳐도 드러나지 않는다)', () => {
  const w = adminWorld();
  assert.deepStrictEqual(w.call('month', { ym: '2027-01' }).changedSinceLock, []);
  const row = w.repo.all('마감').filter((r) => String(r['연월']) === '2027-01').pop();
  w.repo.update('마감', row._row, { '봉인': '' });
  if (typeof w.repo.forget === 'function') w.repo.forget('마감');
  assert.ok(w.call('month', { ym: '2027-01' }).changedSinceLock.some((c) => /봉인 칸이 비어/.test(c.what.join(' '))));
});

test('마감 시트의 해제시각 칸에 아무 글자나 적어도 잠금이 풀리지 않고, 알린다 — 화면에서 푼 것만 풀린다', () => {
  const w = adminWorld();
  const row = () => w.repo.all('마감').filter((r) => String(r['연월']) === '2027-01').pop();
  for (const patch of [{ '해제시각': 'x' }, { '해제시각': '2027-03-01 09:00:00' }, { '해제시각': '2027-03-01 09:00:00', '상태': '해제' }]) {
    w.repo.update('마감', row()._row, Object.assign({ '상태': '확정', '해제시각': '' }, patch));
    const m = w.call('month', { ym: '2027-01' });
    assert.strictEqual(m.locked, true, JSON.stringify(patch));
    assert.ok(m.changedSinceLock.some((c) => /해제 칸/.test(c.what.join(' '))), JSON.stringify(patch));
    assert.throws(() => w.call('entry.add', { pid: 'P001', from: '2027-01-12', kind: '결근', reason: '잠긴 달에 넣어 보기' }), /확정/);
  }
  w.repo.update('마감', row()._row, { '상태': '확정', '해제시각': '' });
  assert.deepStrictEqual(w.call('month', { ym: '2027-01' }).changedSinceLock, []);
  // 화면에서 사유를 적고 풀면 풀린다
  w.call('reopen', { ym: '2027-01', reason: '소득세 정정이 필요해 다시 엽니다' });
  assert.strictEqual(w.call('month', { ym: '2027-01' }).locked, false);
});

test('확정된 달의 보수대장은 기관명 설정을 바꿔도 확정할 때의 이름으로 찍힌다', () => {
  const w = adminWorld();
  const before = w.call('doc', { kind: '20', ym: '2027-01' });
  w.call('setting.save', { key: '기관명', value: '새이름복지관' });
  const after = w.call('doc', { kind: '20', ym: '2027-01' });
  assert.ok(!after.includes('새이름복지관'));
  assert.strictEqual(after, before);
  assert.ok(w.call('doc', { kind: '20', ym: '2027-02' }).includes('새이름복지관')); // 초안인 달은 지금 설정
});

test('정산 일괄 저장은 시트 쓰기를 묶는다 — 100명을 저장해도 쓰기 횟수가 사람 수만큼 늘지 않는다', () => {
  const { FakeSpreadsheet } = require('./fake-sheets');
  const ss = FakeSpreadsheet();
  const repo = G.Repo.SheetRepo(ss);
  repo.setup();
  const N = 100;
  repo.append('배치기관', [{ '배치기관ID': 'S001', '이름': '가상기관', '상태': '사용' }]);
  const people = [], sched = [];
  for (let i = 1; i <= N; i++) {
    const pid = 'P' + String(i).padStart(3, '0');
    people.push({ '참여자ID': pid, '이름': '가상' + i, '사업유형': '시간제', '배치기관ID': 'S001', '참여시작일': '2027-01-01', '상태': '참여중', '체크방식': '수기' });
    sched.push({ '참여자ID': pid, '적용시작일': '2027-01-01', '월': '09:00-13:30 휴게30', '화': '09:00-13:30 휴게30', '수': '09:00-13:30 휴게30', '목': '09:00-13:30 휴게30', '금': '09:00-13:30 휴게30' });
  }
  repo.append('참여자', people);
  repo.append('근무일정', sched);
  let writes = 0;
  for (const name of ['월정산', '감사로그']) {
    const sh = ss.sheets[name];
    const getRange = sh.getRange, appendRow = sh.appendRow;
    sh.getRange = (...a) => { const r = getRange(...a); const set = r.setValues; r.setValues = (v) => { writes++; return set(v); }; return r; };
    sh.appendRow = (row) => { writes++; return appendRow(row); };
  }
  const call = (a, p) => plain(G.AdminService.handle({ repo, now: Date.parse('2027-03-02T10:00:00+09:00'), lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex'), hash: seed.sha256, files: seed.memoryFiles(), user: { email: 'staff@example.org', name: '이지원', role: '관리자' }, owner: 'owner@example.org' }, a, p));
  const items = (v) => people.map((p, i) => ({ pid: p['참여자ID'], values: v(i) }));
  // 처음 저장: 새 줄 100개
  assert.strictEqual(call('settle.save', { ym: '2027-02', items: items(() => ({ '국민연금': 56150, '건강보험': 40380 })) }).changed, N);
  console.log('    새 줄 100명 저장: 시트 쓰기 ' + writes + '번');
  assert.ok(writes <= 10, '새 줄 저장 쓰기 ' + writes + '번');
  // 다시 저장: 있는 줄 100개 고치기(사람마다 값이 다르고, 절반은 다른 칸도 고친다)
  writes = 0;
  assert.strictEqual(call('settle.save', { ym: '2027-02', items: items((i) => (i % 2 ? { '국민연금': 50000 + i, '고용보험': 10110 } : { '국민연금': 50000 + i })) }).changed, N);
  console.log('    있는 줄 100명 고치기: 시트 쓰기 ' + writes + '번');
  assert.ok(writes <= 15, '고치기 쓰기 ' + writes + '번');
  // 값이 제자리에 들어갔는가
  const rows = plain(repo.all('월정산')).filter((r) => r['연월'] === '2027-02');
  assert.strictEqual(rows.length, N);
  rows.forEach((r) => {
    const i = Number(r['참여자ID'].slice(1)) - 1;
    assert.strictEqual(Number(r['국민연금']), 50000 + i, r['참여자ID']);
    assert.strictEqual(Number(r['건강보험']), 40380);
    assert.strictEqual(String(r['고용보험']), i % 2 ? '10110' : '');
    assert.strictEqual(r['수정자'], '이지원 (staff@example.org)');
  });
  // 변경 기록에는 100명 모두의 이름이 남는다
  const log = plain(repo.all('감사로그')).filter((a) => a['행동'] === '월 정산 수정').map((a) => a['대상'] + ' ' + a['내용']).join('\n');
  people.forEach((p) => assert.ok(log.includes(p['이름'] + ' —') || log.includes(' ' + p['이름'] + ' '), p['이름']));
});
