// Apps Script 환경을 흉내 내어, 수행기관 화면(admin/Code.js)과 배치기관 화면(site/Code.js)이
// 같은 시트·같은 증빙 폴더를 두고 실제처럼 이어지는지 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { FakeSpreadsheet } = require('./fake-sheets');

const ROOT = path.join(__dirname, '..');
const NOW = Date.parse('2027-03-02T10:00:00+09:00');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64');

function world() {
  const ss = FakeSpreadsheet();
  ss.getId = () => 'SHEET1';
  const drive = { files: {}, n: 0 };
  const iter = (list) => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const folder = (name, parent) => ({
    name, kids: {}, files: [],
    getId: () => (parent ? 'FD-' + name : 'EV1'),
    getParents: () => iter(parent ? [parent] : []),
    getFoldersByName(n) { const k = this.kids[n]; let used = false; return { hasNext: () => !!k && !used, next: () => { used = true; return k; } }; },
    createFolder(n) { this.kids[n] = folder(n, this); return this.kids[n]; },
    createFile(b) {
      const id = 'F' + (++drive.n);
      const f = { id, blob: b, folder: this, trashed: false, getId: () => id, getName: () => b.name, getBlob: () => b, getParents: () => iter([this]), setTrashed(v) { this.trashed = v; } };
      drive.files[id] = f; this.files.push(f); return f;
    },
    getSharingAccess: () => drive.access || 'PRIVATE',
    getUrl() { return 'https://drive.example/' + encodeURIComponent(name); }
  });
  const root = folder('증빙');
  const blob = (bytes, type, name) => ({ bytes, type, name, getName() { return this.name; }, setName(n) { this.name = n; return this; }, getAs() { return this; }, getContentType: () => type, getBytes: () => bytes });
  const out = (html) => ({ html, setTitle() { return this; }, addMetaTag() { return this; }, getContent() { return html; } });

  function app(kind, email) {
    const props = { SPREADSHEET_ID: 'SHEET1', EVIDENCE_FOLDER_ID: 'EV1', SITE_URL: 'https://script.google.com/macros/s/SITE/exec' };
    const ctx = vm.createContext({
      console: { error() {}, log() {} },
      PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; } }) },
      SpreadsheetApp: { openById: () => ss, flush() {}, ProtectionType: { SHEET: 'SHEET' } },
      Session: { getActiveUser: () => ({ getEmail: () => email }), getEffectiveUser: () => ({ getEmail: () => 'owner@org.example' }) },
      LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
      Utilities: {
        getUuid: () => crypto.randomUUID(), newBlob: blob,
        DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
        // 실제처럼 -128~127 바이트 배열로 돌려준다
        computeDigest: (alg, text) => Array.from(crypto.createHash('sha256').update(String(text), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
        base64Decode: (s) => Array.from(Buffer.from(s, 'base64')),
        base64Encode: (bytes) => Buffer.from(bytes).toString('base64')
      },
      ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/' + (kind === 'site' ? 'SITE' : 'ADMIN') + '/exec' }) },
      HtmlService: {
        createHtmlOutput: out,
        createHtmlOutputFromFile: (n) => out(fs.readFileSync(path.join(ROOT, 'apps-script', kind, n + '.html'), 'utf8'))
      },
      DriveApp: { Access: { ANYONE: 'ANYONE', ANYONE_WITH_LINK: 'ANYONE_WITH_LINK', PRIVATE: 'PRIVATE' }, getFolderById: () => root, getFileById: (id) => { if (!drive.files[id]) throw new Error('no file'); return drive.files[id]; } }
    });
    vm.runInContext('Date.now = function () { return ' + NOW + '; };', ctx);
    const dir = path.join(ROOT, 'apps-script', 'shared');
    for (const f of fs.readdirSync(dir).sort()) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'apps-script', kind, 'Code.js'), 'utf8'), ctx, { filename: kind + '/Code.js' });
    return { ctx, api: (a, p) => JSON.parse(ctx.api(a, JSON.stringify(p || {}))) };
  }
  return { ss, drive, root, admin: app('admin', 'owner@org.example'), site: app('site', '') };
}
const ok = (r) => { assert.strictEqual(r.ok, true, r.error); return r.data; };
/** 시트 한 장의 모든 값 */
const cells = (w, name) => { const sh = w.ss.getSheetByName(name); return sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues(); };

function prepared() {
  const w = world();
  w.admin.ctx.doGet({ parameter: {} }); // 수행기관 화면을 먼저 한 번 열어 시트를 만든다
  ok(w.admin.api('site.save', { fields: { '이름': '행복동 주민센터', '담당자': '김담당' } }));
  const p = ok(w.admin.api('person.save', { fields: { '이름': '가상 참여자', '사업유형': '시간제', '참여시작일': '2027-01-01', '배치기관ID': 'S001', '주요업무': '안내', '체크방식': '배치기관', '생년월일': '1990-01-01' } }));
  const day = '09:00-13:30 휴게30';
  ok(w.admin.api('schedule.add', { pid: p.id, from: '2027-01-01', days: { '월': day, '화': day, '수': day, '목': day, '금': day } }));
  const link = ok(w.admin.api('site.access', { id: 'S001', mode: 'issue' }));
  return { w, pid: p.id, k: link.key, pin: link.pin };
}

