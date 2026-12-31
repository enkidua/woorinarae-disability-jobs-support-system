/**
 * 수행기관 관리 화면 (Apps Script 웹 앱)
 * 배포: 실행 = 나(기관 소유 계정), 액세스 = 기관 도메인 사용자
 * 스크립트 속성: SPREADSHEET_ID(필수), ARCHIVE_FOLDER_ID(마감 보관 폴더, 권장), EVIDENCE_FOLDER_ID(증빙서류 폴더 — 서류를 파일로 받으려면 필요),
 *               SITE_URL(배치기관 화면 웹 앱 주소 — 배치기관에 보낼 링크를 만들 때 쓴다)
 *
 * 계산·문서·검증은 모두 shared 파일(AdminService 등)에 있고 로컬 테스트와 같은 코드다.
 */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var ctx;
  try {
    ctx = makeCtx_();
  } catch (err) {
    return HtmlService.createHtmlOutput(denyPage_(err.message)).setTitle('들어올 수 없어요');
  }
  if (p.doc) {
    var html;
    try {
      html = AdminService.handle(ctx, 'doc', { kind: p.doc, ym: p.ym, pid: p.pid || '' });
    } catch (err2) {
      return HtmlService.createHtmlOutput(denyPage_(err2.message)).setTitle('서식을 만들 수 없어요');
    }
    return HtmlService.createHtmlOutput(html).setTitle('서식 ' + String(p.doc).slice(0, 10) + ' · ' + String(p.ym).slice(0, 7))
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  var page = HtmlService.createHtmlOutputFromFile('Admin').getContent();
  var app = { docBase: ScriptApp.getService().getUrl(), logo: typeof LOGO_DATA_URI === 'string' ? LOGO_DATA_URI : '', brand: Brand,
    personTemplate: typeof PERSON_TEMPLATE_BASE64 === 'string' ? PERSON_TEMPLATE_BASE64 : '',
    siteUrl: String(PropertiesService.getScriptProperties().getProperty('SITE_URL') || '') };
  page = page.replace('/*APP*/{}/*APP*/', JSON.stringify(app).replace(/</g, '\\u003c'));
  return HtmlService.createHtmlOutput(page).setTitle(Brand.name + ' · ' + Brand.system)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 화면에서 google.script.run.api(action, json) 로 부른다. 늘 JSON 문자열을 돌려준다. */
function api(action, payloadJson) {
  try {
    var ctx = makeCtx_();
    var payload = {};
    try { payload = JSON.parse(payloadJson || '{}'); } catch (bad) { throw denied_('요청 형식이 맞지 않아요.'); }
    var data = AdminService.handle(ctx, String(action), payload);
    return JSON.stringify({ ok: true, data: data });
  } catch (e) {
    if (!e.userFacing) console.error((e && e.stack) || e);
    return JSON.stringify({ ok: false, error: (e && e.message) || String(e) });
  }
}

/** 처음 한 번: 편집기에서 실행하면 시트와 열을 만든다(관리 화면 설정에서도 가능). 배포한 계정만 실행할 수 있다. */
function setupSheets() {
  var me = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  var owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  if (!me || me !== owner) throw denied_('이 앱을 배포한 계정만 실행할 수 있어요.');
  var log = Repo.SheetRepo(openSpreadsheet_()).setup();
  console.log(log.length ? log.join('\n') : '바뀐 것 없음');
}

function openSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw denied_('스크립트 속성 SPREADSHEET_ID가 없어요. 배포 안내(README)를 보세요.');
  return SpreadsheetApp.openById(id);
}

