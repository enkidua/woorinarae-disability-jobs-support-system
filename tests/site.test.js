// 배치기관 화면(체크·근태 알림·서류·월 제출)과 수행기관의 확인.
// 참여자(당사자) 화면은 없다 — 배치기관이 체크하고, 수행기관이 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { loadShared, plain } = require('../tools/gas-loader');
const seed = require('../tools/seed');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js

/** 예시 장부(1월 확정) + 배치기관 링크. now 를 바꿔 가며 수행기관(admin)·배치기관(site)으로 부른다. */
function world(now = '2027-03-02T10:00:00+09:00') {
  const { repo } = seed.makeRepo(G);
  const files = seed.memoryFiles();
  const state = { now };
  const base = () => ({ repo, now: Date.parse(state.now), lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex'), hash: seed.sha256, secret: () => 'local-secret-0123456789abcdef0123456789abcdef', files });
  const adminCtx = (role = '관리자') => Object.assign(base(), { user: { email: 'staff@example.org', name: '이지원', role }, owner: 'owner@example.org' });
  const admin = (a, p) => plain(G.AdminService.handle(adminCtx(), a, p));
  const links = {};
  for (const id of ['S001', 'S002', 'S003', 'S004']) links[id] = admin('site.access', { id, mode: 'issue' });
  const site = (id, a, p, cred) => plain(G.SiteService.handle(base(), a, Object.assign({ k: links[id].key, pin: links[id].pin }, cred || {}, p || {})));
  return { repo, files, state, admin, adminCtx, site, links, base, at: (t) => { state.now = t; } };
}
const PDF = { name: '서류.pdf', mime: 'application/pdf', data: seed.PDF };
const PNG = { name: '사진.png', mime: 'image/png', data: seed.PNG };
const person = (v, id) => v.people.find((p) => p.id === id);
const day = (v, id, date) => person(v, id).days.find((d) => d.date === date);

// ── 들어오기 ─────────────────────────────

test('배치기관은 수행기관이 만든 링크와 확인번호로만 들어온다 — 시트에는 알아보는 값만 남는다', () => {
  const w = world();
  const v = w.site('S001', 'enter');
  assert.strictEqual(v.site.name, '행복동 주민센터');
  assert.deepStrictEqual(v.people.map((p) => p.name), ['김하늘', '박서준']); // 자기 기관 참여자만
  const dump = JSON.stringify(w.repo.dump());
  assert.ok(!dump.includes(w.links.S001.key) && !dump.includes('"' + w.links.S001.pin + '"'), '링크 키·확인번호 원문이 시트에 남으면 안 된다');
  // 수행기관 화면에도 해시는 나가지 않는다
  const sites = w.admin('people').sites;
  assert.ok(sites.every((s) => !('접속키해시' in s) && !('확인번호해시' in s)));
  assert.strictEqual(sites[0].access.has, true);
  assert.ok(sites[0].access.last, '들어온 시각이 남는다');
  // 임금·생년월일·연락처는 배치기관 화면에 없다
  const text = JSON.stringify(v);
  assert.ok(!/생년월일|1985-04-12|휴대폰|국민연금|wage|net/.test(text), text.slice(0, 200));
});

test('확인번호를 넣기 전에는 참여자 명단도 기관 이름도 내려가지 않는다', () => {
  const w = world();
  const names = ['김하늘', '박서준', '행복동'];
  for (const cred of [{ pin: '' }, { pin: w.links.S001.pin === '000000' ? '111111' : '000000' }, { k: 'f'.repeat(40) }]) {
    for (const action of ['enter', 'home', 'check.save', 'doc.link', 'month.submit']) {
      assert.throws(() => w.site('S001', action, { ym: '2027-02', pid: 'P001' }, cred), (e) => names.every((n) => !e.message.includes(n)), action);
    }
  }
});

test('같은 기관에 이름이 같은 참여자가 있을 때만 번호와 하는 일을 붙인다 — 생년월일은 보내지 않는다', () => {
  const w = world();
  assert.deepStrictEqual(w.admin('boot').same, []);
  const day = '09:00-13:30 휴게30';
  const { id } = w.admin('person.save', { fields: { '이름': '김하늘', '생년월일': '1979-03-15', '사업유형': '시간제', '참여시작일': '2027-02-01', '배치기관ID': 'S001', '주요업무': '우편물 분류', '체크방식': '배치기관' }, schedule: { days: { '월': day, '화': day, '수': day, '목': day, '금': day } } });
  const v = w.site('S001', 'home', { view: '2027-02' });
  const names = Object.fromEntries(v.people.map((p) => [p.id, p.name]));
  assert.strictEqual(names[id], '김하늘 (' + id + ' · 우편물 분류)');
  assert.match(names.P001, /^김하늘 \(P001/);
  assert.strictEqual(Object.values(names).filter((n) => n === '박서준').length, 1); // 겹치지 않는 이름은 그대로
  assert.deepStrictEqual(v.docs.people.map((p) => p.name).sort(), Object.values(names).sort());
  assert.ok(!/1979-03-15|1985-04-12/.test(JSON.stringify(v)));
  // 다른 기관 화면에는 번호가 붙지 않고, 수행기관 화면은 겹치는 이름을 안다
  assert.ok(w.site('S002', 'home', {}).people.every((p) => !/\(P/.test(p.name)));
  assert.deepStrictEqual(w.admin('boot').same, ['김하늘']);
  assert.deepStrictEqual(w.admin('people').same, ['김하늘']);
});

test('확인번호를 5번 틀리면 잠기고, 맞는 번호로도 들어올 수 없다 — 링크를 다시 만들면 풀리고 옛 링크는 못 쓴다', () => {
  const w = world();
  const wrong = w.links.S001.pin === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 4; i++) assert.throws(() => w.site('S001', 'home', {}, { pin: wrong }), new RegExp((5 - i) + '번 더 틀리면'));
  assert.throws(() => w.site('S001', 'home', {}, { pin: wrong }), /잠겼어요/);
  assert.throws(() => w.site('S001', 'enter'), /잠겼어요/); // 맞는 번호도 막힌다
  assert.strictEqual(w.admin('people').sites[0].access.locked, true);
  assert.ok(w.admin('audit', { q: '확인번호 틀림' }).length >= 5);
  const old = w.links.S001;
  w.links.S001 = w.admin('site.access', { id: 'S001', mode: 'issue' });
  assert.strictEqual(w.site('S001', 'enter').site.name, '행복동 주민센터');
  assert.throws(() => w.site('S001', 'enter', {}, { k: old.key, pin: old.pin }), /링크가 맞지 않거나/);
  // 틀린 횟수는 맞게 들어오면 다시 0
  assert.throws(() => w.site('S001', 'home', {}, { pin: wrong }), /4번 더/);
  w.site('S001', 'enter');
  assert.strictEqual(w.admin('people').sites[0].access.fails, 0);
});

test('링크를 끊거나 기관을 중지하면 들어올 수 없고, 형식이 다른 키는 바로 막힌다', () => {
  const w = world();
  w.admin('site.access', { id: 'S002', mode: 'revoke' });
  assert.throws(() => w.site('S002', 'enter'), /링크가 맞지 않거나/);
  w.admin('site.save', { id: 'S003', fields: { '이름': '한빛시립미술관', '담당자': '박큐레', '상태': '중지' } });
  assert.throws(() => w.site('S003', 'enter'), /링크가 맞지 않거나/);
  assert.throws(() => w.admin('site.access', { id: 'S003', mode: 'issue' }), /중지한 배치기관/);
  for (const k of ['', 'abc', '../../etc', 'G'.repeat(40), null, {}]) {
    assert.throws(() => G.SiteService.handle(w.base(), 'home', { k, pin: '123456' }), /링크가 맞지 않거나/);
  }
  assert.throws(() => w.site('S001', 'boot'), /알 수 없는 요청/);      // 수행기관 일은 이 길로 부를 수 없다
  assert.throws(() => w.site('S001', 'person.save'), /알 수 없는 요청/);
  // 배치기관 쪽 신원(로그인한 사람 없음)으로는 수행기관 서비스를 부를 수 없다
  assert.throws(() => G.AdminService.handle(w.base(), 'people', {}), /수행기관 담당자 계정으로만/);
  assert.throws(() => G.AdminService.handle(Object.assign(w.base(), { site: { id: 'S001', name: 'x' } }), 'month', { ym: '2027-02' }), /수행기관 담당자 계정으로만/);
});

// ── 출퇴근 체크 ─────────────────────────────

test('오늘 출근·퇴근을 체크하면 서버 시각으로 기록되고 수행기관 화면에 “배치기관 체크”로 보인다', () => {
  const w = world('2027-03-02T08:52:00+09:00');
  let v = w.site('S001', 'check.save', { pid: 'P001', now: '출근' });
  assert.deepStrictEqual([day(v, 'P001', '2027-03-02').kind, day(v, 'P001', '2027-03-02').in], ['in', '08:52']);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', now: '출근' }), /이미 체크했어요/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P002', now: '퇴근' }), /출근을 먼저/);
  w.at('2027-03-02T13:31:00+09:00');
  v = w.site('S001', 'check.save', { pid: 'P001', now: '퇴근' });
  assert.deepStrictEqual([day(v, 'P001', '2027-03-02').kind, day(v, 'P001', '2027-03-02').out], ['done', '13:31']);
  const d = w.admin('person', { pid: 'P001', ym: '2027-03' }).row.days.find((x) => x.date === '2027-03-02');
  assert.deepStrictEqual([d.status, d.in, d.out, d.source], ['근무', '08:52', '13:31', '배치기관 체크']);
  const raw = w.repo.all('출퇴근원본').filter((r) => r['날짜'] === '2027-03-02');
  assert.ok(raw.every((r) => r['입력주체'] === '배치기관' && r['입력자'] === '배치기관 행복동 주민센터 김담당' && r['비고'] === '당일 체크'));
  assert.ok(w.admin('audit', { q: '출퇴근 체크' }).some((r) => r['사용자'] === '배치기관 행복동 주민센터 김담당'));
});

