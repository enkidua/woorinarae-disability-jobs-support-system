// Apps Script 환경을 흉내 내어 Code.js(doGet·api)가 실제처럼 도는지 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { FakeSpreadsheet } = require('./fake-sheets');

const ROOT = path.join(__dirname, '..');

function gas({ email, owner = 'owner@org.example', archive = true }) {
  const ss = FakeSpreadsheet();
  ss.getId = () => 'SHEET1';
  const made = [];
  const props = { SPREADSHEET_ID: 'SHEET1' };
  if (archive) props.ARCHIVE_FOLDER_ID = 'F1';
  const folder = (name) => ({
    name, files: [],
    createFolder(n) { const f = folder(n); made.push(f); return f; },
    createFile(b) { this.files.push(b.getName ? b.getName() : b.name); return b; },
    getUrl() { return 'https://drive.example/' + encodeURIComponent(name); }
  });
  const blob = (content, type, name) => ({ content, type, name, getName() { return this.name; }, setName(n) { this.name = n; return this; }, getAs(t) { return blob(content, t, name); } });
  const out = (html) => ({ html, setTitle() { return this; }, addMetaTag() { return this; }, getContent() { return html; } });
  const ctx = vm.createContext({
    console,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
    SpreadsheetApp: { openById: () => ss, flush() {}, ProtectionType: { SHEET: 'SHEET' } },
    Session: { getActiveUser: () => ({ getEmail: () => email }), getEffectiveUser: () => ({ getEmail: () => owner }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: { getUuid: () => crypto.randomUUID(), newBlob: blob },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/a/macros/org/s/XYZ/exec' }) },
    HtmlService: {
      createHtmlOutput: out,
      createHtmlOutputFromFile: (n) => out(fs.readFileSync(path.join(ROOT, 'apps-script', 'admin', n + '.html'), 'utf8'))
    },
    DriveApp: { getFolderById: () => folder('root'), getFileById: () => ({ makeCopy(n, f) { f.files.push(n); } }) }
  });
  const dir = path.join(ROOT, 'apps-script', 'shared');
  for (const f of fs.readdirSync(dir).sort()) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
  ctx.Brand.org = ctx.Brand.org || '가상수행기관'; // 기관명을 넣은 기관으로 시험한다. 비어 있을 때 막는 것은 brand.test.js
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'apps-script', 'admin', 'Code.js'), 'utf8'), ctx, { filename: 'Code.js' });
  const api = (a, p) => JSON.parse(ctx.api(a, JSON.stringify(p || {})));
  return { ctx, ss, api, made };
}

test('처음 들어온 배포 계정: 시트를 만들고 관리자로 들어온다', () => {
  const g = gas({ email: 'owner@org.example' });
  const page = g.ctx.doGet({ parameter: {} }).html;
  assert.match(page, /"docBase":"https:\/\/script.google.com/);
  assert.ok(g.ss.getSheetByName('출퇴근원본'));
  const r = g.api('boot');
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.data.user.role, '관리자');
});

test('등록되지 않은 계정은 막는다', () => {
  const g = gas({ email: 'owner@org.example' });
  assert.strictEqual(g.api('admin.save', { email: 'staff@org.example', name: '이지원', role: '담당자', state: '사용' }).ok, true);
  // 담당자를 먼저 등록해도 배포 계정은 계속 관리자다
  assert.strictEqual(g.api('boot').data.user.role, '관리자');
  g.ctx.Session.getActiveUser = () => ({ getEmail: () => 'stranger@org.example' });
  const r = g.api('boot');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /쓸 수 없어요/);
  assert.match(g.ctx.doGet({ parameter: {} }).html, /들어올 수 없어요/);
  g.ctx.Session.getActiveUser = () => ({ getEmail: () => 'staff@org.example' });
  const r2 = g.api('boot');
  assert.strictEqual(r2.data.user.role, '담당자');
  assert.strictEqual(g.api('setting.save', { key: '정원', value: '40' }).ok, false);
});

