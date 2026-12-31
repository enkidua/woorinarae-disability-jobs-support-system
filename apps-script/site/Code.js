/**
 * 배치기관 화면 (Apps Script 웹 앱) — 수행기관 화면과 다른 프로젝트로 배포한다.
 * 배포: 실행 = 나(수행기관의 사업 전용 계정), 액세스 = 모든 사용자(로그인 없이)
 *   배치기관 담당자는 기관 구글 계정이 없으므로, 수행기관이 만들어 준 링크(접속 키)와 확인번호로 들어온다.
 * 스크립트 속성: SPREADSHEET_ID(필수, 수행기관 화면과 같은 시트), EVIDENCE_FOLDER_ID(증빙서류 폴더, 수행기관 화면과 같은 폴더)
 *
 * 이 프로젝트는 SiteService 만 부른다. 수행기관 일(AdminService)은 부르지 않고, 불러도 로그인한 사람이 없어 막힌다.
 * 시트·열은 여기서 만들지 않는다 — 수행기관 화면을 먼저 한 번 열어 준비한다.
 */

function ctx_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw Gas.denied('아직 준비되지 않았어요. 수행기관에 알려 주세요.');
  return {
    repo: Repo.SheetRepo(SpreadsheetApp.openById(id)),
    now: Date.now(),
    lock: Gas.lock,
    randomId: Gas.randomId,
    hash: Gas.hash,
    secret: Gas.secret,
    files: Gas.files()
  };
}

/** 링크의 키(16진수 40자)가 아니면 시트를 열거나 잠금을 잡지 않는다 — 아무나 보내는 요청이 장부와 잠금을 붙잡지 못하게. */
function keyLike_(k) { return typeof k === 'string' && /^[0-9a-f]{40}$/.test(k.trim()); }
var BAD_LINK_ = '링크가 맞지 않거나 더 쓸 수 없어요. 수행기관에 연락해 새 링크를 받아 주세요.';

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.doc) {
    try {
      if (!keyLike_(p.k)) throw Gas.denied(BAD_LINK_);
      var html = SiteService.doc(ctx_(), { k: p.k, t: p.t, ym: p.ym, pid: p.pid || '' });
      return HtmlService.createHtmlOutput(html).setTitle('근무상황일지 ' + String(p.ym).slice(0, 7))
        .addMetaTag('viewport', 'width=device-width, initial-scale=1');
    } catch (err) {
      if (!err.userFacing) console.error((err && err.stack) || err);
      return HtmlService.createHtmlOutput(deny_(err.userFacing ? err.message : '지금은 열 수 없어요. 잠시 뒤 다시 해 주세요.')).setTitle('열 수 없어요');
    }
  }
  var page = HtmlService.createHtmlOutputFromFile('Site').getContent();
  var key = String(p.k || '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 40);
  var app = { base: ScriptApp.getService().getUrl(), logo: typeof LOGO_DATA_URI === 'string' ? LOGO_DATA_URI : '', brand: Brand, k: key };
  page = page.replace('/*APP*/{}/*APP*/', JSON.stringify(app).replace(/</g, '\\u003c'));
  return HtmlService.createHtmlOutput(page).setTitle(Brand.name + ' · ' + Brand.system + ' — 배치기관')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 화면에서 google.script.run.api(action, json) 로 부른다. 늘 JSON 문자열을 돌려준다. */
function api(action, payloadJson) {
  try {
    var payload = {};
    try { payload = JSON.parse(payloadJson || '{}'); } catch (bad) { throw Gas.denied('요청 형식이 맞지 않아요.'); }
    if (!payload || typeof payload !== 'object' || !keyLike_(payload.k)) throw Gas.denied(BAD_LINK_);
    return JSON.stringify({ ok: true, data: SiteService.handle(ctx_(), String(action), payload) });
  } catch (e) {
    // 안에서 난 오류의 자세한 내용은 밖으로 내보내지 않는다
    if (!e.userFacing) console.error((e && e.stack) || e);
    return JSON.stringify({ ok: false, error: e && e.userFacing ? e.message : '지금은 처리하지 못했어요. 잠시 뒤 다시 해 주세요.' });
  }
}

function deny_(msg) {
  var esc = String(msg).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;background:#F7F7F2;color:#111;font-family:\'Helvetica Neue\',Arial,\'Apple SD Gothic Neo\',\'Noto Sans KR\',\'Malgun Gothic\',sans-serif;padding:40px 24px">' +
    '<p style="margin:0;font:700 12px ui-monospace,Menlo,monospace;letter-spacing:.08em">' + Brand.name + ' · ' + Brand.system + ' — 배치기관</p>' +
    '<h1 style="margin:24px 0 0;font-size:48px;line-height:1;letter-spacing:-.05em">열 수 없어요</h1>' +
    '<p style="margin:20px 0 0;font-size:17px;max-width:560px;line-height:1.5">' + esc + '</p><p style="margin:32px 0 0;font-size:14px;color:#6C6D70">프로그램 문의: ' + Brand.contact + '</p></body>';
}
