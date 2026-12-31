// 독립 검증에서 나온 문제를 고친 뒤, 다시 생기지 않게 지키는 시험.
// 돈(분 공제), 같은 날 근태 겹침, 배치기관 옮기기, 잠금·확인번호, 돌려받은 것 알림, 파일 이름, 시트 쓰기.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { loadShared, plain } = require('../tools/gas-loader');
const { FakeSpreadsheet } = require('./fake-sheets');
const seed = require('../tools/seed');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js

function world(now = '2027-03-02T10:00:00+09:00') {
  const { repo } = seed.makeRepo(G);
  const files = seed.memoryFiles();
  const state = { now };
  const base = () => ({ repo, now: Date.parse(state.now), lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex'), hash: seed.sha256, secret: () => 'local-secret-0123456789abcdef0123456789abcdef', files });
  const admin = (a, p) => plain(G.AdminService.handle(Object.assign(base(), { user: { email: 'staff@example.org', name: '이지원', role: '관리자' }, owner: 'owner@example.org' }), a, p));
  const links = {};
  for (const id of ['S001', 'S002', 'S003', 'S004']) links[id] = admin('site.access', { id, mode: 'issue' });
  const site = (id, a, p, cred) => plain(G.SiteService.handle(base(), a, Object.assign({ k: links[id].key, pin: links[id].pin }, cred || {}, p || {})));
  return { repo, admin, site, links, base };
}
const dayOf = (w, pid, date) => w.admin('person', { pid, ym: date.slice(0, 7) }).row.days.find((d) => d.date === date);
const codes = (d) => d.flags.map((f) => f.code);

// ── 돈: 지각·조퇴 분 ─────────────────────────────

test('기록으로 잡힌 지각이 휴게시간을 넘으면 “분 확인”으로 막고, 담당자가 분을 넣으면 그 분이 쓰인다', () => {
  const w = world();
  // 근무일정 09:00–13:30(휴게 30분). 11:00에 왔으면 시계 차이는 120분이지만 휴게가 들어 있을 수 있다.
  w.site('S001', 'check.save', { ym: '2027-02', pid: 'P001', date: '2027-02-22', in: '11:00', out: '13:30' });
  let d = dayOf(w, 'P001', '2027-02-22');
  assert.ok(codes(d).includes('MIN_CHECK'), JSON.stringify(d.flags));
  assert.match(d.minuteNote, /지각 120분/);
  const m = w.admin('month', { ym: '2027-02' });
  assert.ok(m.flags.some((f) => f.code === 'MIN_CHECK' && f.pid === 'P001' && f.date === '2027-02-22'));
  assert.ok(m.flags.find((f) => f.code === 'MIN_CHECK').minutes.late === 120);
  // 담당자가 실제로 빠진 분을 넣으면 그 분으로 계산하고 확인 필요는 사라진다
  w.admin('entry.add', { pid: 'P001', from: '2027-02-22', to: '2027-02-22', kind: '지각', minutes: 90, reason: '휴게 빼고 90분 — 배치기관 확인', basis: '통화' });
  d = dayOf(w, 'P001', '2027-02-22');
  assert.ok(!codes(d).includes('MIN_CHECK'));
  assert.match(d.minuteNote, /지각 90분/);
});

test('지각·조퇴·외출을 합쳐도 그날 근무시간보다 많이 빼지 않는다 — 넘으면 확인 필요', () => {
  const w = world();
  // 09:30에 퇴근(조퇴 240분 = 하루 근무 4시간 전부) + 외출 60분 → 300분이지만 240분까지만
  w.site('S001', 'check.save', { ym: '2027-02', pid: 'P002', date: '2027-02-23', in: '09:00', out: '09:30' });
  w.admin('entry.add', { pid: 'P002', from: '2027-02-23', to: '2027-02-23', kind: '외출', minutes: 60, reason: '병원', basis: '배치기관' });
  const d = dayOf(w, 'P002', '2027-02-23');
  const f = d.flags.find((x) => x.code === 'MIN_CHECK');
  assert.ok(f, JSON.stringify(d.flags));
  assert.match(f.text, /조퇴와 외출/);              // 조사도 맞게
  assert.match(f.text, /300분이 그날 근무시간 240분보다 길어요/);
  assert.strictEqual(d.minuteNote, '조퇴 240분');   // 외출 60분은 상한에 걸려 빠진다
  assert.ok(w.admin('month', { ym: '2027-02' }).flags.some((x) => x.code === 'MIN_CHECK'));
});

// ── 같은 날 근태가 겹치지 않게 ─────────────────────────────

test('같은 날에 하루 근태를 두 번, 같은 지각을 두 번 넣을 수 없고, 출퇴근을 체크한 날에는 결근·연가를 넣을 수 없다', () => {
  const w = world();
  const add = (pid, date, kind, minutes) => w.admin('entry.add', { pid, from: date, to: date, kind, minutes, reason: '확인함', basis: '통화' });
  // P001 2.4 는 이미 결근
  assert.throws(() => add('P001', '2027-02-04', '병가'), /이미 결근으로 넣은 날/);
  assert.throws(() => add('P001', '2027-02-04', '지각', 10), /결근으로 넣은 날이라 지각을 넣을 수 없어요/);
  // P001 2.24 는 배치기관이 체크한 날
  assert.throws(() => add('P001', '2027-02-24', '연가'), /배치기관이 출퇴근을 체크한 날이에요/);
  // 지각은 하루에 한 번, 외출은 여러 번
  add('P004', '2027-02-03', '지각', 20);
  assert.throws(() => add('P004', '2027-02-03', '지각', 25), /이미 지각 입력이 있어요/);
  add('P004', '2027-02-03', '외출', 10);
  add('P004', '2027-02-03', '외출', 15);
  // 앞의 입력을 취소하면 다시 넣을 수 있다
  const e = w.admin('person', { pid: 'P004', ym: '2027-02' }).entries.find((x) => x['종류'] === '지각' && !x['취소시각']);
  w.admin('entry.cancel', { id: e['입력ID'], reason: '분을 잘못 넣음' });
  add('P004', '2027-02-03', '지각', 25);
});

// ── 배치기관 옮기기 ─────────────────────────────

test('배치기관을 옮기면 옮긴 날 전은 옛 기관이, 그날부터는 새 기관이 보고 체크한다', () => {
  const w = world();
  w.admin('person.save', { id: 'P001', fields: { '배치기관ID': 'S002' }, siteFrom: '2027-02-15' });
  const p = w.admin('people').participants.find((x) => x['참여자ID'] === 'P001');
  assert.strictEqual(p['배치기관이력'], 'S001~2027-02-14');
  // 옛 기관: 2월 앞쪽만 보이고, 뒤쪽은 고칠 수 없다
  const old = w.site('S001', 'home', { ym: '2027-02' }).people.find((x) => x.id === 'P001');
  assert.ok(old && old.days.every((d) => d.date <= '2027-02-14'), '옛 기관에는 옮기기 전 날만');
  assert.throws(() => w.site('S001', 'check.save', { ym: '2027-02', pid: 'P001', date: '2027-02-22', as: 'schedule' }), /./);
  // 새 기관: 옮긴 날부터만
  const now = w.site('S002', 'home', { ym: '2027-02' }).people.find((x) => x.id === 'P001');
  assert.ok(now && now.days.every((d) => d.date >= '2027-02-15'), '새 기관에는 옮긴 날부터');
  assert.throws(() => w.site('S002', 'check.save', { ym: '2027-02', pid: 'P001', date: '2027-02-10', as: 'schedule' }), /./);
  // 3월에는 옛 기관 화면에 나오지 않는다
  assert.ok(!w.site('S001', 'home', { ym: '2027-03' }).people.some((x) => x.id === 'P001'));
  // 변경 기록에 옮긴 날이 남는다
  assert.ok(w.admin('audit', { q: 'P001' }).some((a) => /2027-02-15부터/.test(JSON.stringify(a))));
});

// ── 잠금·확인번호 ─────────────────────────────

test('확인번호 형식이 틀린 것은 틀린 횟수에 넣지 않고, 잠긴 기관은 수행기관이 같은 번호 그대로 풀어 줄 수 있다', () => {
  const w = world();
  const wrong = w.links.S001.pin === '000000' ? '111111' : '000000';
  assert.throws(() => w.site('S001', 'home', {}, { pin: '12ab' }), /6자리/);
  assert.throws(() => w.site('S001', 'home', {}, { pin: wrong }), /4번 더 틀리면/); // 형식 틀림은 세지 않았다
  for (let i = 0; i < 4; i++) { try { w.site('S001', 'home', {}, { pin: wrong }); } catch (e) { /* 잠길 때까지 */ } }
  assert.throws(() => w.site('S001', 'enter'), /잠겼어요/);
  w.admin('site.access', { id: 'S001', mode: 'unlock' });
  assert.strictEqual(w.site('S001', 'enter').site.name, '행복동 주민센터');
  assert.ok(w.admin('audit', { q: '잠금 풀기' }).length >= 1);
  // 링크를 끊은 기관은 풀 것이 없다
  w.admin('site.access', { id: 'S002', mode: 'revoke' });
  assert.throws(() => w.admin('site.access', { id: 'S002', mode: 'unlock' }), /./);
});

// ── 돌려받은 것 ─────────────────────────────

test('수행기관이 돌려보낸 근태 알림은 첫 화면에 알리고, 다시 알리면 사라진다', () => {
  const w = world();
  w.site('S001', 'notice.add', { ym: '2027-03', pid: 'P001', kind: '연가', from: '2027-03-05', to: '2027-03-05', reason: '집안 행사' });
  const id = w.admin('inbox', { ym: '2027-03' }).notices.find((n) => n.pid === 'P001').id;
  w.admin('notice.reject', { id, memo: '날짜를 다시 확인해 주세요' });
  let v = w.site('S001', 'enter');
  assert.strictEqual(v.alerts.notices, 1);
  assert.deepStrictEqual(v.alerts.months, ['2027-03']);
  assert.strictEqual(v.notices.find((n) => n.id === id).open, true);
  w.site('S001', 'notice.add', { ym: '2027-03', pid: 'P001', kind: '연가', from: '2027-03-05', to: '2027-03-05', reason: '집안 행사(날짜 확인함)' });
  v = w.site('S001', 'enter');
  assert.strictEqual(v.alerts.notices, 0);
  assert.strictEqual(v.notices.find((n) => n.id === id).open, false);
});

test('반영한 알림의 근태 입력을 취소하면 알림이 “반영 취소”가 되고 배치기관에 다시 알린다', () => {
  const w = world();
  w.site('S001', 'notice.add', { ym: '2027-03', pid: 'P002', kind: '연가', from: '2027-03-04', to: '2027-03-04', reason: '개인 사정' });
  const id = w.admin('inbox', { ym: '2027-03' }).notices.find((n) => n.pid === 'P002').id;
  w.admin('notice.approve', { id, kind: '연가' });
  const n = w.admin('inbox', { ym: '2027-03' }).notices.find((x) => x.id === id);
  assert.strictEqual(n.state, '반영');
  w.admin('entry.cancel', { id: n.entryId, reason: '날짜를 잘못 반영함' });
  const after = w.admin('inbox', { ym: '2027-03' }).notices.find((x) => x.id === id);
  assert.strictEqual(after.state, '반영 취소');
  assert.match(after.memo, /반영을 취소함 · 까닭: 날짜를 잘못 반영함/);
  const v = w.site('S001', 'enter');
  assert.strictEqual(v.alerts.notices, 1);
  assert.strictEqual(v.notices.find((x) => x.id === id).state, '반영 취소');
});

// ── 파일 이름 · 시트 쓰기 ─────────────────────────────

test('서류 이름: 경로·보이지 않는 글자·겹친 확장자를 지우고 실제 형식의 확장자만 붙인다', () => {
  const name = G.Evidence.safeName('C:\\temp\\..\\진단서\u202Egnp\u200B.pdf.html', 'application/pdf');
  assert.ok(name.endsWith('.pdf') && !/\.html|\\|\/|\u202E|\u200B/.test(name), name);
  assert.strictEqual(G.Evidence.safeName('사진.jpeg.exe', 'image/jpeg'), '사진.jpg');
  assert.ok(G.Evidence.safeName('가'.repeat(200) + '.pdf', 'application/pdf').length <= 74);
});

test('두 프로젝트가 함께 쓰는 시트(증빙서류·감사로그)는 한 줄씩 덧붙여 서로 덮어쓰지 않는다', () => {
  const ss = FakeSpreadsheet();
  const repo = G.Repo.SheetRepo(ss);
  repo.setup();
  const n = {};
  for (const name of ['증빙서류', '감사로그', '출퇴근원본']) {
    const sh = ss.sheets[name];
    const orig = sh.appendRow;
    n[name] = 0;
    sh.appendRow = (row) => { n[name]++; return orig(row); };
  }
  repo.append('증빙서류', [{ '서류ID': 'D1', '연월': '2027-02' }, { '서류ID': 'D2', '연월': '2027-02' }]);
  repo.append('감사로그', [{ '시각': '2027-02-01 10:00:00', '행동': '=SUM(1)' }]);
  repo.append('출퇴근원본', [{ '참여자ID': 'P001', '날짜': '2027-02-01' }]);
  assert.deepStrictEqual(n, { '증빙서류': 2, '감사로그': 1, '출퇴근원본': 0 });
  assert.deepStrictEqual(plain(repo.all('증빙서류')).map((r) => [r['서류ID'], r._row]), [['D1', 2], ['D2', 3]]);
  assert.strictEqual(plain(repo.all('감사로그'))[0]['행동'], '=SUM(1)'); // 수식으로 실행되지 않는다
});

// ── 두 번째 검증에서 나온 것 ─────────────────────────────

test('확정한 달이나 옛 기관이 제출한 달 안으로는 배치기관을 옮길 수 없다 — 지난 기록이 다른 기관으로 넘어가지 않는다', () => {
  const w = world();
  // 1월은 확정된 달
  assert.throws(() => w.admin('person.save', { id: 'P001', fields: { '배치기관ID': 'S002' }, siteFrom: '2027-01-11' }), /2027년 1월은 마감이 확정된 달/);
  assert.throws(() => w.admin('person.save', { id: 'P001', fields: { '배치기관ID': 'S002' }, siteFrom: '2027-01-01' }), /마감이 확정된 달/);
  // S002 가 2월 체크를 제출한 뒤(P003)
  w.site('S002', 'month.submit', { ym: '2027-02' });
  assert.throws(() => w.admin('person.save', { id: 'P003', fields: { '배치기관ID': 'S001' }, siteFrom: '2027-02-15' }), /이미 제출했어요/);
  w.admin('person.save', { id: 'P003', fields: { '배치기관ID': 'S001' }, siteFrom: '2027-03-02' }); // 제출한 달 다음부터는 된다
  // 아무것도 바뀌지 않았다
  assert.strictEqual(w.admin('people').participants.find((x) => x['참여자ID'] === 'P001')['배치기관ID'], 'S001');
  assert.throws(() => w.site('S002', 'check.save', { ym: '2027-02', pid: 'P001', date: '2027-02-10', in: '09:00', out: '10:00' }), /이 기관의 참여자가 아니에요/);
});

test('근무 시간이 끝난 뒤에는 “지금 출근 체크”를 받지 않고 시각을 직접 넣게 한다', () => {
  const w = world('2027-03-02T19:47:00+09:00');
  assert.throws(() => w.site('S001', 'check.save', { ym: '2027-03', pid: 'P001', now: '출근' }), /근무 시간\(09:00–13:30\)이 이미 끝났어요/);
  const v = w.site('S001', 'check.save', { ym: '2027-03', pid: 'P001', date: '2027-03-02', in: '09:00', out: '13:30' });
  assert.strictEqual(v.people.find((p) => p.id === 'P001').days.find((d) => d.date === '2027-03-02').kind, 'done');
});