test('지난 날은 근무일정대로 또는 시각을 넣어 체크한다 — 나중에 넣은 것은 표시가 남는다', () => {
  const w = world('2027-03-04T10:00:00+09:00');
  // 2월 17일 박서준: 퇴근 체크가 빠져 있다
  let v = w.site('S001', 'home', { ym: '2027-02' });
  assert.strictEqual(day(v, 'P002', '2027-02-17').kind, 'todo');
  assert.strictEqual(v.counts.todo, 1);
  v = w.site('S001', 'check.save', { ym: '2027-02', pid: 'P002', date: '2027-02-17', in: day(v, 'P002', '2027-02-17').in, out: '13:30' });
  assert.strictEqual(day(v, 'P002', '2027-02-17').kind, 'done');
  // “근무일정대로”는 빠진 쪽만 채운다 — 이미 체크한 출근 시각은 바꾸지 않는다
  const inBefore = day(v, 'P002', '2027-02-16').in;
  assert.notStrictEqual(inBefore, '09:00');
  const rowsBefore = w.repo.all('출퇴근원본').length;
  // 출근·퇴근이 다 있는 날은 바뀔 것이 없다고 알려 준다(됐다고 하지 않는다)
  assert.throws(() => w.site('S001', 'check.save', { ym: '2027-02', pid: 'P002', date: '2027-02-16', as: 'schedule' }), /바뀐 것이 없어요/);
  v = w.site('S001', 'home', { ym: '2027-02' });
  assert.strictEqual(day(v, 'P002', '2027-02-16').in, inBefore);
  assert.strictEqual(w.repo.all('출퇴근원본').length, rowsBefore);
  // 3월 2·3일(지난 날)을 한꺼번에 근무일정대로
  v = w.site('S001', 'check.save', { items: [{ pid: 'P001', date: '2027-03-02', as: 'schedule' }, { pid: 'P001', date: '2027-03-03', as: 'schedule' }, { pid: 'P002', date: '2027-03-03', in: '09:10', out: '13:30' }] });
  assert.deepStrictEqual([day(v, 'P001', '2027-03-02').in, day(v, 'P001', '2027-03-02').out], ['09:00', '13:30']);
  const p2 = w.admin('person', { pid: 'P002', ym: '2027-03' }).row.days.find((x) => x.date === '2027-03-03');
  assert.strictEqual(p2.source, '배치기관 체크 · 나중에 넣음');
  assert.match(p2.minuteNote, /지각 10분/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', in: '09:00' }), /지난 날은 퇴근 시각도/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', in: '13:00', out: '09:00' }), /퇴근 시각이 출근 시각보다 늦어야/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', in: '25:00', out: '26:00' }), /09:00 처럼/);
});