test('배치기관 화면: 링크의 키가 화면에 실리고, 확인번호가 맞아야 들어온다(로그인한 구글 계정 없이)', () => {
  const { w, k, pin } = prepared();
  const page = w.site.ctx.doGet({ parameter: { k: k.toUpperCase() + '<script>' } }).html;
  assert.ok(page.includes('"k":"' + k + '"'));
  assert.ok(page.includes('"base":"https://script.google.com/macros/s/SITE/exec"'));
  assert.ok(!page.includes(pin));
  const bad = w.site.api('enter', { k, pin: pin === '000000' ? '111111' : '000000' });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /확인번호가 맞지 않아요/);
  const v = ok(w.site.api('enter', { k, pin }));
  assert.deepStrictEqual([v.site.name, v.site.person, v.today, v.people.length], ['행복동 주민센터', '김담당', '2027-03-02', 1]);
  // 시트에는 키·확인번호가 그대로 남지 않는다
  const raw = JSON.stringify(cells(w, '배치기관'));
  assert.ok(!raw.includes(k) && !raw.includes('"' + pin + '"'));
  // 이 프로젝트로는 수행기관 일을 부를 수 없다
  for (const a of ['people', 'month', 'person.save', 'site.access', 'file.get', 'boot']) {
    const r = w.site.api(a, { k, pin, ym: '2027-02' });
    assert.strictEqual(r.ok, false, a);
    assert.match(r.error, /알 수 없는 요청/);
  }
  // 키가 틀리면 무엇이 틀렸는지 알려 주지 않는다
  assert.match(w.site.api('enter', { k: 'f'.repeat(40), pin }).error, /링크가 맞지 않거나/);
  assert.match(w.site.api('enter', '{"broken"').error || '', /./);
});

test('배치기관이 체크하고 서류를 올리면 → 증빙 폴더(연월/배치기관)에 파일이 생기고 → 수행기관이 열어 보고 받는다', () => {
  const { w, pid, k, pin } = prepared();
  let v = ok(w.site.api('check.save', { k, pin, ym: '2027-02', pid, date: '2027-02-26', as: 'schedule' }));
  assert.strictEqual(v.people[0].days.find((d) => d.date === '2027-02-26').kind, 'done');
  v = ok(w.site.api('file.add', { k, pin, view: '2027-02', ym: '2027-02', pid, kind: '근무상황일지', link: '', file: { name: '2월 일지.pdf', mime: 'application/pdf', data: PDF } }));
  assert.strictEqual(v.docs.people[0].worklog.state, '확인 대기');
  // 드라이브: 증빙/2027-02/행복동 주민센터/…pdf
  const month = w.root.kids['2027-02'];
  assert.ok(month && month.kids['행복동 주민센터']);
  const file = month.kids['행복동 주민센터'].files[0];
  assert.match(file.getName(), /^2027-02 가상 참여자 근무상황일지 서명본 D[0-9a-f]+\.pdf$/);
  assert.strictEqual(Buffer.from(file.blob.bytes).toString('base64'), PDF);
  // 시트에는 위치만(파일 내용 없음)
  const sheet = JSON.stringify(cells(w, '증빙서류'));
  assert.ok(sheet.includes(file.getId()) && !sheet.includes(PDF.slice(0, 40)));
  // 수행기관: 받은 것이 보이고, 열면 같은 파일이 오고, 확인하면 근무상황일지 받음
  const box = ok(w.admin.api('inbox', { ym: '2027-02' }));
  assert.deepStrictEqual([box.count.files, box.waiting, box.files], [1, 1, true]);
  const id = box.docs.people[0].worklog.files[0].id;
  const got = ok(w.admin.api('file.get', { id }));
  assert.deepStrictEqual([got.mime, got.data], ['application/pdf', PDF]);
  ok(w.admin.api('file.check', { id, ok: true }));
  const m = ok(w.admin.api('month', { ym: '2027-02' }));
  assert.deepStrictEqual([m.people[0].docReceived, m.people[0].docFile], ['받음', true]);
  // 배치기관 화면에는 서류 이름과 상태만(파일 위치·내용 없음)
  v = ok(w.site.api('home', { k, pin, ym: '2027-02' }));
  assert.strictEqual(v.docs.people[0].worklog.state, '받음');
  assert.ok(!JSON.stringify(v).includes(file.getId()));
});

