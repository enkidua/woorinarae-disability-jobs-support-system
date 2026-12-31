const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { loadShared, plain } = require('../tools/gas-loader');
const { FakeSpreadsheet } = require('./fake-sheets');
const seed = require('../tools/seed');

const G = loadShared();
G.Brand.org = G.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js

test('시트 준비: 없는 시트와 열만 더하고 지우지 않는다', () => {
  const ss = FakeSpreadsheet();
  const repo = G.Repo.SheetRepo(ss);
  const log = plain(repo.setup());
  assert.ok(log.length >= G.Schema.TABLES.length);
  // 사람이 열 하나를 지우고 다른 열을 붙였을 때
  ss.sheets['설정'].grid[0] = ['키', '값', '내 메모'];
  const log2 = plain(G.Repo.SheetRepo(ss).setup());
  assert.deepStrictEqual(log2, ['설정 시트에 설명 열을 더했어요']);
  assert.deepStrictEqual(ss.sheets['설정'].grid[0], ['키', '값', '내 메모', '설명']);
});

test('글자는 글자로 저장되어 수식이 실행되지 않는다', () => {
  const ss = FakeSpreadsheet();
  const repo = G.Repo.SheetRepo(ss);
  repo.setup();
  repo.append('감사로그', [{ '시각': '2027-02-01 10:00:00', '사용자': 'x', '행동': '=IMPORTXML("http://evil")', '대상': '+1', '내용': '-2' }]);
  const r = plain(repo.all('감사로그'))[0];
  assert.strictEqual(r['행동'], '=IMPORTXML("http://evil")');
  assert.strictEqual(r['대상'], '+1');
  assert.strictEqual(r._row, 2);
});

test('시트 저장소로도 월 마감 흐름이 똑같이 돈다', () => {
  const ss = FakeSpreadsheet();
  const repo = G.Repo.SheetRepo(ss);
  repo.setup();
  const data = seed.build(G);
  Object.keys(data).forEach((k) => repo.append(k, data[k]));
  const ctx = {
    repo, now: Date.parse('2027-03-02T10:00:00+09:00'), user: { email: 'a@example.org', name: '이지원', role: '관리자' },
    lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex')
  };
  const call = (a, p) => plain(G.AdminService.handle(ctx, a, p));
  call('entry.add', { pid: 'P002', from: '2027-02-17', kind: '퇴근시각', time: '13:30', reason: '배치기관 확인' });
  call('entry.add', { pid: 'P006', from: '2027-02-10', kind: '연가', reason: '개인 사정', basis: '근태신청서' });
  call('settle.save', { ym: '2027-02', items: [{ pid: 'P004', values: { '지각처리': '연가', '국민연금': '50,550' } }] });
  call('settle.save', { ym: '2027-02', items: [{ pid: 'P004', values: { '국민연금': '50,560' } }] });
  assert.strictEqual(repo.all('월정산').filter((r) => r['연월'] === '2027-02' && r['참여자ID'] === 'P004').length, 1);
  const res = call('close', { ym: '2027-01' });
  assert.strictEqual(res.version, 1);
  const r2 = call('close', { ym: '2027-02', confirm: true });
  assert.strictEqual(r2.version, 1);
  const feb = call('month', { ym: '2027-02' });
  assert.strictEqual(feb.locked, true);
  assert.strictEqual(feb.pay.find((p) => p.name === '김하늘').wage, 1037900);
  assert.strictEqual(feb.changedSinceLock.length, 0);
});

test('수행기관의 시작 화면과 명단은 필요한 장부 탭만 읽는다', () => {
  const repo = G.Repo.MemoryRepo({});
  const tabs = [];
  const originalAll = repo.all;
  repo.all = (name) => { tabs.push(name); return originalAll(name); };
  const ctx = { repo, now: Date.parse('2027-03-02T10:00:00+09:00'), user: { email: 'staff@example.org', role: '담당자' } };
  G.AdminService.handle(ctx, 'boot', {});
  assert.deepStrictEqual(tabs, ['마감', '설정', '근태제출', '증빙서류', '참여자']);
  tabs.length = 0;
  G.AdminService.handle(ctx, 'people', {});
  assert.deepStrictEqual(tabs, ['참여자', '배치기관', '근무일정', '설정']);
});

test('연속 열 저장을 묶고 사이의 열은 보존한다', () => {
  const ss = FakeSpreadsheet();
  const repo = G.Repo.SheetRepo(ss);
  repo.setup();
  repo.append('감사로그', [{ '시각': '2027-03-02', '행동': '원본' }]);
  const sheet = ss.sheets['감사로그'];
  const getRange = sheet.getRange;
  const widths = [];
  sheet.getRange = (...args) => {
    const range = getRange(...args);
    const setValues = range.setValues;
    range.setValues = (rows) => { widths.push(rows[0].length); return setValues(rows); };
    return range;
  };
  repo.update('감사로그', 2, { '내용': '기록', '대상': 'P001', '사용자': '담당자' });
  assert.deepStrictEqual(widths, [1, 2]);
  assert.equal(repo.all('감사로그')[0]['행동'], '원본');
});