test('체크를 고치면 예전 줄은 지워지지 않고 취소 줄이 더해진다', () => {
  const w = world('2027-03-04T10:00:00+09:00');
  w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', as: 'schedule' });
  const before = w.repo.all('출퇴근원본').length;
  const v = w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', in: '09:00', out: '12:30' });
  assert.strictEqual(day(v, 'P001', '2027-03-03').out, '12:30');
  const rows = w.repo.all('출퇴근원본');
  assert.strictEqual(rows.length, before + 2); // 퇴근 취소 한 줄 + 새 퇴근 한 줄(출근은 그대로)
  assert.strictEqual(rows.filter((r) => r['날짜'] === '2027-03-03' && r['참여자ID'] === 'P001' && r['종류'] === '취소').length, 1);
  // 같은 값으로 다시 넣으면 아무 줄도 생기지 않는다(바뀐 것이 없다고 알려 준다)
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', in: '09:00', out: '12:30' }), /바뀐 것이 없어요/);
  assert.strictEqual(w.repo.all('출퇴근원본').length, before + 2);
  // 지우기
  const c = w.site('S001', 'check.clear', { pid: 'P001', date: '2027-03-03' });
  assert.strictEqual(day(c, 'P001', '2027-03-03').kind, 'todo');
  assert.throws(() => w.site('S001', 'check.clear', { pid: 'P001', date: '2027-03-03' }), /지울 체크가 없어요/);
});

test('체크할 수 없는 날: 다른 기관 참여자, 오지 않은 날·시각, 휴일, 근무일 아님, 종이 일지, 너무 지난 날, 확정된 달', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P003', date: '2027-03-02', as: 'schedule' }), /이 기관의 참여자가 아니에요/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', as: 'schedule' }), /아직 오지 않은 날/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-02', as: 'schedule' }), /퇴근은 퇴근한 뒤에/); // 10시에 13:30 퇴근은 아직
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-02', in: '11:00' }), /출근한 뒤에/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-01', as: 'schedule' }), /휴일\(삼일절\)/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-02-27', as: 'schedule' }), /근무일이 아니에요/); // 토요일
  assert.throws(() => w.site('S004', 'check.save', { pid: 'P005', date: '2027-02-26', as: 'schedule' }), /종이 근무상황일지로 확인/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-02-04', as: 'schedule' }), /수행기관이 결근으로 넣은 날/);
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-01-29', as: 'schedule' }), /지난달 1일보다 앞선 날/);
  assert.throws(() => w.site('S001', 'check.save', { items: [] }), /체크할 날을 골라/);
  assert.throws(() => w.site('S001', 'check.save', { items: [{ pid: 'P001', date: '2027-02-26', as: 'schedule' }, { pid: 'P001', date: '2027-02-26', as: 'schedule' }] }), /두 번 들어 있어요/);
  // 2월에 들어가서 보면 1월은 지난달 — 하지만 확정된 달이라 막힌다
  w.at('2027-02-03T15:00:00+09:00');
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-01-29', in: '09:00', out: '12:00' }), /마감을 확정해서 바꿀 수 없어요/);
  assert.throws(() => w.site('S001', 'check.clear', { pid: 'P001', date: '2027-01-29' }), /마감을 확정해서 바꿀 수 없어요/);
});

test('옛 값(앱)이나 빈칸으로 적힌 확인 방식은 배치기관 체크로 본다', () => {
  const w = world('2027-03-04T10:00:00+09:00');
  const row = w.repo.all('참여자').find((p) => p['참여자ID'] === 'P001');
  w.repo.update('참여자', row._row, { '체크방식': '앱' });
  assert.strictEqual(w.admin('people').participants.find((p) => p['참여자ID'] === 'P001')['체크방식'], '배치기관');
  const v = w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', as: 'schedule' });
  assert.strictEqual(day(v, 'P001', '2027-03-03').kind, 'done');
  assert.deepStrictEqual(w.admin('people').methods, ['배치기관', '수기']);
  assert.throws(() => w.admin('person.save', { id: 'P001', fields: { '체크방식': '앱' } }), /출퇴근 확인 방식을 골라/);
});

// ── 근태 알림 → 수행기관 확인 ─────────────────────────────

