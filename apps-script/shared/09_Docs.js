/**
 * 인쇄·보관용 서식 (A4). 지침 서식 모양을 따른다.
 *  - 서식17-1 근무상황일지  - 서식18 근태 신청서  - 서식20 보수대장  - 서식21 임금명세서  - 전산시스템 입력표
 * 확정 전에는 모든 쪽에 '초안'을 찍는다.
 */
var Docs = (function () {
  function esc(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function won(n) { return Payroll.won(n); }
  function h(n) { return String(Math.round((Number(n) || 0) * 100) / 100); }
  function dot(ymd) { var p = String(ymd || '').split('-'); return Dates.isYmd(ymd) ? p[0] + '. ' + (+p[1]) + '. ' + (+p[2]) + '.' : ''; }
  function birth(ymd) { var p = String(ymd || '').split('-'); return Dates.isYmd(ymd) ? p[0].slice(2) + '.' + p[1] + '.' + p[2] : esc(ymd); }
  function org(month) { return month.org || Schema.orgName(month.settings && month.settings['기관명']); }
  function mm(ym) { return +ym.slice(5, 7); }

  var CSS = [
    '@page{size:A4;margin:14mm 12mm}',
    '*{box-sizing:border-box}',
    "body{margin:0;background:#E9E9E4;color:#000;font-family:'Malgun Gothic','Apple SD Gothic Neo','Noto Sans KR',sans-serif;font-size:10pt;line-height:1.4}",
    '.bar{position:sticky;top:0;z-index:2;display:flex;gap:8px;align-items:center;padding:10px 16px;background:#111;color:#fff;font-size:13px;font-weight:700}',
    '.bar button{height:34px;padding:0 14px;border:0;background:%ACCENT%;color:#111;font:inherit;font-weight:800;cursor:pointer}',
    '.bar span{flex:1}',
    '.sheet{position:relative;width:210mm;min-height:297mm;margin:12px auto;padding:14mm 12mm;background:#fff}',
    '.sheet.land{width:297mm;min-height:210mm}',
    '.tag{font-size:9pt;margin:0 0 4px}',
    'h1{margin:2mm 0 5mm;text-align:center;font-size:17pt;letter-spacing:.08em}',
    'table{width:100%;border-collapse:collapse;table-layout:fixed}',
    'th,td{border:1px solid #000;padding:3px 5px;vertical-align:middle;word-break:keep-all;overflow-wrap:anywhere}',
    'th{background:#F0F0EA;font-weight:700;text-align:center}',
    '.c{text-align:center}.r{text-align:right}.sm{font-size:8.5pt}.mt{margin-top:4mm}',
    '.foot{margin-top:5mm;text-align:right}',
    '.note{font-size:8.5pt;margin:2mm 0 0}',
    '.draft{position:absolute;top:9mm;right:12mm;border:2px solid #C8321F;color:#C8321F;padding:1mm 3mm;font-weight:800;font-size:11pt}',
    '.stag{position:absolute;top:9mm;right:12mm;font-size:8.5pt}',
    '.sign{height:9mm}',
    '@media print{body{background:#fff}.bar{display:none}.sheet{margin:0;padding:0;width:auto;min-height:0;page-break-after:always}.sheet:last-child{page-break-after:auto}}'
  ].join('\n');

  function page(title, sheets, opts) {
    opts = opts || {};
    return '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + esc(title) + '</title><style>' + CSS.replace('%ACCENT%', Brand.accent) + (opts.landscape ? '@page{size:A4 landscape}' : '') + '</style></head><body>' +
      '<div class="bar"><span>' + esc(title) + (opts.draft ? ' · 초안(확정 전)' : '') + (opts.tag ? ' · ' + esc(opts.tag) : '') + '</span><button onclick="window.print()">인쇄 · PDF 저장</button></div>' +
      (sheets.length ? sheets.join('') : '<div class="sheet"><p>해당 자료가 없어요.</p></div>') + '</body></html>';
  }
  function sheet(inner, opts) {
    opts = opts || {};
    return '<section class="sheet' + (opts.landscape ? ' land' : '') + '">' + (opts.draft ? '<div class="draft">초안</div>' : '') + (opts.tag ? '<div class="stag">' + esc(opts.tag) + '</div>' : '') + inner + '</section>';
  }
  function pick(list, pid) { return pid ? list.filter(function (r) { return r.id === pid; }) : list; }

  // ── 서식17-1 근무상황일지 ─────────────────────────────
  // 확정된 달은 확정 때 찍어 둔 날짜별 기록(월보수 시트)으로 만든다. 나중에 원본이 바뀌어도 서명받은 일지와 같다.
  function dayText(d) {
    if (d.status === '근무' || d.status === '근무 중') {
      var t = (d.in || ' : ') + ' - ' + (d.out || ' : ');
      return d.note ? t + ' (' + d.note + ')' : t;
    }
    if (d.status === '유급휴일') return '휴일(' + String(d.source || '').split(' · ')[0] + ')';
    if (d.status === '확인 필요') return '기록 없음 — 확인 필요';
    return d.status;
  }
  /** opts.signing(날짜): 배치기관이 서명받으려고 여는 것 — '초안' 대신 '서명용'과 연 날짜를 찍는다. */
  function worklog(month, pid, opts) {
    opts = opts || {};
    var draft = !month.locked && !opts.signing;
    var tag = opts.signing && !month.locked ? '서명용 · ' + dot(opts.signing) + ' 출력' : '';
    var sheets = pick(MonthClose.payRows(month), pid).map(function (r) {
      var rows = r.days.map(function (d, i) {
        return '<tr><td class="c">' + (i + 1) + '</td><td class="c">' + esc(Dates.label(d.date)) + '</td><td>' + esc(r.job) + '</td><td class="c">' + esc(dayText(d)) +
          '</td><td class="sign"></td><td class="sign"></td></tr>';
      });
      while (rows.length < 20) rows.push('<tr><td class="c">' + (rows.length + 1) + '</td><td></td><td></td><td class="c"> : - : </td><td class="sign"></td><td class="sign"></td></tr>');
      return sheet(
        '<p class="tag">[서식 17-1] ' + esc(org(month)) + '</p>' +
        '<h1>장애인일자리사업 (' + mm(month.ym) + ')월 근무상황일지</h1>' +
        '<table><colgroup><col style="width:16%"><col style="width:22%"><col style="width:14%"><col style="width:18%"><col style="width:10%"><col style="width:20%"></colgroup>' +
        '<tr><th>사업유형</th><td>' + esc(typeLabel(r.type)) + '</td><th>일하는 곳</th><td>' + esc(r.siteName) + '</td><th>이름</th><td>' + esc(r.name) + '</td></tr>' +
        '<tr><th>주로 하는 일</th><td colspan="3">' + esc(r.job) + '</td><th>근무시간</th><td class="sm">' + esc(r.scheduleText || '') + '</td></tr></table>' +
        '<table class="mt"><colgroup><col style="width:7%"><col style="width:14%"><col style="width:23%"><col style="width:26%"><col style="width:13%"><col style="width:17%"></colgroup>' +
        '<tr><th>번호</th><th>일하는 날</th><th>주로 하는 일</th><th>일한 시간</th><th>이름</th><th>배치기관<br>담당자 확인</th></tr>' + rows.join('') + '</table>' +
        '<p class="note">※ 직접 이름을 쓰는 ‘사인’을 하며 쓰기가 어려운 경우 ‘도장’을 사용할 수 있음 · 일한 시간은 배치기관 담당자의 출퇴근 체크와 수행기관의 근태 입력으로 채움</p>' +
        '<p class="foot">수행기관 담당자: &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;(인)</p>',
        { draft: draft, tag: tag });
    });
    return page(month.ym + ' 근무상황일지(서식17-1)', sheets, { draft: draft, tag: tag });
  }
  function typeLabel(t) {
    return { '시간제': '일반형일자리(시간제)', '전일제': '일반형일자리(전일제)', '복지': '복지일자리', '특화형': '특화형일자리' }[t] || t;
  }

  // ── 서식21 임금명세서 ─────────────────────────────
  var FORMULA_TEXT = {
    '전일제': '일반형일자리(전일제)', '시간제': '일반형일자리(시간제)', '복지': '복지일자리', '특화형': '특화형일자리'
  };
  function payslip(month, pid) {
    var rows = MonthClose.payRows(month);
    var draft = !month.locked;
    var sheets = pick(rows, pid).map(function (p) {
      var ded = function (k) { return '<td class="r">' + won(p.deductions[k] || 0) + ' 원</td>'; };
      var formula = p.type === '복지'
        ? '(A) × ' + won(p.hourly) + '원'
        : won(p.monthly) + '원 − {' + won(p.hourly) + '원 × (C+D)}';
      return sheet(
        '<p class="tag">[서식 21] ' + esc(org(month)) + '</p>' +
        '<h1>(' + mm(month.ym) + ')월 임금명세서</h1>' +
        '<table><colgroup><col style="width:16%"><col style="width:34%"><col style="width:16%"><col style="width:34%"></colgroup>' +
        '<tr><th>소속</th><td>' + esc(org(month)) + (p.siteName ? ' · ' + esc(p.siteName) : '') + '</td><th>사업유형</th><td>' + esc(typeLabel(p.type)) + '</td></tr>' +
        '<tr><th>성명</th><td>' + esc(p.name) + '</td><th>생년월일</th><td>' + birth(p.birth) + '</td></tr>' +
        '<tr><th>임금지급일</th><td colspan="3">' + dot(month.payDay) + '</td></tr></table>' +
        '<table class="mt"><colgroup><col style="width:14%"><col style="width:26%"><col style="width:10%"><col style="width:14%"><col style="width:26%"><col style="width:10%"></colgroup>' +
        '<tr><th rowspan="2">근로<br>시간 수</th><td>근로시간 (A)<br><span class="sm">근로시간, 유급휴일, 병가 포함</span></td><td class="r">' + h(p.A) + ' 시간</td>' +
        '<th rowspan="2">미근로<br>시간 수</th><td>미근로시간 (C)<br><span class="sm">결근, 중도종료 등 포함</span></td><td class="r">' + h(p.C) + ' 시간</td></tr>' +
        '<tr><td>주휴시간 (B)</td><td class="r">' + h(p.B) + ' 시간</td><td>미주휴시간 (D)</td><td class="r">' + h(p.D) + ' 시간</td></tr>' +
        '<tr><th colspan="2">총 근로시간 수 (A+B)</th><td class="r">' + h(p.A + p.B) + ' 시간</td><th colspan="2">총 미근로시간 수 (C+D)</th><td class="r">' + h(p.C + p.D) + ' 시간</td></tr></table>' +
        '<p class="note">&lt;임금산식&gt; ' + esc(FORMULA_TEXT[p.type] || p.type) + ': ' + esc(formula) + '</p>' +
        (p.formula ? '<p class="note">이번 달 계산: ' + esc(p.formula) + (p.lines.length ? ' (' + esc(p.lines.map(function (l) { return l.text; }).join(', ')) + ')' : '') + '</p>' : '') +
        '<table class="mt"><colgroup><col style="width:22%"><col style="width:26%"><col style="width:26%"><col style="width:26%"></colgroup>' +
        '<tr><th colspan="2">내역</th><th>금액</th><th>비고</th></tr>' +
        '<tr><th colspan="2">임금 ①</th><td class="r">' + won(p.wage) + ' 원</td><td class="sm">' + esc(p.method) + '</td></tr>' +
        '<tr><th rowspan="5">공제액<br>(개인부담금)<br>②<br><span class="r">' + won(p.deductionTotal) + ' 원</span></th><td>국민연금</td>' + ded('국민연금') + '<td></td></tr>' +
        '<tr><td>건강보험</td>' + ded('건강보험') + '<td></td></tr>' +
        '<tr><td>장기요양보험</td>' + ded('장기요양보험') + '<td></td></tr>' +
        '<tr><td>고용보험</td>' + ded('고용보험') + '<td></td></tr>' +
        '<tr><td>소득세(지방세 포함)</td>' + ded('소득세') + '<td></td></tr>' +
        '<tr><th colspan="2">환급 및 환수 금액</th><td class="r">' + won(p.adjust) + ' 원</td><td></td></tr>' +
        '<tr><th colspan="2">실 수령액 (①−②±환급·환수)</th><td class="r"><b>' + won(p.net) + ' 원</b></td><td></td></tr></table>',
        { draft: draft });
    });
    return page(month.ym + ' 임금명세서(서식21)', sheets, { draft: draft });
  }

  // ── 서식20 보수대장 (연간, 6개월씩) ─────────────────────
  /**
   * @param year 'YYYY'
   * @param months [{ym, locked, rows: payRows}]
   */
  function ledger(year, months, settings) {
    var people = {};
    var order = [];
    var draftMonths = [];
    months.forEach(function (m) {
      if (!m.locked && m.rows.length) draftMonths.push(mm(m.ym));
      m.rows.forEach(function (p) {
        if (!people[p.id]) { people[p.id] = { name: p.name, birth: p.birth, m: {} }; order.push(p.id); }
        people[p.id].m[mm(m.ym)] = { wage: p.wage, ins: p.insurance, net: p.net, tax: p.deductions['소득세'] || 0, adjust: p.adjust || 0, draft: !m.locked };
      });
    });
    var orgName = Schema.orgName(settings && settings['기관명']);
    var sheets = [[1, 6], [7, 12]].map(function (half) {
      var ms = [];
      for (var i = half[0]; i <= half[1]; i++) ms.push(i);
      var any = order.some(function (id) { return ms.some(function (x) { return people[id].m[x]; }); });
      if (!any) return '';
      var head1 = '<tr><th rowspan="2" style="width:4%">연번</th><th rowspan="2" style="width:7%">성명</th><th rowspan="2" style="width:7%">생년월일</th>' +
        ms.map(function (x) { return '<th colspan="3">' + x + '월' + (draftMonths.indexOf(x) >= 0 ? ' (초안)' : '') + '</th>'; }).join('') + '</tr>';
      var head2 = '<tr>' + ms.map(function () { return '<th class="sm">보수<br>월액</th><th class="sm">4대보험<br>공제액</th><th class="sm">실<br>지급액</th>'; }).join('') + '</tr>';
      var tot = {};
      var body = order.map(function (id, n) {
        var p = people[id];
        return '<tr><td class="c">' + (n + 1) + '</td><td class="c">' + esc(p.name) + '</td><td class="c sm">' + birth(p.birth) + '</td>' +
          ms.map(function (x) {
            var v = p.m[x];
            if (!v) return '<td></td><td></td><td></td>';
            tot[x] = tot[x] || { wage: 0, ins: 0, net: 0, tax: 0, adjust: 0 };
            tot[x].wage += v.wage; tot[x].ins += v.ins; tot[x].net += v.net; tot[x].tax += v.tax; tot[x].adjust += v.adjust;
            return '<td class="r sm">' + won(v.wage) + '</td><td class="r sm">' + won(v.ins) + '</td><td class="r sm">' + won(v.net) + '</td>';
          }).join('') + '</tr>';
      }).join('');
      var foot = '<tr><th colspan="3">합계</th>' + ms.map(function (x) {
        var t = tot[x];
        return t ? '<td class="r sm"><b>' + won(t.wage) + '</b></td><td class="r sm"><b>' + won(t.ins) + '</b></td><td class="r sm"><b>' + won(t.net) + '</b></td>' : '<td></td><td></td><td></td>';
      }).join('') + '</tr>';
      // 서식의 세 칸만으로는 실지급액이 맞아떨어지지 않는 달(소득세·환급환수가 있는 달)은 그 금액을 아래에 적는다
      var extra = ms.some(function (x) { return tot[x] && (tot[x].tax || tot[x].adjust); })
        ? '<tr><th colspan="3" class="sm">소득세(지방세 포함) · 환급·환수 합계</th>' + ms.map(function (x) {
          var t = tot[x];
          return '<td colspan="3" class="r sm">' + (t ? '소득세 ' + won(t.tax) + ' · 환급·환수 ' + won(t.adjust) : '') + '</td>';
        }).join('') + '</tr>' : '';
      return sheet('<p class="tag">[서식 20] ' + esc(orgName) + '</p><h1>' + year + '년 보수대장 (' + half[0] + '~' + half[1] + '월)</h1><p class="r sm">(단위: 원)</p>' +
        '<table>' + head1 + head2 + body + foot + extra + '</table>' +
        '<p class="note">※ 실지급액 = 보수월액 − 4대보험 공제액 − 소득세(지방세 포함) ± 환급·환수. 사람별 내역은 임금명세서(서식21)와 같음</p>', { landscape: true, draft: ms.some(function (x) { return draftMonths.indexOf(x) >= 0; }) });
    }).filter(Boolean);
    return page(year + '년 보수대장(서식20)', sheets, { landscape: true, draft: draftMonths.length > 0 });
  }

  // ── 서식18 근태 신청서 (근태 입력과 출퇴근 기록에서 채움, 서명용) ─────
  // 지침: 휴가를 쓰는 참여자와 조퇴·지각·결근한 참여자에게 근태 신청서를 받는다(사후 징구 가능).
  var BOXES = ['연가', '공가', '특별휴가', '병가', '지각', '조퇴', '외출'];
  function leaveForms(month, pid) {
    var sheets = [];
    pick(MonthClose.payRows(month), pid).forEach(function (r) {
      (r.forms || []).forEach(function (f) {
        var other = BOXES.indexOf(f.kind) < 0;
        var box = BOXES.map(function (k) { return (k === f.kind ? '■ ' : '□ ') + k; }).join(' &nbsp; ') + ' &nbsp; ' + (other ? '■ 기타(' + esc(f.kind) + ')' : '□ 기타( )');
        var amount = f.minutes ? f.minutes + '분' : f.days + '일 ' + h(f.hours) + '시간';
        var period = dot(f.from) + ' ~ ' + dot(f.to || f.from) + ' ( ' + amount + ' )';
        sheets.push(sheet(
          '<p class="tag">[서식 18] ' + esc(org(month)) + '</p><h1>근태 신청서</h1>' +
          '<table style="width:46%;margin-left:auto"><tr><th rowspan="2" style="width:22%">결재</th><th>신청인</th><th>담당</th></tr><tr><td class="sign"></td><td class="sign"></td></tr></table>' +
          '<table class="mt"><colgroup><col style="width:18%"><col style="width:32%"><col style="width:18%"><col style="width:32%"></colgroup>' +
          '<tr><th>성명</th><td>' + esc(r.name) + '</td><th>사업유형</th><td>' + esc(typeLabel(r.type)) + '</td></tr>' +
          '<tr><th>종류</th><td colspan="3">' + box + '</td></tr>' +
          '<tr><th>수행기관</th><td>' + esc(org(month)) + '</td><th>비상연락망</th><td></td></tr>' +
          '<tr><th>휴가기간</th><td colspan="3">' + esc(period) + '</td></tr>' +
          '<tr><th>사유</th><td colspan="3" style="height:28mm;vertical-align:top">' + esc(f.reason) +
          (f.auto ? '<span class="sm">(출퇴근 기록으로 확인된 ' + esc(f.kind) + ' — 사유를 적어 주세요)</span>' : '') + '</td></tr></table>' +
          '<p class="mt c">상기와 같은 사유로 휴가를 신청합니다.</p><p class="c">20&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;년 &nbsp;&nbsp;&nbsp;&nbsp;월 &nbsp;&nbsp;&nbsp;&nbsp;일</p>' +
          '<p class="foot">신청인: ' + esc(r.name) + ' &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;(서명 또는 인)</p><p class="mt">' + esc(org(month)) + '장 귀하</p>' +
          '<p class="note">※ 참여자가 서류 작성이 어려울 경우, 수행기관 담당자 지원 하에 작성' + (f.basis ? ' · 근거: ' + esc(f.basis) : '') + '</p>'));
      });
    });
    // 신청서는 확정 전에 받아 서명하는 서류라 종이에는 '초안'을 찍지 않는다(화면 위 띠에만 표시).
    return page(month.ym + ' 근태 신청서(서식18)', sheets, { draft: !month.locked });
  }

  // ── 전산시스템 입력표 ─────────────────────────────
  function systemSheet(month) {
    var t = MonthClose.systemTable(month);
    var draft = !month.locked;
    var body = '<p class="tag">' + esc(org(month)) + '</p><h1>' + month.ym.replace('-', '년 ') + '월 전산시스템 실적·임금 입력표</h1>' +
      '<table><tr>' + t.cols.map(function (c) { return '<th class="sm">' + esc(c) + '</th>'; }).join('') + '</tr>' +
      t.rows.map(function (r) {
        return '<tr>' + r.map(function (v, i) { return '<td class="' + (i >= 4 ? 'r ' : '') + 'sm">' + (typeof v === 'number' ? (i >= 7 ? won(v) : h(v)) : esc(i === 1 ? birth(v) : v)) + '</td>'; }).join('') + '</tr>';
      }).join('') + '</table>' +
      '<p class="note">매월 실적·임금은 다음 달 10일까지 전산시스템에 입력(11일 01시 마감). 입력이 끝나면 앱의 ‘서류 점검’에서 완료로 표시하세요.</p>';
    return page(month.ym + ' 전산시스템 입력표', [sheet(body, { landscape: true, draft: draft })], { landscape: true, draft: draft });
  }

  return { esc: esc, page: page, worklog: worklog, payslip: payslip, ledger: ledger, leaveForms: leaveForms, systemSheet: systemSheet, typeLabel: typeLabel };
})();