test('참여자 등록 → 근무일정 → 입력 → 확정하면 보관 폴더에 PDF·시트 사본이 남는다', () => {
  const g = gas({ email: 'owner@org.example' });
  const ok = (r) => { assert.strictEqual(r.ok, true, r.error); return r.data; };
  ok(g.api('site.save', { fields: { '이름': '행복동 주민센터' } }));
  const p = ok(g.api('person.save', { fields: { '이름': '김하늘', '사업유형': '시간제', '참여시작일': '2026-01-01', '배치기관ID': 'S001', '주요업무': '안내', '체크방식': '수기', '생년월일': '1985-04-12' } }));
  ok(g.api('schedule.add', { pid: p.id, from: '2026-01-01', days: { '월': '09:00-13:30 휴게30', '화': '09:00-13:30 휴게30', '수': '09:00-13:30 휴게30', '목': '09:00-13:30 휴게30', '금': '09:00-13:30 휴게30' } }));
  ok(g.api('holiday.add', { items: [{ date: '2026-12-25', name: '성탄절' }] }));
  ok(g.api('entry.add', { pid: p.id, from: '2026-11-04', kind: '결근', reason: '무단 결근' }));
  ok(g.api('settle.save', { ym: '2026-11', items: [{ pid: p.id, values: { '근무상황일지수령': '받음', '국민연금': '48000' } }] }));
  const m = ok(g.api('month', { ym: '2026-11' }));
  // 2026 시간제 1,078,440 − 4h 결근 41,280 − 주휴 41,280
  assert.strictEqual(m.pay[0].wage, 1078440 - 41280 * 2);
  const c = ok(g.api('close', { ym: '2026-11' }));
  assert.match(c.archived.url, /2026-11/);
  const f = g.made[0];
  assert.deepStrictEqual(f.files.filter((n) => n.endsWith('.pdf')).length, 5); // 보수대장·임금명세서·근무상황일지·근태 신청서·전산 입력표
  assert.ok(f.files.some((n) => n.includes('시트 사본')));
  const doc = g.ctx.doGet({ parameter: { doc: '21', ym: '2026-11', pid: p.id } }).html;
  assert.match(doc, /임금명세서/);
  assert.match(doc, /995,880 원/);
});

test('배포 계정은 관리자 시트에 중지로 적혀 있어도 막히지 않고, 화면에서 중지시킬 수도 없다', () => {
  const g = gas({ email: 'owner@org.example' });
  assert.strictEqual(g.api('admin.save', { email: 'boss@org.example', name: '관리자2', role: '관리자', state: '사용' }).ok, true);
  g.ctx.Session.getActiveUser = () => ({ getEmail: () => 'boss@org.example' });
  const r = g.api('admin.save', { email: 'owner@org.example', name: '', role: '담당자', state: '중지' });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /배포한 기관 계정/);
  // 누가 시트에서 직접 중지로 적어도 배포 계정은 들어온다
  const sh = g.ss.getSheetByName('관리자');
  sh.grid.push(['owner@org.example', '', '담당자', '중지']);
  g.ctx.Session.getActiveUser = () => ({ getEmail: () => 'owner@org.example' });
  assert.strictEqual(g.api('boot').data.user.role, '관리자');
});

test('시트 준비 함수는 배포 계정만 실행할 수 있다', () => {
  const g = gas({ email: 'owner@org.example' });
  g.ctx.setupSheets();
  g.ctx.Session.getActiveUser = () => ({ getEmail: () => 'stranger@org.example' });
  assert.throws(() => g.ctx.setupSheets(), /배포한 계정만/);
});

test('보관 폴더가 없으면 확정은 되지만 저장되지 않았다고 알리고, 나중에 다시 보관할 수 있다', () => {
  const g = gas({ email: 'owner@org.example', archive: false });
  const ok = (r) => { assert.strictEqual(r.ok, true, r.error); return r.data; };
  ok(g.api('site.save', { fields: { '이름': '행복동 주민센터' } }));
  const p = ok(g.api('person.save', { fields: { '이름': '김하늘', '사업유형': '시간제', '참여시작일': '2026-01-01', '체크방식': '수기' } }));
  const d = '09:00-13:30 휴게30';
  ok(g.api('schedule.add', { pid: p.id, from: '2026-01-01', days: { '월': d, '화': d, '수': d, '목': d, '금': d } }));
  const c = ok(g.api('close', { ym: '2026-10', confirm: true }));
  assert.match(c.archiveError, /보관 폴더/);
  assert.strictEqual(ok(g.api('month', { ym: '2026-10' })).close['보관폴더'], '');
  assert.strictEqual(g.api('archive', { ym: '2026-10' }).ok, false);
});