test('배치기관이 결근을 알리면 수행기관이 반영할 때까지 마감이 막히고, 반영하면 근태 입력이 생긴다', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  assert.throws(() => w.site('S004', 'notice.add', { pid: 'P006', kind: '결근', from: '2027-02-10', to: '2027-02-10', reason: '' }), /사유를 꼭 적어/);
  let v = w.site('S004', 'notice.add', { ym: '2027-02', pid: 'P006', kind: '결근', from: '2027-02-10', to: '2027-02-10', reason: '연락 없이 나오지 않음', files: [Object.assign({ kind: '근태신청서' }, PDF)] });
  assert.deepStrictEqual([v.notices[0].state, v.notices[0].files.length, day(v, 'P006', '2027-02-10').kind], ['제출', 1, 'wait']);
  assert.deepStrictEqual([v.notices[0].files[0].label, v.notices[0].files[0].name, v.notices[0].files[0].state, v.notices[0].files[0].mine], ['근태 신청서', '서류.pdf', '제출', true]);
  // 아직 근태 입력은 없다 — 수행기관 화면에는 처리할 것으로 뜬다
  assert.strictEqual(w.repo.all('근태입력').filter((e) => e['참여자ID'] === 'P006').length, 0);
  assert.deepStrictEqual(w.admin('boot').inbox, { notices: 1, files: 1 });
  let m = w.admin('month', { ym: '2027-02' });
  assert.ok(m.canClose.blockers.some((b) => /배치기관이 알린 근태 1건/.test(b)), m.canClose.blockers.join('|'));
  assert.ok(m.flags.some((f) => f.pid === 'P006' && f.code === 'NO_RECORD'));
  const ib = w.admin('inbox', { ym: '2027-02' });
  const n = ib.notices[0];
  assert.deepStrictEqual([n.name, n.siteName, n.kind, n.state, n.by], ['송민재', '한빛구청', '결근', '제출', '배치기관 한빛구청 최주무']);
  // 반영
  const res = w.admin('notice.approve', { id: n.id });
  const e = w.repo.all('근태입력').find((x) => x['입력ID'] === res.entryId);
  assert.deepStrictEqual([e['종류'], e['시작일'], e['사유'], e['입력자']], ['결근', '2027-02-10', '연락 없이 나오지 않음', '이지원 (staff@example.org)']);
  assert.match(e['근거'], new RegExp('배치기관 알림 ' + n.id + ' · 한빛구청 최주무 · .* · 서류 1건'));
  m = w.admin('month', { ym: '2027-02' });
  assert.ok(!m.flags.some((f) => f.pid === 'P006' && f.code === 'NO_RECORD'));
  assert.ok(!m.canClose.blockers.some((b) => /배치기관이 알린/.test(b)));
  assert.throws(() => w.admin('notice.approve', { id: n.id }), /이미 처리한 알림/);
  v = w.site('S004', 'home', { ym: '2027-02' });
  assert.deepStrictEqual([v.notices[0].state, day(v, 'P006', '2027-02-10').kind, day(v, 'P006', '2027-02-10').text], ['반영', 'leave', '결근']);
  assert.throws(() => w.site('S004', 'notice.cancel', { id: n.id }), /이미 확인한 알림은 취소할 수 없어요/);
});

test('수행기관은 종류를 고쳐서 반영하거나, 까닭을 적어 돌려보낼 수 있다 — 배치기관 화면에 그대로 보인다', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  w.site('S004', 'notice.add', { pid: 'P006', kind: '결근', from: '2027-02-10', to: '2027-02-10', reason: '아파서 못 나옴' });
  let id = w.admin('inbox', { ym: '2027-02' }).notices[0].id;
  assert.throws(() => w.admin('notice.reject', { id }), /돌려보내는 까닭/);
  w.admin('notice.reject', { id, memo: '병가인지 결근인지 본인에게 확인해 주세요' });
  let v = w.site('S004', 'home', { ym: '2027-02' });
  assert.deepStrictEqual([v.notices[0].state, v.notices[0].memo], ['반려', '병가인지 결근인지 본인에게 확인해 주세요']);
  assert.strictEqual(day(v, 'P006', '2027-02-10').kind, 'todo'); // 다시 할 일이 된다
  // 다시 알리고, 수행기관이 병가로 고쳐 반영
  w.site('S004', 'notice.add', { pid: 'P006', kind: '결근', from: '2027-02-10', to: '2027-02-10', reason: '아파서 못 나옴(본인 확인)' });
  id = w.admin('inbox', { ym: '2027-02' }).notices[0].id;
  const res = w.admin('notice.approve', { id, kind: '병가' });
  assert.strictEqual(w.repo.all('근태입력').find((x) => x['입력ID'] === res.entryId)['종류'], '병가');
  assert.match(w.repo.all('근태제출').find((x) => x['제출ID'] === id)['처리메모'], /결근으로 알렸고 병가로 반영/);
});

