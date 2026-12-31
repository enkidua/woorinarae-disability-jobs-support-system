// 버전별 이름·로고·문의처(shared/00_Brand.js)가 두 화면과 서식에 제대로 들어가는지 확인한다.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadShared } = require('../tools/gas-loader');
const seed = require('../tools/seed');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function world(G) {
  const repo = G.Repo.MemoryRepo(seed.build(G));
  const call = (a, p) => G.AdminService.handle({
    repo, now: Date.parse('2027-02-03T09:30:00+09:00'), user: { email: 'staff@example.org', name: '이지원', role: '관리자' },
    lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex')
  }, a, p || {});
  return { repo, call };
}

test('두 화면 맨 아래에 문의 메일 자리가 있고, 서버가 버전 정보를 넘긴다', () => {
  const { Brand } = loadShared();
  assert.match(Brand.contact, /^[^@\s]+@[^@\s]+$/);
  for (const [dir, file] of [['admin', 'Admin.html'], ['site', 'Site.html']]) {
    const html = read('apps-script', dir, file);
    assert.match(html, /<footer>[\s\S]*id="contact"[\s\S]*<\/footer>/, file);
    assert.match(html, /brandApply\('/, file);
    const code = read('apps-script', dir, 'Code.js');
    assert.match(code, /brand: Brand/, dir);
    assert.strictEqual((code.match(/Brand\.contact/g) || []).length, 1, dir + ' 들어올 수 없어요 화면에도 문의처가 있다');
  }
});

test('공용 파일은 이름 설정(00_Brand)이 맨 나중에 불러와져도 서식을 만든다', () => {
  const vm = require('vm');
  const dir = path.join(ROOT, 'apps-script', 'shared');
  const ctx = vm.createContext({ console });
  const files = fs.readdirSync(dir).sort();
  for (const f of files.filter((x) => x !== '00_Brand.js').concat('00_Brand.js')) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f });
  const doc = world(ctx).call('doc', { kind: '21', ym: '2027-01' });
  assert.ok(doc.includes('background:' + ctx.Brand.accent) && !doc.includes('%ACCENT%'));
});

test('이름이 화면 코드에 박혀 있지 않다 — 00_Brand.js 만 바꾸면 된다', () => {
  const { Brand } = loadShared();
  for (const p of [['admin', 'Admin.html'], ['admin', 'Code.js'], ['site', 'Site.html'], ['site', 'Code.js']]) {
    const text = read('apps-script', ...p);
    assert.ok(!text.includes(Brand.home), p.join('/'));
    if (Brand.org) assert.ok(!text.includes(Brand.org), p.join('/'));
  }
});

test('기본 기관명이 없는 버전은 기관명을 넣기 전에는 확정할 수 없다', () => {
  const G = loadShared();
  Object.assign(G.Brand, { org: '', oldOrgs: [] });
  const w = world(G);
  const row = w.repo.all('설정').find((r) => r['키'] === '기관명');
  w.repo.update('설정', row._row, { '값': '' });
  assert.strictEqual(w.call('settings').items.find((x) => x.key === '기관명').value, '');
  const can = w.call('month', { ym: '2027-01' }).canClose;
  assert.strictEqual(can.ok, false);
  assert.ok(can.blockers.some((x) => /기관명이 비어 있어요/.test(x)), can.blockers.join(' / '));
  assert.throws(() => w.call('close', { ym: '2027-01' }), /기관명이 비어 있어요/);
  w.call('setting.save', { key: '기관명', value: '○○장애인복지관' });
  assert.strictEqual(w.call('month', { ym: '2027-01' }).canClose.ok, true);
  assert.ok(w.call('doc', { kind: '21', ym: '2027-01' }).includes('○○장애인복지관'));
});