function makeCtx_() {
  var ss = openSpreadsheet_();
  var repo = Repo.SheetRepo(ss);
  var email = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!email) throw denied_('기관 구글 계정으로 로그인해야 들어올 수 있어요.');
  var owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  // 시트 구조가 코드보다 옛것이면(처음이거나 열이 늘었으면) 없는 시트·열을 더한다. 들어올 수 있는 사람이 열었을 때만.
  var props = PropertiesService.getScriptProperties();
  var isStale = function () { return props.getProperty('SCHEMA_VERSION') !== String(Schema.VERSION) || !ss.getSheetByName('관리자') || !ss.getSheetByName('마감'); };
  var prepare = function () {
    // 여러 사람이 동시에 처음 열어도 한 번만 실행되게 잠그고, 잠근 뒤에 다시 확인한다
    withLock_(function () { if (isStale()) { repo.setup(); props.setProperty('SCHEMA_VERSION', String(Schema.VERSION)); } });
  };
  var first = !ss.getSheetByName('관리자');
  if (isStale() && email === owner) prepare();
  if (first && email !== owner) throw denied_('아직 준비되지 않았어요. 이 앱을 배포한 기관 계정으로 먼저 한 번 열어 주세요.');
  var user = findUser_(repo, email, owner);
  if (isStale()) prepare();
  return {
    repo: repo,
    now: Date.now(),
    user: user,
    owner: owner,
    lock: withLock_,
    randomId: function () { return Utilities.getUuid().replace(/-/g, '').slice(0, 8); },
    hash: Gas.hash,       // 배치기관 접속 링크·확인번호를 알아보는 값
    files: Gas.files(),   // 증빙 파일(드라이브 EVIDENCE_FOLDER_ID 폴더)
    archive: function (info) { return archiveMonth_(ss, info); }
  };
}

function findUser_(repo, email, owner) {
  var rows = repo.all('관리자');
  var hit = rows.filter(function (r) { return String(r['이메일']).trim().toLowerCase() === email; })[0];
  // 배포한 기관 계정은 늘 관리자로 들어온다(담당자를 등록·관리하는 계정). 관리자 시트에 무엇이 적혀 있어도 막히지 않는다.
  if (email === owner) return { email: email, name: hit ? String(hit['이름'] || '') : '', role: '관리자' };
  if (hit && String(hit['상태']).trim() === '중지') throw denied_('사용이 중지된 계정이에요. 관리자에게 문의하세요.');
  if (hit) return { email: email, name: String(hit['이름'] || ''), role: String(hit['권한']).trim() === '관리자' ? '관리자' : '담당자' };
  throw denied_(email + ' 계정은 관리 화면을 쓸 수 없어요. 관리자에게 등록을 부탁하세요.');
}

function denied_(msg) {
  var e = new Error(msg);
  e.userFacing = true;
  return e;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw denied_('다른 사람이 저장하는 중이에요. 잠시 뒤 다시 눌러 주세요.');
  try {
    var r = fn();
    SpreadsheetApp.flush();
    return r;
  } finally {
    lock.releaseLock();
  }
}

/** 마감 확정 때: 보관 폴더에 서식 PDF, 전산 입력표, 시트 사본을 남긴다. */
function archiveMonth_(ss, info) {
  var folderId = PropertiesService.getScriptProperties().getProperty('ARCHIVE_FOLDER_ID');
  if (!folderId) return { url: '', note: '보관 폴더(스크립트 속성 ARCHIVE_FOLDER_ID)가 설정되지 않아 파일을 남기지 못했어요.' };
  SpreadsheetApp.flush(); // 방금 쓴 확정 줄이 시트 사본에 들어가게
  var root = DriveApp.getFolderById(folderId);
  var folder = root.createFolder(info.ym + ' 마감 v' + info.version);
  info.files.forEach(function (f) {
    var html = f.html.replace(/<div class="bar">[\s\S]*?<\/div>/, '');
    var pdf = Utilities.newBlob(html, 'text/html', f.name + '.html').getAs('application/pdf').setName(f.name + '.pdf');
    folder.createFile(pdf);
  });
  folder.createFile(Utilities.newBlob(info.tsv, 'text/tab-separated-values', info.ym + ' 전산시스템 입력표.tsv'));
  DriveApp.getFileById(ss.getId()).makeCopy(info.ym + ' 마감 v' + info.version + ' 시트 사본', folder);
  return { url: folder.getUrl() };
}

function denyPage_(msg) {
  var esc = String(msg).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#F7F7F2;color:#111;font-family:\'Helvetica Neue\',Arial,\'Apple SD Gothic Neo\',\'Noto Sans KR\',\'Malgun Gothic\',sans-serif;padding:48px 32px">' +
    '<p style="margin:0;font:700 12px ui-monospace,Menlo,monospace;letter-spacing:.08em">' + Brand.name + ' · ' + Brand.system + ' — 수행기관</p>' +
    '<h1 style="margin:28px 0 0;font-size:72px;line-height:.95;letter-spacing:-.06em">들어올 수 없어요</h1>' +
    '<p style="margin:24px 0 0;font-size:18px;max-width:640px;line-height:1.5">' + esc + '</p><p style="margin:32px 0 0;font-size:14px;color:#6C6D70">프로그램 문의: ' + Brand.contact + '</p></body>';
}