test('알림과 체크는 서로 겹치지 않는다 — 알린 날은 체크할 수 없고, 체크한 날은 하루 단위로 알릴 수 없다', () => {
  const w = world('2027-03-04T10:00:00+09:00');
  w.site('S001', 'check.save', { pid: 'P001', date: '2027-03-03', as: 'schedule' });
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '연가', from: '2027-03-03', to: '2027-03-03', reason: '개인 사정' }), /출퇴근을 체크한 날이에요/);
  // 지각은 체크한 날에도 알릴 수 있다
  let v = w.site('S001', 'notice.add', { pid: 'P001', kind: '지각', from: '2027-03-03', to: '2027-03-03', minutes: 20, reason: '버스가 늦음' });
  assert.strictEqual(v.notices[0].minutes, 20);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '지각', from: '2027-03-03', to: '2027-03-03', minutes: 10, reason: '또 늦음' }), /이미 알린 날/);
  // 내일 연가를 미리 알린다 → 그날이 와도 체크할 수 없다(알림을 취소해야 한다)
  v = w.site('S001', 'notice.add', { pid: 'P002', kind: '연가', from: '2027-03-05', to: '2027-03-05', reason: '병원 진료' });
  const id = v.notices.find((n) => n.kind === '연가').id;
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P002', kind: '병가', from: '2027-03-05', to: '2027-03-05', reason: '겹침' }), /이미 알린 날/);
  w.at('2027-03-05T14:00:00+09:00');
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P002', date: '2027-03-05', as: 'schedule' }), /연가로 알린 날/);
  v = w.site('S001', 'notice.cancel', { id });
  assert.ok(!v.notices.some((n) => n.id === id));
  assert.strictEqual(day(w.site('S001', 'check.save', { pid: 'P002', date: '2027-03-05', as: 'schedule' }), 'P002', '2027-03-05').kind, 'done');
  // 막히는 알림들
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P003', kind: '연가', from: '2027-03-08', to: '2027-03-08', reason: '남의 참여자' }), /이 기관의 참여자가 아니에요/);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '근무', from: '2027-03-08', to: '2027-03-08', reason: '종류' }), /무슨 일인지 골라/);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '연가', from: '2027-01-29', to: '2027-01-29', reason: '너무 지난 날' }), /지난달 1일보다 앞선 날/);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '연가', from: '2027-06-01', to: '2027-06-01', reason: '너무 먼 날' }), /두 달 넘게 남은 날/);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '연가', from: '2027-03-06', to: '2027-03-07', reason: '주말' }), /근무일이 없어요/);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '결근', from: '2027-02-04', to: '2027-02-04', reason: '이미 넣은 날' }), /이미 결근으로 넣은 날/);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '휴무', from: '2027-03-08', to: '2027-03-08', reason: '복지일자리만' }), /복지일자리/);
});

// ── 서류 ─────────────────────────────

test('받을 서류는 지침대로: 병가는 근태 신청서, 연속 근무일 5일을 넘으면 진단서 등 — 나눠 넣어도 이어서 센다', () => {
  assert.deepStrictEqual(plain(G.Evidence.needs('연가')), ['근태신청서']);
  assert.deepStrictEqual(plain(G.Evidence.needs('결근')), ['근태신청서']);
  assert.deepStrictEqual(plain(G.Evidence.needs('공가')), ['근태신청서', '증빙서류']);
  assert.deepStrictEqual(plain(G.Evidence.needs('특별휴가')), ['근태신청서', '증빙서류']);
  assert.deepStrictEqual(plain(G.Evidence.needs('병가', false)), ['근태신청서']);
  assert.deepStrictEqual(plain(G.Evidence.needs('병가', true)), ['근태신청서', '진단서등']);
  assert.deepStrictEqual(plain(G.Evidence.needs('휴무')), []);
  const weekday = (d) => { const x = G.Dates.dow(d); return x !== 0 && x !== 6; };
  // 월~금 5일: 넘지 않는다
  assert.deepStrictEqual(Object.keys(plain(G.Evidence.longSick([{ from: '2027-03-08', to: '2027-03-12' }], weekday))), []);
  // 월~다음 월 6일(주말은 세지 않고 잇는다)
  assert.strictEqual(Object.keys(plain(G.Evidence.longSick([{ from: '2027-03-08', to: '2027-03-15' }], weekday))).length, 6);
  // 3일 + 3일로 나눠 넣어도 근무일로 이어지면 6일
  assert.strictEqual(Object.keys(plain(G.Evidence.longSick([{ from: '2027-03-10', to: '2027-03-12' }, { from: '2027-03-15', to: '2027-03-17' }], weekday))).length, 6);
  // 중간에 근무한 날이 끼면 끊긴다
  assert.deepStrictEqual(Object.keys(plain(G.Evidence.longSick([{ from: '2027-03-08', to: '2027-03-10' }, { from: '2027-03-12', to: '2027-03-16' }], weekday))), []);

  const w = world('2027-03-22T10:00:00+09:00');
  w.admin('entry.add', { pid: 'P001', kind: '병가', from: '2027-03-08', to: '2027-03-15', reason: '입원' });
  w.admin('entry.add', { pid: 'P002', kind: '병가', from: '2027-03-08', to: '2027-03-09', reason: '감기' });
  w.admin('entry.add', { pid: 'P002', kind: '공가', from: '2027-03-11', to: '2027-03-11', reason: '건강검진' });
  const docs = w.admin('inbox', { ym: '2027-03' }).docs.people;
  const need = (pid, kind) => docs.find((p) => p.pid === pid).items.find((i) => i.kind === kind).need.map((n) => n.kind);
  assert.deepStrictEqual(need('P001', '병가'), ['근태신청서', '진단서등']);
  assert.deepStrictEqual(need('P002', '병가'), ['근태신청서']);
  assert.deepStrictEqual(need('P002', '공가'), ['근태신청서', '증빙서류']);
});

