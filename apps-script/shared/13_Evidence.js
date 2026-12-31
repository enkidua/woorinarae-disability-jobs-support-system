/**
 * 증빙서류(근무상황일지 서명본, 근태 신청서, 진단서 등).
 *
 * - 파일은 구글 드라이브의 증빙 폴더에 두고, '증빙서류' 시트에는 어디에 있는지만 적는다(내용·병명은 적지 않는다).
 * - 받을 서류는 지침대로 정한다.
 *     매달: 서명된 근무상황일지(서식 17-1)
 *     연가·지각·조퇴·외출·결근: 근태 신청서(서식 18)
 *     공가·특별휴가: 근태 신청서 + 증빙서류
 *     병가: 근태 신청서. 연속해서 근무일 5일을 넘으면 진단서·소견서 등
 * - 배치기관이 올리면 '제출', 수행기관이 열어 보고 '확인' 또는 '반려'. 잘못 올린 것은 '취소'(줄은 남는다).
 */
var Evidence = (function () {
  var KINDS = ['근무상황일지', '근태신청서', '진단서등', '증빙서류', '기타'];
  var LABEL = { '근무상황일지': '근무상황일지 서명본', '근태신청서': '근태 신청서', '진단서등': '진단서·소견서 등', '증빙서류': '증빙서류', '기타': '그 밖의 서류' };
  var FORM_KINDS = ['연가', '공가', '특별휴가', '병가', '지각', '조퇴', '외출', '결근'];
  var EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
  var MAX_BYTES = 5 * 1024 * 1024;
  var SICK_FREE_DAYS = 5; // 연속 근무일이 이만큼까지는 병가 증빙이 필요 없다

  function fail(msg) { var e = new Error(msg); e.userFacing = true; throw e; }
  function str(v) { return v === undefined || v === null ? '' : String(v).trim(); }

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  /** base64 글자열의 앞 n 바이트 */
  function head(data, n) {
    var out = [];
    for (var i = 0; i + 3 < data.length && out.length < n; i += 4) {
      var a = B64.indexOf(data.charAt(i)), b = B64.indexOf(data.charAt(i + 1)), c = B64.indexOf(data.charAt(i + 2)), d = B64.indexOf(data.charAt(i + 3));
      out.push((a << 2) | (b >> 4));
      if (c >= 0) out.push(((b & 15) << 4) | (c >> 2));
      if (d >= 0) out.push(((c & 3) << 6) | d);
    }
    return out.slice(0, n);
  }

  /** 올린 파일을 검사한다. { name, mime, data(base64) } → { name, mime, data, size, ext } */
  function checkFile(f) {
    if (!f || typeof f !== 'object') fail('파일을 골라 주세요.');
    var mime = str(f.mime).toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(EXT, mime)) fail('사진(JPG·PNG)이나 PDF 파일만 올릴 수 있어요.');
    var data = typeof f.data === 'string' ? f.data : '';
    if (data.length > MAX_BYTES * 4 / 3 + 8) fail('파일이 너무 커요(5MB까지). 사진은 다시 찍고, PDF는 나눠서 올려 주세요.');
    if (!data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) fail('파일을 읽지 못했어요. 다시 골라 주세요.');
    var size = data.length * 3 / 4 - (data.slice(-2) === '==' ? 2 : data.slice(-1) === '=' ? 1 : 0);
    if (size < 16) fail('빈 파일이에요.');
    var h = head(data, 4);
    var ok = mime === 'image/jpeg' ? (h[0] === 0xFF && h[1] === 0xD8 && h[2] === 0xFF)
      : mime === 'image/png' ? (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4E && h[3] === 0x47)
        : (h[0] === 0x25 && h[1] === 0x50 && h[2] === 0x44 && h[3] === 0x46);
    if (!ok) fail('파일 형식이 맞지 않아요. 사진(JPG·PNG)이나 PDF로 올려 주세요.');
    return { name: safeName(f.name, mime), mime: mime, data: data, size: size, ext: EXT[mime] };
  }
  /**
   * 보여 주고 내려받을 때 쓰는 이름. 경로·제어·글자 방향 문자를 지우고, 끝은 늘 실제 형식의 확장자로 맞춘다
   * (예: '일지.pdf.html' → '일지.pdf') — 내려받은 파일이 다른 형식으로 열리지 않게.
   */
  function safeName(name, mime) {
    var ext = Object.prototype.hasOwnProperty.call(EXT, mime) ? EXT[mime] : '';
    var n = str(name).replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
    n = n.replace(/(\.[A-Za-z][A-Za-z0-9]{0,4})+$/, '').trim().slice(0, 70) || '파일';
    return ext ? n + '.' + ext : n;
  }

  /** 근태 종류별로 받아야 하는 서류. long: 병가가 연속 근무일 5일을 넘는가 */
  function needs(kind, long) {
    if (kind === '병가') return long ? ['근태신청서', '진단서등'] : ['근태신청서'];
    if (kind === '공가' || kind === '특별휴가') return ['근태신청서', '증빙서류'];
    return FORM_KINDS.indexOf(kind) >= 0 ? ['근태신청서'] : [];
  }

  /**
   * 병가가 연속해서 근무일 5일을 넘는 날짜들. 여러 번 나눠 넣었어도 근무일로 이어지면 한 번으로 센다.
   * @param ranges [{from, to}]  @param isWorkDay(date) → 그 사람의 근무일인가(휴일·쉬는 요일 제외)
   * @return { 'YYYY-MM-DD': true }
   */
  function longSick(ranges, isWorkDay) {
    var days = {};
    (ranges || []).forEach(function (r) {
      if (!Dates.isYmd(r.from) || !Dates.isYmd(r.to) || r.to < r.from || Dates.diff(r.from, r.to) > 366) return;
      Dates.range(r.from, r.to).forEach(function (d) { if (isWorkDay(d)) days[d] = true; });
    });
    var list = Object.keys(days).sort();
    var out = {};
    var run = [];
    function close() { if (run.length > SICK_FREE_DAYS) run.forEach(function (d) { out[d] = true; }); run = []; }
    list.forEach(function (d) {
      if (run.length) {
        // 앞 날짜 다음의 근무일이 이 날짜인가
        var x = Dates.add(run[run.length - 1], 1);
        var guard = 0;
        while (x < d && !isWorkDay(x) && guard++ < 400) x = Dates.add(x, 1);
        if (x !== d) close();
      }
      run.push(d);
    });
    close();
    return out;
  }

  function live(e) { return str(e['상태']) !== '취소'; }
  function fileOut(e) {
    return { id: str(e['서류ID']), kind: str(e['종류']), label: LABEL[str(e['종류'])] || str(e['종류']), link: str(e['연결']), name: str(e['파일이름']), paper: !str(e['파일ID']),
      mime: str(e['형식']), size: Number(e['크기']) || 0, by: str(e['올린이']), at: str(e['올린시각']), state: str(e['상태']), memo: str(e['처리메모']) };
  }
  /** 받아야 하는 서류 하나의 상태: 받음(확인) · 확인 대기(제출) · 돌려보냄(반려뿐) · 없음 */
  function stateOf(files) {
    if (files.some(function (f) { return f.state === '확인'; })) return '받음';
    if (files.some(function (f) { return f.state === '제출'; })) return '확인 대기';
    if (files.some(function (f) { return f.state === '반려'; })) return '돌려보냄';
    return '없음';
  }
  function overall(states) {
    if (!states.length || states.every(function (s) { return s === '받음'; })) return '받음';
    if (states.every(function (s) { return s === '받음' || s === '확인 대기'; })) return '확인 대기';
    return states.indexOf('돌려보냄') >= 0 ? '돌려보냄' : '없음';
  }

  /**
   * 한 달에 받아야 하는 서류와 받은 서류.
   * @param m MonthClose.build 결과  @param data 장부  @param siteId 그 배치기관 것만(없으면 모두)
   * @return { people: [...], summary: { need, ok, wait, none } }
   */
  function checklist(m, data, siteId) {
    var pmap = {};
    (data.participants || []).forEach(function (p) { pmap[str(p['참여자ID'])] = p; });
    var smap = {};
    (data.sites || []).forEach(function (s) { smap[str(s['배치기관ID'])] = str(s['이름']); });
    var files = {};
    (data.evidence || []).filter(live).forEach(function (e) { (files[str(e['참여자ID'])] = files[str(e['참여자ID'])] || []).push(e); });
    var notices = {};
    (data.notices || []).forEach(function (n) { (notices[str(n['참여자ID'])] = notices[str(n['참여자ID'])] || []).push(n); });
    var sched = Schedule.index(data.schedules || []);
    var holidays = m.holidays || {};
    var summary = { need: 0, ok: 0, wait: 0, none: 0 };
    function count(state) { summary.need++; if (state === '받음') summary.ok++; else if (state === '확인 대기') summary.wait++; else summary.none++; }

    var people = MonthClose.payRows(m).map(function (r) {
      var p = pmap[r.id] || {};
      var sid = r.siteId || str(p['배치기관ID']);
      if (siteId && !Attendance.siteDuring(p, siteId, m.first, m.last)) return null;
      // 달 중간에 배치기관을 옮긴 사람: 그 기관에서 일한 날의 근태와 그 기관이 올린 서류만 보여 준다
      // (다른 기관이 알린 병가·진단서 파일 이름이 새 기관·옛 기관 화면에 보이지 않게)
      var at = function (d) { return Attendance.siteOn(p, d) === siteId; };
      var moved = !!siteId && Dates.range(m.first, m.last).some(function (d) { return !at(d); });
      var seen = function (from, to) {
        if (!moved) return true;
        return Dates.range(from < m.first ? m.first : from, to > m.last ? m.last : to).some(at);
      };
      var mine = (files[r.id] || []).filter(function (e) { return !moved || !str(e['배치기관ID']) || str(e['배치기관ID']) === siteId; });
      var list = sched[r.id];
      var isWork = function (d) { return !holidays[d] && !!list && Schedule.hoursOn(list, d) > 0; };

      // 1) 근무상황일지
      var wf = mine.filter(function (e) { return str(e['종류']) === '근무상황일지' && str(e['연월']) === m.ym; }).map(fileOut);
      var ws = r.docReceived === '받음' ? '받음' : stateOf(wf);
      var worklog = { state: ws, paper: r.docReceived === '받음' && !wf.some(function (f) { return f.state === '확인'; }), files: wf };
      count(ws);

      // 2) 근태마다 받을 서류
      var entries = (data.entries || []).filter(function (e) { return str(e['참여자ID']) === r.id && !str(e['취소시각']); });
      var sick = longSick(entries.filter(function (e) { return str(e['종류']) === '병가'; })
        .map(function (e) { var a = Dates.normalize(e['시작일']); return { from: a, to: Dates.normalize(e['종료일']) || a }; })
        .concat((notices[r.id] || []).filter(function (n) { return str(n['상태']) === '제출' && str(n['종류']) === '병가'; })
          .map(function (n) { var a = Dates.normalize(n['시작일']); return { from: a, to: Dates.normalize(n['종료일']) || a }; })), isWork);
      function isLong(from, to) { return Dates.range(from, to).some(function (d) { return sick[d]; }); }
      function item(o, links) {
        var linked = mine.filter(function (e) { return links.indexOf(str(e['연결'])) >= 0; }).map(fileOut);
        var need = needs(o.kind, o.kind === '병가' && isLong(o.from, o.to)).map(function (k) {
          var st = stateOf(linked.filter(function (f) { return f.kind === k; }));
          count(st);
          return { kind: k, label: LABEL[k], state: st };
        });
        o.need = need;
        o.files = linked;
        o.state = overall(need.map(function (x) { return x.state; }));
        o.label = Dates.label(o.from) + (o.to !== o.from ? ' – ' + Dates.label(o.to) : '') + ' ' + o.kind + (o.minutes ? ' ' + o.minutes + '분' : '');
        return o;
      }
      var items = [];
      entries.forEach(function (e) {
        if (FORM_KINDS.indexOf(str(e['종류'])) < 0) return;
        var a = Dates.normalize(e['시작일']);
        var b = Dates.normalize(e['종료일']) || a;
        if (!Dates.isYmd(a) || !Dates.isYmd(b) || a > m.last || b < m.first || Dates.diff(a, b) > 366 || !seen(a, b)) return;
        var id = str(e['입력ID']);
        var links = [id];
        (notices[r.id] || []).forEach(function (n) { if (str(n['입력ID']) === id) links.push(str(n['제출ID'])); });
        items.push(item({ link: id, entryId: id, noticeId: links[1] || '', kind: str(e['종류']), from: a, to: b, minutes: Number(e['분']) || 0, pending: false }, links));
      });
      // 기록으로만 잡힌 지각·조퇴(근태 입력 없음)도 근태 신청서를 받는다
      (r.forms || []).filter(function (f) { return f.auto && seen(f.from, f.to); }).forEach(function (f) {
        items.push(item({ link: f.from + ' ' + f.kind, entryId: '', noticeId: '', kind: f.kind, from: f.from, to: f.to, minutes: f.minutes, pending: false, auto: true }, [f.from + ' ' + f.kind]));
      });
      // 배치기관이 알렸고 수행기관이 아직 처리하지 않은 것
      (notices[r.id] || []).forEach(function (n) {
        if (str(n['상태']) !== '제출') return;
        var a = Dates.normalize(n['시작일']);
        var b = Dates.normalize(n['종료일']) || a;
        if (!Dates.isYmd(a) || !Dates.isYmd(b) || a > m.last || b < m.first || !seen(a, b)) return;
        var id = str(n['제출ID']);
        items.push(item({ link: id, entryId: '', noticeId: id, kind: str(n['종류']), from: a, to: b, minutes: Number(n['분']) || 0, pending: true }, [id]));
      });
      items.sort(function (x, y) { return x.from < y.from ? -1 : x.from > y.from ? 1 : 0; });

      // 3) 어디에도 묶이지 않은 그 밖의 서류
      var used = {};
      wf.forEach(function (f) { used[f.id] = 1; });
      items.forEach(function (it) { it.files.forEach(function (f) { used[f.id] = 1; }); });
      var others = mine.filter(function (e) { return str(e['연월']) === m.ym && !used[str(e['서류ID'])]; }).map(fileOut);

      return { pid: r.id, name: r.name, siteId: sid, siteName: smap[sid] || r.siteName || '', worklog: worklog, items: items, others: others };
    }).filter(Boolean);
    return { people: people, summary: summary };
  }

  return {
    KINDS: KINDS, LABEL: LABEL, FORM_KINDS: FORM_KINDS, MAX_BYTES: MAX_BYTES, SICK_FREE_DAYS: SICK_FREE_DAYS,
    checkFile: checkFile, safeName: safeName, needs: needs, longSick: longSick, checklist: checklist, fileOut: fileOut, stateOf: stateOf
  };
})();