test('사람이 시트에 직접 적은 날짜·시각도 읽는다', () => {
  const g = gas({ email: 'owner@org.example' });
  g.api('boot');
  const vm = require('vm');
  const out = vm.runInContext(`(function () {
    var sh = { getLastRow: function () { return 2; }, getLastColumn: function () { return 3; },
      getRange: function () { return {
        getValues: function () { return [[new Date(Date.UTC(2027, 1, 3) - 9 * 3600000), new Date(1899, 11, 30, 9, 5), 42]]; },
        getDisplayValues: function () { return [['2027. 2. 3', '오전 9:05:00', '42']]; } }; } };
    var first = true;
    var ss = { getSheetByName: function () { return { getLastRow: sh.getLastRow, getLastColumn: sh.getLastColumn,
      getRange: function (r) { if (r === 1) return { getValues: function () { return [['날짜', '이름', '종류']]; } }; return sh.getRange(); } }; } };
    return Repo.SheetRepo(ss).all('휴일');
  })()`, g.ctx);
  assert.strictEqual(out[0]['날짜'], '2027-02-03');
  assert.strictEqual(out[0]['이름'], '09:05');
});

test('코드가 바뀌어 열이 늘면 다음에 열 때 시트에 더해진다', () => {
  const g = gas({ email: 'owner@org.example' });
  g.api('boot');
  const sh = g.ss.getSheetByName('마감');
  const col = sh.grid[0].indexOf('임금지급일');
  assert.ok(col >= 0);
  sh.grid[0].splice(col, 1);               // 예전 구조의 시트라고 치고
  g.ctx.PropertiesService.getScriptProperties().setProperty('SCHEMA_VERSION', '1');
  g.api('boot');
  assert.ok(g.ss.getSheetByName('마감').grid[0].indexOf('임금지급일') >= 0);
});

test('시트가 숫자를 글자로 돌려줘도(일반 텍스트 서식) 확정본 봉인과 대조가 어긋나지 않는다', () => {
  const g = gas({ email: 'owner@org.example' });
  // 일반 텍스트 서식의 시트는 숫자를 써도 글자로 저장한다
  const insert = g.ss.insertSheet;
  g.ss.insertSheet = (n) => {
    const sh = insert(n);
    const getRange = sh.getRange;
    sh.getRange = (...a) => {
      const r = getRange(...a);
      const set = r.setValues;
      r.setValues = (v) => set(v.map((row) => row.map((x) => (typeof x === 'number' ? String(x) : x))));
      return r;
    };
    return sh;
  };
  const ok = (r) => { assert.strictEqual(r.ok, true, r.error); return r.data; };
  ok(g.api('site.save', { fields: { '이름': '행복동 주민센터' } }));
  const p = ok(g.api('person.save', { fields: { '이름': '김하늘', '사업유형': '시간제', '참여시작일': '2026-01-01', '배치기관ID': 'S001', '체크방식': '수기', '생년월일': '1985-04-12' } }));
  const d = '09:00-13:30 휴게30';
  ok(g.api('schedule.add', { pid: p.id, from: '2026-01-01', days: { '월': d, '화': d, '수': d, '목': d, '금': d } }));
  ok(g.api('entry.add', { pid: p.id, from: '2026-11-04', kind: '결근', reason: '무단 결근' }));
  ok(g.api('settle.save', { ym: '2026-11', items: [{ pid: p.id, values: { '근무상황일지수령': '받음', '국민연금': '48000' } }] }));
  const seen = ok(g.api('month', { ym: '2026-11' }));
  ok(g.api('close', { ym: '2026-11', stamp: seen.stamp }));
  assert.strictEqual(typeof g.ss.getSheetByName('월보수').grid[1][14], 'string'); // 임금이 글자로 들어 있다
  const m = ok(g.api('month', { ym: '2026-11' }));
  assert.strictEqual(m.locked, true);
  assert.deepStrictEqual(m.changedSinceLock, []);
  assert.strictEqual(m.totals.wage, 1078440 - 41280 * 2);
  // 시트에서 임금 칸을 고치면 알아챈다
  g.ss.getSheetByName('월보수').grid[1][14] = '1078440';
  const t = ok(g.api('month', { ym: '2026-11' }));
  assert.ok(t.changedSinceLock.some((c) => /확정 사본\(월보수·마감 시트\)/.test(c.what.join(' '))));
});

test('준비 전에 배포 계정이 아닌 사람이 열면 안내만 하고 아무것도 만들지 않는다', () => {
  const g = gas({ email: 'staff@org.example' });
  const r = g.api('boot');
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /배포한 기관 계정으로 먼저/);
  assert.deepStrictEqual(Object.keys(g.ss.sheets), []);
});