test('배치기관이 서명받은 근무상황일지를 올리고 수행기관이 확인하면 “받음”이 된다 — 열어 본 것도 기록에 남는다', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  // 2월: 정민서(P005)·송민재(P006)는 근무상황일지를 아직 받지 않았다
  assert.match(w.admin('month', { ym: '2027-02' }).canClose.needsConfirm, /2명에게서 아직/);
  let v = w.site('S004', 'file.add', { view: '2027-02', ym: '2027-02', pid: 'P005', kind: '근무상황일지', file: PNG });
  const mine = v.docs.people.find((p) => p.pid === 'P005').worklog;
  assert.deepStrictEqual([mine.state, mine.files[0].state, mine.files[0].name], ['확인 대기', '제출', '사진.png']);
  assert.strictEqual(w.files.map.size, 1);
  const saved = [...w.files.map.values()][0];
  assert.deepStrictEqual([saved.ym, saved.site, saved.mime], ['2027-02', '한빛구청', 'image/png']);
  assert.match(saved.name, /^2027-02 정민서 근무상황일지 서명본 D[0-9a-f]+\.png$/);
  // 시트에는 파일 위치만 있다
  const row = w.repo.all('증빙서류')[0];
  assert.ok(row['파일ID'] && !JSON.stringify(row).includes(seed.PNG));
  // 수행기관: 열어 보고 확인
  const ib = w.admin('inbox', { ym: '2027-02' });
  const f = ib.docs.people.find((p) => p.pid === 'P005').worklog.files[0];
  assert.strictEqual(ib.count.files, 1);
  const got = w.admin('file.get', { id: f.id });
  assert.deepStrictEqual([got.name, got.mime, got.data], ['사진.png', 'image/png', seed.PNG]);
  assert.ok(w.admin('audit', { q: '서류 열람' }).some((r) => r['대상'].includes(f.id) && r['사용자'].includes('이지원')));
  w.admin('file.check', { id: f.id, ok: true });
  assert.match(w.admin('month', { ym: '2027-02' }).canClose.needsConfirm, /1명에게서 아직/);
  assert.strictEqual(w.admin('inbox', { ym: '2027-02' }).docs.people.find((p) => p.pid === 'P005').worklog.state, '받음');
  assert.throws(() => w.admin('file.check', { id: f.id, ok: true }), /이미 처리한 서류/);
  assert.throws(() => w.site('S004', 'file.cancel', { id: f.id }), /이미 확인한 서류는 뺄 수 없어요/);
  // 다른 기관은 이 서류를 볼 수도 뺄 수도 없다
  assert.ok(!JSON.stringify(w.site('S001', 'home', { ym: '2027-02' })).includes(f.id));
  assert.throws(() => w.site('S001', 'file.cancel', { id: f.id }), /서류를 찾을 수 없어요/);
  // 배치기관 화면에는 파일 내용도, 파일을 여는 길도 없다
  assert.ok(!('file.get' in G.SiteService.ACTIONS));
});

test('서류를 돌려보내면 까닭이 배치기관 화면에 보이고, 다시 올릴 수 있다 — 수행기관은 종이로 받은 것도 적을 수 있다', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  w.site('S004', 'file.add', { view: '2027-02', ym: '2027-02', pid: 'P006', kind: '근무상황일지', file: PDF });
  let f = w.admin('inbox', { ym: '2027-02' }).docs.people.find((p) => p.pid === 'P006').worklog.files[0];
  assert.throws(() => w.admin('file.check', { id: f.id, ok: false }), /돌려보내는 까닭/);
  w.admin('file.check', { id: f.id, ok: false, memo: '참여자 서명이 빠졌어요' });
  let v = w.site('S004', 'home', { ym: '2027-02' });
  let wl = v.docs.people.find((p) => p.pid === 'P006').worklog;
  assert.deepStrictEqual([wl.state, wl.files[0].memo], ['돌려보냄', '참여자 서명이 빠졌어요']);
  v = w.site('S004', 'file.add', { view: '2027-02', ym: '2027-02', pid: 'P006', kind: '근무상황일지', file: PDF });
  wl = v.docs.people.find((p) => p.pid === 'P006').worklog;
  assert.strictEqual(wl.state, '확인 대기');
  // 잘못 올린 것은 확인 전에 뺄 수 있다
  const again = wl.files.find((x) => x.state === '제출');
  v = w.site('S004', 'file.cancel', { view: '2027-02', id: again.id });
  assert.strictEqual(v.docs.people.find((p) => p.pid === 'P006').worklog.state, '돌려보냄');
  // 수행기관이 종이로 받은 근태 신청서를 적는다(파일 없음) → 바로 받음
  const item = w.admin('inbox', { ym: '2027-02' }).docs.people.find((p) => p.pid === 'P001').items.find((i) => i.kind === '결근');
  assert.strictEqual(item.state, '없음');
  w.admin('file.add', { ym: '2027-02', pid: 'P001', kind: '근태신청서', link: item.link, paper: true });
  const after = w.admin('inbox', { ym: '2027-02' }).docs.people.find((p) => p.pid === 'P001').items.find((i) => i.kind === '결근');
  assert.deepStrictEqual([after.state, after.files[0].paper], ['받음', true]);
  assert.throws(() => w.admin('file.get', { id: after.files[0].id }), /종이로 받은 서류/);
  assert.throws(() => w.admin('file.add', { ym: '2027-02', pid: 'P001', kind: '근태신청서', link: 'E9999', paper: true }), /붙일 근태를 찾을 수 없어요/);
  // 수행기관이 잘못 받은 서류를 뺀다
  assert.throws(() => w.admin('file.cancel', { id: after.files[0].id }), /빼는 까닭/);
  w.admin('file.cancel', { id: after.files[0].id, memo: '다른 사람 것' });
  assert.strictEqual(w.admin('inbox', { ym: '2027-02' }).docs.people.find((p) => p.pid === 'P001').items.find((i) => i.kind === '결근').state, '없음');
});

