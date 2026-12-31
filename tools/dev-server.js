// 로컬 확인용 서버. 실제 배포 코드(apps-script/shared)를 그대로 불러와 메모리 저장소로 돌린다.
//   npm run dev  → 수행기관 화면 http://localhost:8787   배치기관 화면 http://localhost:8787/site?k=…(콘솔에 찍힌 링크)
//   DEV_TODAY=2027-03-02 (기본) · DEV_ROLE=관리자|담당자
// 배치기관 링크의 키와 확인번호는 서버를 켤 때마다 새로 만들어 콘솔에만 보여 준다(파일에 남기지 않는다).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadShared } = require('./gas-loader');
const seed = require('./seed');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 8787);
const TODAY = process.env.DEV_TODAY || '2027-03-02';
const G = loadShared();
const { repo } = seed.makeRepo(G);
const ARCHIVE = path.join(ROOT, '.dev-archive');
const files = seed.memoryFiles(); // 증빙 파일은 메모리에만 둔다(서버를 끄면 사라진다)

function now() {
  // 날짜는 DEV_TODAY, 시각은 지금 서울 시각
  const k = G.Dates.kst(Date.now());
  return Date.parse(TODAY + 'T' + k.seconds + '+09:00');
}
function base(at) {
  return { repo, now: at || now(), lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex'), hash: seed.sha256, secret: () => 'local-secret-0123456789abcdef0123456789abcdef', files };
}
/** 수행기관 화면용: 로그인한 담당자가 있다 */
function ctx(at) {
  return Object.assign(base(at), {
    user: { email: 'staff@example.org', name: '이지원', role: process.env.DEV_ROLE || '관리자' },
    owner: 'owner@example.org',
    archive: (info) => {
      const dir = path.join(ARCHIVE, info.ym + '-v' + info.version);
      fs.mkdirSync(dir, { recursive: true });
      info.files.forEach((f) => fs.writeFileSync(path.join(dir, f.name.replace(/[\\/:*?"<>|]/g, '_') + '.html'), f.html));
      fs.writeFileSync(path.join(dir, info.ym + ' 전산입력.tsv'), info.tsv);
      return { url: '', note: '로컬 개발 서버라 구글 드라이브가 아닌 .dev-archive 폴더에 저장했어요.' };
    }
  });
}
/** 배치기관 화면용: 로그인한 사람이 없다(링크의 키와 확인번호로 안다) */
function siteCtx() { return base(); }

const links = seed.demo(G, repo, (at, site) => (site ? base(Date.parse(at)) : ctx(Date.parse(at))));

const logo = 'data:image/webp;base64,' + fs.readFileSync(path.join(ROOT, 'assets', 'logo.webp')).toString('base64');
function page(dir, file, app) {
  if (dir === 'admin') {
    app.personTemplate = fs.readFileSync(path.join(ROOT, 'outputs', 'participant-import', '참여자-일괄등록-양식.xlsx')).toString('base64');
  }
  const html = fs.readFileSync(path.join(ROOT, 'apps-script', dir, file), 'utf8');
  return html.replace('/*APP*/{}/*APP*/', JSON.stringify(Object.assign({ logo, brand: G.Brand, dev: true }, app)).replace(/</g, '\\u003c'));
}
function send(res, code, type, body) { res.writeHead(code, { 'content-type': type + '; charset=utf-8' }); res.end(body); }
function readJson(req, max, done) {
  let body = '';
  let over = false;
  req.setEncoding('utf8'); // 조각 경계에서 한글이 깨지지 않게
  req.on('data', (c) => { if (over) return; body += c; if (body.length > max) { over = true; body = ''; } });
  req.on('end', () => {
    if (over) return done(new Error('요청이 너무 커요.'));
    try { done(null, JSON.parse(body || '{}')); } catch (e) { done(new Error('요청 형식이 맞지 않아요.')); }
  });
}
function answer(res, fn, quiet) {
  let out;
  try {
    out = { ok: true, data: JSON.parse(JSON.stringify(fn())) };
  } catch (e) {
    if (!e.userFacing) console.error(e);
    out = { ok: false, error: e.userFacing || !quiet ? e.message : '지금은 처리하지 못했어요. 잠시 뒤 다시 해 주세요.' };
  }
  send(res, 200, 'application/json', JSON.stringify(out));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/') {
      return send(res, 200, 'text/html', page('admin', 'Admin.html', { docBase: 'doc', siteUrl: 'http://localhost:' + PORT + '/site' }));
    }
    if (req.method === 'GET' && url.pathname === '/doc') {
      const html = G.AdminService.handle(ctx(), 'doc', { kind: url.searchParams.get('doc'), ym: url.searchParams.get('ym'), pid: url.searchParams.get('pid') || '' });
      return send(res, 200, 'text/html', html);
    }
    if (req.method === 'POST' && url.pathname === '/api') {
      return readJson(req, 12e6, (err, body) => {
        if (err) return send(res, 200, 'application/json', JSON.stringify({ ok: false, error: err.message }));
        answer(res, () => G.AdminService.handle(ctx(), body.action, body.payload));
      });
    }
    // ── 배치기관 화면 ──
    if (req.method === 'GET' && url.pathname === '/site') {
      if (url.searchParams.get('doc')) {
        try {
          return send(res, 200, 'text/html', G.SiteService.doc(siteCtx(), { k: url.searchParams.get('k'), t: url.searchParams.get('t'), ym: url.searchParams.get('ym'), pid: url.searchParams.get('pid') || '' }));
        } catch (e) {
          if (!e.userFacing) console.error(e);
          return send(res, 200, 'text/html', '<!doctype html><meta charset="utf-8"><p style="font:17px sans-serif;padding:32px">' + (e.userFacing ? e.message : '지금은 열 수 없어요.') + '</p>');
        }
      }
      const key = String(url.searchParams.get('k') || '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 40);
      return send(res, 200, 'text/html', page('site', 'Site.html', { base: 'site', k: key }));
    }
    if (req.method === 'POST' && url.pathname === '/site-api') {
      return readJson(req, 40e6, (err, body) => {
        if (err) return send(res, 200, 'application/json', JSON.stringify({ ok: false, error: err.message }));
        answer(res, () => G.SiteService.handle(siteCtx(), body.action, body.payload), true);
      });
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error(e);
    send(res, 500, 'text/plain', e.message);
  }
});
server.listen(PORT, "localhost", () => {
  console.log('수행기관 화면: http://localhost:' + PORT + '  (오늘=' + TODAY + ')');
  console.log('배치기관 화면(예시 링크 · 확인번호) — 서버를 켤 때마다 새로 만들어요:');
  for (const s of repo.all('배치기관')) {
    const l = links[s['배치기관ID']];
    console.log('  ' + s['이름'] + '  http://localhost:' + PORT + '/site?k=' + l.key + '  확인번호 ' + l.pin);
  }
});
