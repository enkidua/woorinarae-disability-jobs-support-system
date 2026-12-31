// Apps Script에 올릴 파일을 build/admin(수행기관 화면)과 build/site(배치기관 화면)에 모은다 (clasp의 rootDir).
//   npm run build  →  cd build/admin && npx @google/clasp push   /   cd build/site && npx @google/clasp push
// 두 화면은 서로 다른 Apps Script 프로젝트다(접근 범위가 다르다). 계산·검사 코드(shared)는 똑같이 들어간다.
// build/*/.clasp.json 같은 다른 파일은 건드리지 않고, 우리가 만드는 파일만 덮어쓴다.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SHARED = path.join(ROOT, 'apps-script', 'shared');
const TARGETS = [
  { name: 'admin', page: 'Admin.html' },
  { name: 'site', page: 'Site.html' }
];
const logo = fs.readFileSync(path.join(ROOT, 'assets', 'logo.webp')).toString('base64');

for (const t of TARGETS) {
  const out = path.join(ROOT, 'build', t.name);
  const src = path.join(ROOT, 'apps-script', t.name);
  fs.mkdirSync(out, { recursive: true });
  // 지난 빌드에서 만든 .js/.html 지우기(appsscript.json 포함 다시 씀)
  for (const f of fs.readdirSync(out)) {
    if (/\.(js|html)$/.test(f) || f === 'appsscript.json') fs.unlinkSync(path.join(out, f));
  }
  const files = [];
  for (const f of fs.readdirSync(SHARED).filter((x) => x.endsWith('.js')).sort()) {
    fs.copyFileSync(path.join(SHARED, f), path.join(out, f));
    files.push(f);
  }
  for (const f of ['Code.js', t.page, 'appsscript.json']) {
    fs.copyFileSync(path.join(src, f), path.join(out, f));
    files.push(f);
  }
  fs.writeFileSync(path.join(out, 'Logo.js'), '// 자동 생성 — tools/build.js\nvar LOGO_DATA_URI = \'data:image/webp;base64,' + logo + '\';\n');
  files.push('Logo.js');
  if (t.name === 'admin') {
    const template = fs.readFileSync(path.join(ROOT, 'outputs', 'participant-import', '참여자-일괄등록-양식.xlsx')).toString('base64');
    fs.writeFileSync(path.join(out, 'PersonTemplate.js'), 'var PERSON_TEMPLATE_BASE64 = ' + JSON.stringify(template) + ';\n');
    files.push('PersonTemplate.js');
  }
  // 화면 파일 안의 자리표시자가 그대로 있는지 확인
  const html = fs.readFileSync(path.join(out, t.page), 'utf8');
  if (!html.includes('/*APP*/{}/*APP*/')) throw new Error(t.page + ' 에 /*APP*/ 자리표시자가 없습니다.');
  console.log('build/' + t.name + ' 에 ' + files.length + '개 파일:\n  ' + files.join('\n  '));
}