test('올릴 수 없는 파일: 형식이 다르거나, 내용이 형식과 다르거나, 너무 크거나, 서류 폴더가 없을 때', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  const add = (file, kind = '기타') => w.site('S001', 'file.add', { ym: '2027-02', pid: 'P001', kind, file });
  assert.throws(() => add({ name: 'a.exe', mime: 'application/x-msdownload', data: seed.PNG }), /사진\(JPG·PNG\)이나 PDF 파일만/);
  assert.throws(() => add({ name: 'a.pdf', mime: 'application/pdf', data: seed.PNG }), /파일 형식이 맞지 않아요/); // PNG 내용을 PDF라고 함
  assert.throws(() => add({ name: 'a.png', mime: 'image/png', data: 'not base64!!' }), /파일을 읽지 못했어요/);
  assert.throws(() => add({ name: 'a.png', mime: 'image/png', data: '' }), /파일을 읽지 못했어요/);
  assert.throws(() => add({ name: 'a.png', mime: 'image/png', data: 'A'.repeat(7 * 1024 * 1024 + 4) }), /너무 커요/);
  assert.throws(() => add(null), /파일을 골라/);
  assert.throws(() => add(PDF, '급여명세'), /무슨 서류인지/);
  assert.throws(() => w.site('S001', 'file.add', { ym: '2027-02', pid: 'P003', kind: '기타', file: PDF }), /이 기관의 참여자가 아니에요/);
  assert.throws(() => w.site('S001', 'file.add', { ym: '2025-01', pid: 'P001', kind: '기타', file: PDF }), /연월을 확인/);
  assert.strictEqual(w.repo.all('증빙서류').length, 0);
  assert.strictEqual(w.files.map.size, 0);
  // 이름의 경로 글자는 빠진다
  add({ name: '../../etc/passwd\u0000.pdf', mime: 'application/pdf', data: seed.PDF });
  assert.strictEqual(w.repo.all('증빙서류')[0]['파일이름'], '.. .. etc passwd.pdf');
  // 서류 폴더가 없으면(설정 전) 줄도 남지 않는다
  const bare = Object.assign(w.base(), { files: undefined });
  assert.throws(() => G.SiteService.handle(bare, 'file.add', { k: w.links.S001.key, pin: w.links.S001.pin, ym: '2027-02', pid: 'P001', kind: '기타', file: PDF }), /서류를 둘 폴더가 아직 준비되지/);
  assert.strictEqual(w.repo.all('증빙서류').length, 1);
  // 알림에 붙인 파일 중 하나가 틀리면 알림도 파일도 남지 않는다
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '연가', from: '2027-03-05', to: '2027-03-05', reason: '개인 사정', files: [Object.assign({ kind: '근태신청서' }, PDF), { kind: '근태신청서', name: 'x.png', mime: 'image/png', data: seed.PDF }] }), /파일 형식이 맞지 않아요/);
  assert.strictEqual(w.repo.all('근태제출').length, 0);
  assert.strictEqual(w.repo.all('증빙서류').length, 1);
});

// ── 월 제출 ─────────────────────────────

test('한 달 체크를 다 해야 제출할 수 있고, 제출한 달은 수행기관이 되돌려야 고칠 수 있다', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  let v = w.site('S001', 'home', { ym: '2027-02' });
  assert.deepStrictEqual(v.canSubmit.reasons, ['체크하지 않은 날이 1일 있어요.']);
  assert.throws(() => w.site('S001', 'month.submit', { ym: '2027-02' }), /체크하지 않은 날이 1일/);
  w.site('S001', 'check.save', { pid: 'P002', date: '2027-02-17', in: day(v, 'P002', '2027-02-17').in, out: '13:30' });
  // 수행기관이 확인 중인 알림이 있으면 기다린다
  w.site('S001', 'notice.add', { pid: 'P002', kind: '조퇴', from: '2027-02-17', to: '2027-02-17', minutes: 30, reason: '병원' });
  assert.throws(() => w.site('S001', 'month.submit', { ym: '2027-02' }), /확인 중인 근태 알림이 1건/);
  w.admin('notice.approve', { id: w.admin('inbox', { ym: '2027-02' }).notices[0].id });
  // 이번 달(3월)은 근무일이 남아 있어 아직 못 낸다
  assert.match(w.site('S001', 'home', { ym: '2027-03' }).canSubmit.reasons[0], /근무일이 아직 \d+일 남아/);
  assert.ok(w.admin('month', { ym: '2027-02' }).canClose.warnings[0].includes('행복동 주민센터'));
  v = w.site('S001', 'month.submit', { ym: '2027-02' });
  assert.deepStrictEqual([v.submitted, v.state.by, v.canSubmit.ok], [true, '행복동 주민센터 김담당', false]);
  assert.ok(!(w.admin('month', { ym: '2027-02' }).canClose.warnings[0] || '').includes('행복동 주민센터'));
  const s = w.admin('inbox', { ym: '2027-02' }).sites.find((x) => x.id === 'S001');
  assert.deepStrictEqual([s.submitted, s.by, s.missing], [true, '배치기관 행복동 주민센터 김담당', 0]);
  // 제출한 달은 고칠 수 없다
  assert.throws(() => w.site('S001', 'check.save', { pid: 'P001', date: '2027-02-26', in: '09:00', out: '12:00' }), /이미 제출했어요/);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '조퇴', from: '2027-02-26', to: '2027-02-26', minutes: 10, reason: '늦게 알림' }), /이미 제출했어요/);
  assert.throws(() => w.site('S001', 'month.submit', { ym: '2027-02' }), /이미 제출했어요/);
  // 서류는 제출한 뒤에도 올릴 수 있다
  w.site('S001', 'file.add', { ym: '2027-02', pid: 'P001', kind: '근무상황일지', file: PDF });
  // 수행기관이 되돌린다(까닭 필요) → 다시 고칠 수 있다
  assert.throws(() => w.admin('month.return', { ym: '2027-02', siteId: 'S001' }), /되돌리는 까닭/);
  w.admin('month.return', { ym: '2027-02', siteId: 'S001', reason: '2월 26일 퇴근 시각 확인 필요' });
  v = w.site('S001', 'home', { ym: '2027-02' });
  assert.deepStrictEqual([v.submitted, v.state.returned.reason], [false, '2월 26일 퇴근 시각 확인 필요']);
  w.site('S001', 'check.save', { pid: 'P001', date: '2027-02-26', in: '09:00', out: '13:30' });
  assert.strictEqual(w.site('S001', 'month.submit', { ym: '2027-02' }).submitted, true);
  assert.strictEqual(w.repo.all('월제출').filter((r) => r['연월'] === '2027-02' && r['배치기관ID'] === 'S001').length, 2); // 줄이 더해진다
  assert.throws(() => w.admin('month.return', { ym: '2027-01', siteId: 'S001', reason: '확정된 달' }), /마감이 확정되어/);
});