test('배치기관 화면에서 근무상황일지를 연다: 10분짜리 표가 있어야 하고, 표 없이는 열리지 않는다', () => {
  const { w, pid, k, pin } = prepared();
  const t = ok(w.site.api('doc.link', { k, pin, ym: '2027-02' })).t;
  const html = w.site.ctx.doGet({ parameter: { doc: '17-1', k, t, ym: '2027-02', pid } }).html;
  assert.match(html, /가상 참여자/);
  assert.match(html, /서명용/);
  // 표는 그 달 것만 — 다른 달로 바꿔 쓰면 열리지 않고 틀린 횟수에 들어간다
  assert.match(w.site.ctx.doGet({ parameter: { doc: '17-1', k, t, ym: '2027-01', pid } }).html, /열 수 없어요/);
  assert.match(w.site.api('home', { k, pin: pin === '000000' ? '111111' : '000000' }).error, /3번 더 틀리면/);
  assert.match(w.site.ctx.doGet({ parameter: { doc: '17-1', k, t: '0.abc', ym: '2027-02' } }).html, /열 수 없어요/);
  assert.match(w.site.ctx.doGet({ parameter: { doc: '17-1', k, ym: '2027-02' } }).html, /열 수 없어요/);
  // 수행기관 화면이 만드는 링크는 배치기관 화면 주소(SITE_URL)를 쓴다
  assert.ok(w.admin.ctx.doGet({ parameter: {} }).html.includes('"siteUrl":"https://script.google.com/macros/s/SITE/exec"'));
});

test('증빙 폴더가 정해지지 않았으면 서류를 받지 않고 까닭을 알려 준다(체크는 계속 된다)', () => {
  const { w, pid, k, pin } = prepared();
  w.site.ctx.PropertiesService.getScriptProperties().setProperty('EVIDENCE_FOLDER_ID', '');
  const r = w.site.api('file.add', { k, pin, view: '2027-02', ym: '2027-02', pid, kind: '근무상황일지', link: '', file: { name: 'a.pdf', mime: 'application/pdf', data: PDF } });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /EVIDENCE_FOLDER_ID|폴더/);
  assert.strictEqual(cells(w, '증빙서류').length, 1); // 머리글만
  ok(w.site.api('check.save', { k, pin, ym: '2027-02', pid, date: '2027-02-26', as: 'schedule' }));
});

test('배치기관이 확인 전에 뺀 서류는 드라이브 휴지통으로 가고, 시트의 파일ID를 바꿔도 증빙 폴더 밖 파일은 열리지 않는다', () => {
  const { w, pid, k, pin } = prepared();
  const up = (name) => ok(w.site.api('file.add', { k, pin, view: '2027-02', ym: '2027-02', pid, kind: '기타', link: '', file: { name, mime: 'application/pdf', data: PDF } }));
  let v = up('잘못 올림.pdf');
  const first = v.docs.people[0].others[0];
  const driveFile = w.root.kids['2027-02'].kids['행복동 주민센터'].files[0];
  v = ok(w.site.api('file.cancel', { k, pin, view: '2027-02', id: first.id }));
  assert.strictEqual(driveFile.trashed, true);
  // 증빙 폴더 밖의 파일(예: 누가 시트의 파일ID를 다른 문서로 바꿈)
  up('두 번째.pdf');
  const outside = { getId: () => 'OUT1', getName: () => '다른 문서.pdf', getParents: () => ({ hasNext: () => false }), getBlob: () => ({ getContentType: () => 'application/pdf', getBytes: () => [1, 2, 3] }) };
  w.drive.files.OUT1 = outside;
  const sh = w.ss.getSheetByName('증빙서류');
  const col = sh.grid[0].indexOf('파일ID');
  const row = sh.grid.findIndex((r, i) => i > 0 && r[sh.grid[0].indexOf('상태')] === '제출');
  sh.grid[row][col] = 'OUT1';
  const id = sh.grid[row][sh.grid[0].indexOf('서류ID')];
  const r = w.admin.api('file.get', { id });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /증빙 폴더에 있는 파일이 아니라서/);
});

test('증빙 폴더가 링크 공개로 바뀌어 있으면 서류를 올리지 않고 알린다 — 새 파일은 폴더의 공유를 물려받기 때문', () => {
  const { w, pid, k, pin } = prepared();
  const add = () => w.site.api('file.add', { k, pin, view: '2027-02', ym: '2027-02', pid, kind: '근무상황일지', link: '', file: { name: '2월 일지.pdf', mime: 'application/pdf', data: PDF } });
  const count = () => Object.keys(w.drive.files).length;
  const before = count();
  for (const open of ['ANYONE_WITH_LINK', 'ANYONE']) {
    w.drive.access = open;
    const r = add();
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /증빙 폴더가 .*열려 있어/);
  }
  assert.strictEqual(count(), before);
  assert.strictEqual(cells(w, '증빙서류').length, 1, '기록도 남지 않는다');
  w.drive.access = 'PRIVATE';
  ok(add());
  assert.strictEqual(count(), before + 1);
});