test('수행기관이 확정한 달은 배치기관이 어떤 것도 바꾸지 못한다 — 서류는 뒤늦게 올릴 수 있다', () => {
  const w = world('2027-02-03T10:00:00+09:00');
  const v = w.site('S001', 'home', { ym: '2027-01' });
  assert.deepStrictEqual([v.locked, v.canSubmit.reasons[0]], [true, '수행기관이 이미 마감을 확정한 달이에요.']);
  assert.throws(() => w.site('S001', 'month.submit', { ym: '2027-01' }), /이미 마감을 확정한 달/);
  assert.throws(() => w.site('S001', 'notice.add', { pid: 'P001', kind: '조퇴', from: '2027-01-29', to: '2027-01-29', minutes: 10, reason: '늦게 알림' }), /마감을 확정해서 바꿀 수 없어요/);
  const before = JSON.stringify(w.admin('month', { ym: '2027-01' }).pay);
  w.site('S001', 'file.add', { ym: '2027-01', pid: 'P001', kind: '기타', file: PDF });
  assert.strictEqual(JSON.stringify(w.admin('month', { ym: '2027-01' }).pay), before);
  assert.deepStrictEqual(w.admin('month', { ym: '2027-01' }).changedSinceLock, []);
});

// ── 근무상황일지 열기 ─────────────────────────────

test('배치기관은 자기 기관 참여자의 근무상황일지만 열 수 있다 — 10분짜리 표로, 주소에 확인번호 없이', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  const { t } = w.site('S001', 'doc.link', { ym: '2027-02' });
  const html = G.SiteService.doc(w.base(), { k: w.links.S001.key, t, ym: '2027-02' });
  assert.ok(html.includes('김하늘') && html.includes('박서준') && html.includes('서명용'));
  assert.ok(!html.includes('이도윤') && !html.includes('초안'));
  assert.ok(!t.includes(w.links.S001.pin));
  assert.ok(G.SiteService.doc(w.base(), { k: w.links.S001.key, t, ym: '2027-02', pid: 'P002' }).includes('박서준'));
  // 연 것이 변경 기록에 남는다(기관 전체 1번, 한 사람 1번)
  const opened = w.admin('audit', { q: '근무상황일지 열람' });
  assert.strictEqual(opened.length, 2);
  assert.ok(JSON.stringify(opened).includes('P002'));
  assert.throws(() => G.SiteService.doc(w.base(), { k: w.links.S001.key, t, ym: '2027-02', pid: 'P003' }), /이 기관의 참여자가 아니에요/);
  assert.throws(() => G.SiteService.doc(w.base(), { k: w.links.S002.key, t, ym: '2027-02' }), /다시 열어야 해요/); // 다른 기관의 표
  assert.throws(() => G.SiteService.doc(w.base(), { k: w.links.S001.key, t: t.replace(/.$/, (c) => (c === '0' ? '1' : '0')), ym: '2027-02' }), /다시 열어야 해요/);
  w.at('2027-03-02T10:11:00+09:00');
  assert.throws(() => G.SiteService.doc(w.base(), { k: w.links.S001.key, t, ym: '2027-02' }), /다시 열어야 해요/); // 10분이 지남
  // 확정된 달은 확정 사본으로 나오고 '서명용' 표시가 없다
  assert.throws(() => G.SiteService.doc(w.base(), { k: w.links.S001.key, t, ym: '2027-01' }), /다시 열어야 해요/); // 다른 달로 바꿔 쓰기
  const t2 = w.site('S001', 'doc.link', { ym: '2027-01' }).t;
  const jan = G.SiteService.doc(w.base(), { k: w.links.S001.key, t: t2, ym: '2027-01' });
  assert.ok(jan.includes('김하늘') && !jan.includes('이도윤') && !jan.includes('서명용'));
});

test('참여자 등록에 로그인 코드를 만들지 않는다 — 참여자(당사자) 화면은 없다', () => {
  const w = world('2027-03-02T10:00:00+09:00');
  const r = w.admin('person.save', { fields: { '이름': '가상 참여자', '사업유형': '시간제', '참여시작일': '2027-03-08', '배치기관ID': 'S001' } });
  const row = w.repo.all('참여자').find((p) => p['참여자ID'] === r.id);
  assert.strictEqual(row['체크방식'], '배치기관');
  assert.ok(!('로그인코드' in row) && !('비밀번호해시' in row));
  assert.ok(!G.Schema.table('참여자').cols.some((c) => /로그인|비밀번호/.test(c)));
  // 새로 등록한 참여자는 바로 그 배치기관 화면에 나온다(3월 8일부터)
  w.at('2027-03-08T09:01:00+09:00');
  const mine = person(w.site('S001', 'home'), r.id);
  assert.deepStrictEqual([mine.name, mine.noSchedule, mine.days.length], ['가상 참여자', true, 0]); // 근무일정이 없으면 체크할 날도 없다
  assert.throws(() => w.site('S001', 'check.save', { pid: r.id, now: '출근' }), /근무일정이 아직 없어요/);
});
