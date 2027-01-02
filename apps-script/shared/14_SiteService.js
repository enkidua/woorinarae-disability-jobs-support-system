/**
 * 배치기관 화면의 모든 요청을 처리한다.
 * ctx = { repo, now(ms), lock(fn), randomId(), hash(text), files?{save,read} }  — 로그인한 사람이 없다(user 없음).
 *
 * 누구인지는 링크의 접속 키(k)와 확인번호(pin)로 안다. 둘 다 수행기관이 만들어 주고, 시트에는 알아보는 값(해시)만 있다.
 * 확인번호를 5번 틀리면 잠기고, 수행기관이 링크를 다시 만들어야 풀린다.
 *
 * 배치기관이 할 수 있는 일
 * - 자기 기관 참여자의 출퇴근 체크(오늘·지난달 1일부터). 고치면 예전 줄은 '취소' 줄로 남고 새 줄이 생긴다.
 * - 휴가·병가·결근·지각 등을 알리고 서류를 붙인다. 근태로 넣는 것은 수행기관이 확인한 뒤다.
 * - 서명받은 근무상황일지 같은 서류를 올린다.
 * - 한 달 체크를 마치면 제출한다. 제출한 달은 수행기관이 되돌려야 고칠 수 있다.
 * 볼 수 없는 것: 임금·공제액, 생년월일·연락처, 다른 기관 참여자, 올린 서류의 내용(이름과 상태만).
 * 수행기관이 확정한 달은 어떤 것도 바꾸지 못한다(확정된 달의 계산을 바꾸는 변경도 막는다).
 */
var SiteService = (function () {
  var MAX_FAIL = 5;
  var KINDS = ['연가', '병가', '공가', '특별휴가', '결근', '지각', '조퇴', '외출', '휴무'];
  var KIND_TEXT = { '연가': '연가(휴가)', '병가': '병가', '공가': '공가(건강검진·예비군 등)', '특별휴가': '특별휴가(경조사 등)', '결근': '결근', '지각': '지각', '조퇴': '조퇴', '외출': '외출', '휴무': '근무 없는 날(근무일 조정)' };
  var AHEAD_DAYS = 60;   // 이만큼 앞의 날까지 미리 알릴 수 있다
  var MAX_ITEMS = 62;
  var MAX_FILES = 4;
  var BAD_LINK = '링크가 맞지 않거나 더 쓸 수 없어요. 수행기관에 연락해 새 링크를 받아 주세요.';
  var LOCKED = '확인번호를 ' + MAX_FAIL + '번 틀려 잠겼어요. 수행기관에 연락해 잠금을 풀어 달라고 해 주세요.';
  var PIN_FORMAT = '확인번호 6자리를 숫자로 넣어 주세요.';
  var DOC_OLD = '연 지 오래되어 다시 열어야 해요. 배치기관 화면에서 “근무상황일지 열기”를 다시 눌러 주세요.';
  // 한 기관이 하루에 쓸 수 있는 양(익명으로 열리는 화면이라 끝없이 쌓이지 않게). 보통 쓰임의 몇 배로 잡는다.
  var DAY_LIMIT = { punches: 600, notices: 60, files: 80 };
  var PERSON_MONTH_FILES = 30; // 한 사람·한 달에 배치기관이 올릴 수 있는 서류(뺀 것 포함)

  function C() { return AdminService.core; }
  function fail(msg) { C().fail(msg); }
  function str(v) { return v === undefined || v === null ? '' : String(v).trim(); }
  function num(v) { return MonthClose.num(v); }

  // ── 누구인지 확인 ─────────────────────────────

  function keyHash(ctx, key) { return String(ctx.hash('key|' + key)); }
  /** 확인번호는 링크 키와 섞어서 알아보는 값을 만든다 — 시트에는 키가 없으므로 시트만 보고는 확인번호를 되찾을 수 없다. */
  function pinHash(ctx, key, pin) { return String(ctx.hash('pin|' + key + '|' + pin)); }

  function siteByKey(ctx, key) {
    if (!ctx || typeof ctx.hash !== 'function') fail('아직 준비되지 않았어요.');
    key = str(key);
    if (!/^[0-9a-f]{40}$/.test(key)) fail(BAD_LINK);
    var kh = keyHash(ctx, key);
    var row = ctx.repo.all('배치기관').filter(function (s) { return str(s['접속키해시']) === kh; })[0];
    if (!row || str(row['상태']) === '중지') fail(BAD_LINK);
    if (num(row['접속실패']) >= MAX_FAIL) fail(LOCKED);
    return row;
  }
  /** → { site: 줄 } 또는 { wrong: 줄 }(확인번호가 틀림). 링크가 틀렸거나 잠겼으면 바로 막는다. 6자리 숫자가 아니면 틀린 횟수에 넣지 않는다. */
  function identify(ctx, p) {
    var row = siteByKey(ctx, p.k);
    var pin = str(p.pin);
    if (!/^\d{6}$/.test(pin)) fail(PIN_FORMAT);
    if (pinHash(ctx, str(p.k), pin) !== str(row['확인번호해시'])) return { wrong: row };
    return { site: row };
  }
  function forget(ctx) { if (typeof ctx.repo.forget === 'function') ctx.repo.forget('배치기관'); }
  function kstStamp(ctx) { var k = Dates.kst(ctx.now); return k.date + ' ' + k.seconds; }
  /** 틀린 횟수를 하나 올린다(잠근 채로 다시 읽어서). */
  function bump(ctx, id) {
    forget(ctx);
    var row = ctx.repo.all('배치기관').filter(function (s) { return str(s['배치기관ID']) === id; })[0];
    if (!row) return MAX_FAIL;
    var n = num(row['접속실패']) + 1;
    ctx.repo.update('배치기관', row._row, { '접속실패': n });
    ctx.repo.append('감사로그', [{ '시각': kstStamp(ctx), '사용자': '배치기관 화면', '행동': '확인번호 틀림', '대상': id + ' ' + str(row['이름']), '내용': n + '번째' + (n >= MAX_FAIL ? ' · 잠김(링크를 다시 만들어야 풀림)' : '') }]);
    return n;
  }
  function siteCtx(ctx, row) {
    var c = {};
    Object.keys(ctx).forEach(function (k) { c[k] = ctx[k]; });
    c.user = null;
    c.site = { id: str(row['배치기관ID']), name: str(row['이름']), person: str(row['담당자']), keyHash: str(row['접속키해시']), row: row._row, fails: num(row['접속실패']) };
    return c;
  }

  // ── 공통 ─────────────────────────────

  function win(c) {
    var t = C().today(c);
    var cur = t.slice(0, 7);
    var prev = Dates.ymAdd(cur, -1);
    var k = Dates.kst(c.now);
    return { today: t, cur: cur, prev: prev, first: Dates.monthFirst(prev), nowMin: Dates.timeToMin(k.seconds.slice(0, 5)), iso: k.date + 'T' + k.seconds + '+09:00' };
  }
  /** from~to 사이에 하루라도 이 기관에서 일한 참여자(배치기관을 옮긴 사람은 그 날짜의 기관으로 본다) */
  function sitePeople(c, data, from, to) {
    return data.participants.filter(function (p) { return str(p['상태']) !== '삭제' && Attendance.siteDuring(p, c.site.id, from, to); });
  }
  function sitePerson(c, data, pid, from, to) {
    var p = sitePeople(c, data, from, to).filter(function (x) { return str(x['참여자ID']) === str(pid); })[0];
    if (!p) fail('이 기관의 참여자가 아니에요. 화면을 새로 고쳐 주세요.');
    return p;
  }
  function here(c, person, date) { return Attendance.siteOn(person, date) === c.site.id; }
  /** 그 달을 배치기관이 바꿀 수 있는가: 수행기관이 확정하지 않았고, 배치기관이 아직 제출하지 않았어야 한다. */
  function monthOpen(c, data, ym) {
    if (C().isLocked(data, ym)) fail(C().monthName(ym) + '은 수행기관이 마감을 확정해서 바꿀 수 없어요. 고칠 것이 있으면 수행기관에 알려 주세요.');
    if (C().isSubmitted(data, ym, c.site.id)) fail(C().monthName(ym) + ' 체크는 이미 제출했어요. 고칠 것이 있으면 수행기관에 알려 주세요(되돌려 받으면 고칠 수 있어요).');
  }
  function guard(c, data, next, from, to, pid) {
    try {
      C().guardLocked(c, data, next, C().reach(from, to), '', pid);
    } catch (e) {
      if (e && e.userFacing) fail('이 변경은 수행기관이 이미 확정한 달의 계산을 바꿔서 넣을 수 없어요. 수행기관에 알려 주세요.');
      throw e;
    }
  }
  function isDayKind(kind) { return Attendance.MIN_TYPES.indexOf(kind) < 0; }
  /** 이 기관이 알렸고 아직 확인 중인 것 중 하루 단위(휴가·병가·결근 등) → { pid: { date: {id, kind} } } */
  function waiting(c, data) {
    var out = {};
    C().pendingNotices(data).forEach(function (n) {
      if (str(n['배치기관ID']) !== c.site.id || !isDayKind(str(n['종류']))) return;
      var a = Dates.normalize(n['시작일']);
      var b = Dates.normalize(n['종료일']) || a;
      if (!Dates.isYmd(a) || !Dates.isYmd(b) || Dates.diff(a, b) > 366) return;
      var m = out[str(n['참여자ID'])] = out[str(n['참여자ID'])] || {};
      Dates.range(a, b).forEach(function (d) { m[d] = { id: str(n['제출ID']), kind: str(n['종류']) }; });
    });
    return out;
  }
  function methodOn(person, date) {
    return Attendance.methodOn(Attendance.methodHistory(person), Attendance.methodName(person['체크방식']), date);
  }

  // ── 화면 데이터 ─────────────────────────────

  function dayOut(d, wait) {
    var o = { date: d.date, label: d.label, start: d.start, end: d.end, in: d.in || '', out: d.out || '', kind: 'todo', text: '', note: d.minuteNote || '', lock: false };
    var st = d.status;
    if (st === '유급휴일') { o.kind = 'hol'; o.text = String(d.holiday || '휴일'); }
    else if (d.off) { o.kind = 'off'; o.text = '근무 없는 날'; o.lock = true; }
    else if (d.source === '근태 입력') { o.kind = st === '근무' ? 'done' : 'leave'; o.text = st === '근무' ? '근무 · 수행기관 입력' : st; o.lock = true; }
    else if (wait && wait[d.date]) { o.kind = 'wait'; o.text = wait[d.date].kind + ' 알림 · 확인 중'; o.notice = wait[d.date].id; }
    else if (st === '예정') o.kind = 'plan';
    else if (d.source === '종이 근무상황일지') { o.kind = 'paper'; o.text = '종이 일지'; }
    else if (st === '근무' && !d.flags.some(function (f) { return f.code === 'NO_OUT' || f.code === 'NO_IN'; })) { o.kind = 'done'; if (d.source === '시각 정정') { o.lock = true; o.text = '수행기관이 시각을 고침'; } }
    else if (st === '근무 중') o.kind = 'in';
    return o;
  }

  function monthState(c, data, ym) {
    var row = C().submitRow(data, ym, c.site.id);
    var submitted = !!row && !str(row['되돌린시각']);
    var a = Dates.monthFirst(ym), b = Dates.monthLast(ym);
    // 화면에서 체크하는 참여자가 이 기관에 있었던 달만 제출할 것이 있다(종이 일지만 있으면 제출하지 않는다)
    var need = sitePeople(c, data, a, b).some(function (p) {
      var pe = Dates.normalize(p['참여종료일']);
      return methodOn(p, Dates.isYmd(pe) && pe < b ? pe : b) !== '수기';
    });
    return {
      ym: ym, locked: C().isLocked(data, ym), submitted: submitted, need: need,
      at: submitted ? str(row['제출시각']) : '', by: submitted ? str(row['제출자']).replace(/^배치기관 /, '') : '',
      returned: row && str(row['되돌린시각']) ? { at: str(row['되돌린시각']), reason: str(row['되돌린사유']) } : null
    };
  }

  function view(c, data, ym) {
    var w = win(c);
    if (ym !== w.prev && ym !== w.cur) ym = w.cur;
    var m = C().build(c, ym, data, true);
    var pmap = {};
    sitePeople(c, data, m.first, m.last).forEach(function (p) { pmap[str(p['참여자ID'])] = p; });
    // 같은 기관에 이름이 같은 참여자가 있으면 번호와 하는 일을 붙인다(생년월일은 배치기관에 보내지 않는다)
    var twins = {};
    Object.keys(pmap).forEach(function (id) { var k = '=' + str(pmap[id]['이름']); twins[k] = (twins[k] || 0) + 1; });
    function called(id, name) {
      var p = pmap[id];
      if (!p || twins['=' + str(p['이름'])] < 2) return name;
      return name + ' (' + [id, str(p['주요업무'])].filter(Boolean).join(' · ') + ')';
    }
    var wait = waiting(c, data);
    var st = monthState(c, data, ym);
    var todo = 0, left = 0, done = 0, checking = 0;
    var people = m.rows.filter(function (r) { return !!pmap[r.id]; }).map(function (r) {
      var p = pmap[r.id];
      // 이 기관에서 일한 날만(배치기관을 옮긴 사람의 다른 기관 날은 보이지 않는다)
      var days = r.days.filter(function (d) { return d.inP && (d.hours > 0 || d.off) && here(c, p, d.date); }).map(function (d) { return dayOut(d, wait[r.id]); });
      var mine = 0;
      days.forEach(function (d) {
        if (d.kind === 'plan' || (d.date === w.today && (d.kind === 'todo' || d.kind === 'in'))) left++;
        else if (d.kind === 'todo' || d.kind === 'in') { todo++; mine++; }
        if (d.kind === 'done') done++;
      });
      var paper = methodOn(p, ym === w.cur ? w.today : m.last) === '수기';
      if (!paper) checking++;
      var noLeave = !Rates.DAY_HOURS[r.type];
      return {
        id: r.id, name: called(r.id, r.name), job: r.job, type: Rates.label(r.type), schedule: r.scheduleText || '', paper: paper, noSchedule: !r.scheduleText, todo: mine,
        kinds: KINDS.filter(function (k) { return noLeave ? k !== '연가' : k !== '휴무'; }).map(function (k) { return [k, KIND_TEXT[k]]; }),
        days: days
      };
    });
    var notices = (data.notices || []).filter(function (n) {
      return str(n['배치기관ID']) === c.site.id && str(n['상태']) !== '취소' && !!pmap[str(n['참여자ID'])] && (str(n['상태']) === '제출' || C().spans(n, m.first, m.last));
    }).map(function (n) {
      var a = Dates.normalize(n['시작일']);
      var b = Dates.normalize(n['종료일']) || a;
      var id = str(n['제출ID']);
      return {
        id: id, pid: str(n['참여자ID']), name: called(str(n['참여자ID']), str(pmap[str(n['참여자ID'])]['이름'])), kind: str(n['종류']), from: a, to: b,
        label: Dates.label(a) + (b !== a ? ' – ' + Dates.label(b) : ''), minutes: num(n['분']), reason: str(n['사유']), at: str(n['제출시각']),
        state: str(n['상태']), memo: str(n['처리메모']), doneAt: str(n['처리시각']), open: openReturn(data, c, n),
        files: (data.evidence || []).filter(function (e) { return str(e['연결']) === id && str(e['상태']) !== '취소'; }).map(Evidence.fileOut).map(siteFile)
      };
    }).sort(function (x, y) { return x.at < y.at ? 1 : x.at > y.at ? -1 : 0; });
    var pendingHere = C().pendingNotices(data, m.first, m.last).filter(function (n) { return str(n['배치기관ID']) === c.site.id; }).length;

    var reasons = [];
    if (st.locked) reasons.push('수행기관이 이미 마감을 확정한 달이에요.');
    else if (st.submitted) reasons.push('이미 제출했어요.');
    else if (!people.length) reasons.push('이 달에 근무한 참여자가 없어요.');
    else if (!checking) reasons.push('종이 근무상황일지로 확인하는 참여자만 있어서 화면에서 제출하지 않아도 돼요. 서명받은 일지만 올려 주세요.');
    else {
      if (left) reasons.push('이 달 근무일이 아직 ' + left + '일 남아 있어요. 마지막 근무일이 지난 뒤에 제출해요.');
      if (todo) reasons.push('체크하지 않은 날이 ' + todo + '일 있어요.');
      if (pendingHere) reasons.push('수행기관이 확인 중인 근태 알림이 ' + pendingHere + '건 있어요. 확인이 끝나면 제출할 수 있어요.');
    }
    var docs = Evidence.checklist(m, data, c.site.id);
    docs.people.forEach(function (x) {
      x.name = called(x.pid, x.name);
      x.worklog.files = x.worklog.files.map(siteFile);
      x.others = x.others.map(siteFile);
      x.items.forEach(function (it) { it.files = it.files.map(siteFile); });
    });
    return {
      site: { name: c.site.name, person: c.site.person }, today: w.today, now: Dates.minToTime(w.nowMin),
      ym: ym, first: m.first, last: m.last, locked: st.locked, submitted: st.submitted, state: st,
      months: [w.prev, w.cur].map(function (x) { return monthState(c, data, x); }),
      people: people, notices: notices, docs: docs,
      counts: { todo: todo, left: left, done: done, pending: pendingHere },
      canSubmit: { ok: reasons.length === 0, reasons: reasons, people: checking, days: done },
      alerts: alerts(c, data, w),
      needs: needsText(), docKinds: Evidence.KINDS.map(function (k) { return [k, Evidence.LABEL[k]]; }),
      limits: { files: MAX_FILES, bytes: Evidence.MAX_BYTES, ahead: AHEAD_DAYS, first: w.first, checkItems: MAX_ITEMS }
    };
  }
  /** 돌려받은(반려·반영 취소) 알림이 아직 남은 일인가: 그 뒤에 같은 사람·겹치는 날로 다시 알렸으면 끝난 것으로 본다 */
  function openReturn(data, c, n) {
    var st = str(n['상태']);
    if (st !== '반려' && st !== '반영 취소') return false;
    var a = Dates.normalize(n['시작일']), b = Dates.normalize(n['종료일']) || a, at = str(n['처리시각']);
    return !(data.notices || []).some(function (m) {
      var ma = Dates.normalize(m['시작일']), mb = Dates.normalize(m['종료일']) || ma;
      return m !== n && str(m['배치기관ID']) === c.site.id && str(m['참여자ID']) === str(n['참여자ID']) && str(m['상태']) !== '취소' && str(m['제출시각']) >= at && ma <= b && mb >= a;
    });
  }
  /** 지난달·이번 달에 수행기관이 돌려보낸 것 중 아직 다시 내지 않은 것 — 어느 화면에 있든 첫 화면에서 알린다 */
  function alerts(c, data, w) {
    var months = {};
    var notices = (data.notices || []).filter(function (n) {
      var b = Dates.normalize(n['종료일']) || Dates.normalize(n['시작일']);
      if (str(n['배치기관ID']) !== c.site.id || !(b >= w.first) || !openReturn(data, c, n)) return false;
      months[Dates.normalize(n['시작일']).slice(0, 7) < w.prev ? w.prev : Dates.normalize(n['시작일']).slice(0, 7)] = 1;
      return true;
    }).length;
    var ev = (data.evidence || []).filter(function (e) { return str(e['배치기관ID']) === c.site.id && str(e['연월']) >= w.prev; });
    var files = ev.filter(function (e) {
      if (str(e['상태']) !== '반려') return false;
      var again = ev.some(function (x) {
        return x !== e && str(x['참여자ID']) === str(e['참여자ID']) && str(x['연월']) === str(e['연월']) && str(x['종류']) === str(e['종류']) && str(x['연결']) === str(e['연결']) && str(x['상태']) !== '취소' && str(x['올린시각']) >= str(e['처리시각']);
      });
      if (!again) months[str(e['연월'])] = 1;
      return !again;
    }).length;
    return { notices: notices, files: files, months: Object.keys(months).filter(function (y) { return y === w.prev || y === w.cur; }).sort() };
  }
  /** 배치기관에 보여 주는 서류 줄: 이름과 상태만(수행기관 담당자 이름·파일 위치는 뺀다) */
  function siteFile(f) { return { id: f.id, kind: f.kind, label: f.label, name: f.name, paper: f.paper, at: f.at, state: f.state, memo: f.memo, mine: /^배치기관 /.test(f.by) }; }
  function needsText() {
    var o = {};
    KINDS.forEach(function (k) {
      var list = Evidence.needs(k, false).map(function (x) { return Evidence.LABEL[x]; });
      if (k === '병가') list.push('연속해서 근무일 ' + Evidence.SICK_FREE_DAYS + '일을 넘으면 ' + Evidence.LABEL['진단서등']);
      o[k] = list;
    });
    return o;
  }

  function home(c, p) { return view(c, C().load(c), str(p.ym)); }
  function enter(c, p) {
    var patch = { '마지막접속': C().stamp(c) };
    if (c.site.fails) patch['접속실패'] = 0;
    c.repo.update('배치기관', c.site.row, patch);
    C().audit(c, '배치기관 화면 들어옴', c.site.id + ' ' + c.site.name, c.site.fails ? '앞서 확인번호를 ' + c.site.fails + '번 틀림' : '');
    return home(c, p);
  }

  // ── 출퇴근 체크 ─────────────────────────────

  function hhmm(v, what) {
    var n = Dates.timeToMin(str(v));
    if (n === null || n >= 24 * 60) fail(what + ' 시각을 09:00 처럼 넣어 주세요.');
    return Dates.minToTime(n);
  }
  /** 그 사람의 그 날을 배치기관이 체크할 수 있는지 확인하고 그날의 정보를 돌려준다. */
  function openDay(c, data, w, person, date, tools) {
    var pid = str(person['참여자ID']);
    var name = str(person['이름']);
    if (!Dates.isYmd(date)) fail('날짜를 확인해 주세요.');
    var label = Dates.label(date);
    if (date > w.today) fail('아직 오지 않은 날은 체크할 수 없어요.');
    if (date < w.first) fail('지난달 1일보다 앞선 날은 수행기관에 알려 주세요.');
    if (!here(c, person, date)) fail(label + '은 ' + name + ' 님이 이 기관에서 일한 날이 아니에요.');
    monthOpen(c, data, date.slice(0, 7));
    var list = tools.sched[pid];
    if (!list) fail(name + ' 님의 근무일정이 아직 없어요. 수행기관에 알려 주세요.');
    if (methodOn(person, date) === '수기') fail(name + ' 님은 종이 근무상황일지로 확인해요. 화면에서는 체크하지 않아요.');
    var d = Attendance.buildDays({
      participant: person, scheduleList: list, holidays: tools.holidays, punchMap: tools.punchMap,
      entries: tools.entries[pid] || [], from: date, to: date, today: w.today
    })[0];
    if (!d.inP) fail(label + '은 ' + name + ' 님의 참여 기간이 아니에요.');
    if (d.status === '유급휴일') fail(label + '은 휴일(' + String(d.holiday) + ')이라 체크하지 않아요.');
    if (!(d.hours > 0)) fail(label + '은 ' + name + ' 님의 근무일이 아니에요. 근무일이 바뀌었으면 수행기관에 알려 주세요.');
    if (d.source === '근태 입력') fail(label + '은 수행기관이 ' + C().ro(d.status) + ' 넣은 날이에요. 다르면 수행기관에 알려 주세요.');
    if (d.source === '시각 정정') fail(label + '은 수행기관이 시각을 고친 날이에요. 다르면 수행기관에 알려 주세요.');
    var wait = (tools.wait[pid] || {})[date];
    if (wait) fail(label + '은 ' + C().ro(wait.kind) + ' 알린 날이에요. 알린 것을 취소한 뒤에 체크해 주세요.');
    return d;
  }
  function tools(c, data) {
    var by = {};
    data.entries.forEach(function (e) { (by[str(e['참여자ID'])] = by[str(e['참여자ID'])] || []).push(e); });
    return { sched: Schedule.index(data.schedules), holidays: Holidays.map(data.holidays), punchMap: Attendance.groupPunches(data.punches), entries: by, wait: waiting(c, data) };
  }
  function punchRow(c, w, pid, date, kind, time, note) {
    return { '기록ID': 'R' + c.randomId() + c.randomId().slice(0, 4), '서버시각': w.iso, '날짜': date, '시각': time, '참여자ID': pid, '종류': kind, '대상기록ID': '', '입력주체': '배치기관', '입력자': C().who(c), '비고': note };
  }
  function cancelRow(c, w, old, note) {
    return { '기록ID': 'R' + c.randomId() + c.randomId().slice(0, 4), '서버시각': w.iso, '날짜': Dates.normalize(old['날짜']), '시각': '', '참여자ID': str(old['참여자ID']), '종류': '취소', '대상기록ID': str(old['기록ID']), '입력주체': '배치기관', '입력자': C().who(c), '비고': note };
  }
  function savePunches(c, data, rows, touched, action, summary) {
    Object.keys(touched).forEach(function (pid) {
      var mine = rows.filter(function (r) { return r['참여자ID'] === pid; });
      guard(c, data, C().withRows(data, 'punches', data.punches.concat(mine)), touched[pid].from, touched[pid].to, pid);
    });
    c.repo.append('출퇴근원본', rows);
    var dates = Object.keys(touched).map(function (k) { return touched[k]; });
    var span = dates.length ? dates.reduce(function (a, t) { return { from: t.from < a.from ? t.from : a.from, to: t.to > a.to ? t.to : a.to }; }) : null;
    C().audit(c, action, c.site.name, summary.length + '건' + (span ? ' (' + span.from + (span.to !== span.from ? '~' + span.to : '') + ')' : '') + ' · ' +
      summary.slice(0, 12).join(' · ') + (summary.length > 12 ? ' 외 ' + (summary.length - 12) + '건(출퇴근원본에 모두 있음)' : ''));
  }
  function touch(touched, pid, date) {
    var t = touched[pid] = touched[pid] || { from: date, to: date };
    if (date < t.from) t.from = date;
    if (date > t.to) t.to = date;
  }

  /**
   * 출퇴근 체크. 한 건 또는 여러 건.
   *   { pid, now: '출근'|'퇴근' }           지금(서버 시각) 출근·퇴근
   *   { pid, date, as: 'schedule' }        그날 근무일정 시각대로(이미 체크한 출근·퇴근은 그대로 두고 빠진 쪽만)
   *   { pid, date, in: 'HH:MM', out: 'HH:MM' }   시각을 넣어서
   */
  function checkSave(c, p) {
    var data = C().load(c);
    var w = win(c);
    var items = Array.isArray(p.items) ? p.items : [p];
    if (!items.length) fail('체크할 날을 골라 주세요.');
    if (items.length > MAX_ITEMS) fail('한 번에 ' + MAX_ITEMS + '건까지만 체크할 수 있어요.');
    var t = tools(c, data);
    var rows = [], summary = [], touched = {}, seen = {};
    items.forEach(function (it) {
      it = it && typeof it === 'object' ? it : {};
      var person = sitePerson(c, data, it.pid, w.first, w.today);
      var pid = str(person['참여자ID']);
      var name = str(person['이름']);
      var date = it.now ? w.today : str(it.date);
      var d = openDay(c, data, w, person, date, t);
      if (seen[pid + '|' + date]) fail('같은 날이 두 번 들어 있어요: ' + name + ' ' + d.label);
      seen[pid + '|' + date] = 1;
      var g = t.punchMap[pid + '|' + date] || { ins: [], outs: [] };
      var curIn = g.ins.length ? str(g.ins[0]['시각']) : '';
      var curOut = g.outs.length ? str(g.outs[g.outs.length - 1]['시각']) : '';
      var past = date < w.today;
      var tin, tout, note;
      if (it.now) {
        var nowT = Dates.minToTime(w.nowMin);
        if (it.now === '출근') {
          if (curIn) fail(name + ' 님은 오늘 출근을 이미 체크했어요(' + curIn + '). 시각을 고치려면 “시각 넣기”를 눌러 주세요.');
          // 근무 시간이 끝난 뒤에 누른 '지금 출근'은 실제 출근 시각이 아니다 — 틀린 기록이 남지 않게 시각을 직접 넣게 한다
          if (d.end && Dates.timeToMin(d.end) !== null && w.nowMin >= Dates.timeToMin(d.end)) {
            fail(name + ' 님의 오늘 근무 시간(' + d.start + '–' + d.end + ')이 이미 끝났어요. 실제 출근·퇴근 시각을 “시각 넣기”로 넣어 주세요.');
          }
          tin = nowT; tout = '';
        } else if (it.now === '퇴근') {
          if (!curIn) fail(name + ' 님의 출근을 먼저 체크해 주세요.');
          if (curOut) fail(name + ' 님은 오늘 퇴근을 이미 체크했어요(' + curOut + '). 시각을 고치려면 “시각 넣기”를 눌러 주세요.');
          tin = curIn; tout = nowT;
        } else fail('알 수 없는 요청이에요.');
        note = '당일 체크';
      } else if (it.as === 'schedule') {
        // 이미 체크한 시각은 그대로 두고, 빠진 쪽만 근무일정 시각으로 채운다
        tin = curIn || d.start; tout = curOut || d.end;
        note = past ? '나중에 넣음 · 근무일정대로' : '근무일정대로';
      } else {
        tin = str(it.in) ? hhmm(it.in, '출근') : '';
        tout = str(it.out) ? hhmm(it.out, '퇴근') : '';
        note = past ? '나중에 넣음' : '시각 넣음';
      }
      if (!tin) fail(d.label + ' ' + name + ' — 출근 시각을 넣어 주세요.');
      if (tout && Dates.timeToMin(tout) <= Dates.timeToMin(tin)) fail(d.label + ' ' + name + ' — 퇴근 시각이 출근 시각보다 늦어야 해요.');
      if (past && !tout) fail(d.label + ' ' + name + ' — 지난 날은 퇴근 시각도 넣어 주세요.');
      if (!past && (Dates.timeToMin(tin) > w.nowMin || (tout && Dates.timeToMin(tout) > w.nowMin))) {
        fail('아직 지나지 않은 시각이에요. ' + (tout && Dates.timeToMin(tin) <= w.nowMin ? '퇴근은 퇴근한 뒤에 체크해 주세요.' : '출근한 뒤에 체크해 주세요.'));
      }
      var mine = [];
      if (tin !== curIn) {
        g.ins.forEach(function (x) { mine.push(cancelRow(c, w, x, '배치기관이 고침')); });
        mine.push(punchRow(c, w, pid, date, '출근', tin, note));
      }
      if (tout !== curOut) {
        g.outs.forEach(function (x) { mine.push(cancelRow(c, w, x, '배치기관이 고침')); });
        if (tout) mine.push(punchRow(c, w, pid, date, '퇴근', tout, note));
      }
      if (!mine.length) return;
      rows = rows.concat(mine);
      touch(touched, pid, date);
      summary.push(name + ' ' + d.label + ' ' + tin + '–' + (tout || '') + ((curIn || curOut) ? ' (고침: ' + (curIn || '') + '–' + (curOut || '') + ')' : ''));
    });
    if (!rows.length && items.length === 1) fail('바뀐 것이 없어요. 이미 체크한 시각 그대로예요. 시각을 고치려면 “시각 넣기”로 넣어 주세요.');
    if (rows.length) { dayLimit(c, data, w, 'punches', rows.length); savePunches(c, data, rows, touched, '출퇴근 체크', summary); }
    return home(c, { ym: p.ym });
  }

  /** 그날 체크를 지운다(잘못 체크했을 때). 원본 줄은 남고 '취소' 줄이 더해진다. */
  function checkClear(c, p) {
    var data = C().load(c);
    var w = win(c);
    var person = sitePerson(c, data, p.pid, w.first, w.today);
    var pid = str(person['참여자ID']);
    var date = str(p.date);
    var t = tools(c, data);
    var d = openDay(c, data, w, person, date, t);
    var g = t.punchMap[pid + '|' + date] || { ins: [], outs: [] };
    var all = g.ins.concat(g.outs);
    if (!all.length) fail('지울 체크가 없어요.');
    var rows = all.map(function (x) { return cancelRow(c, w, x, '배치기관이 지움'); });
    dayLimit(c, data, w, 'punches', rows.length);
    var touched = {};
    touch(touched, pid, date);
    savePunches(c, data, rows, touched, '출퇴근 체크 지움', [str(person['이름']) + ' ' + d.label]);
    return home(c, { ym: p.ym });
  }

  // ── 근태 알림(휴가·병가·결근·지각 등) ─────────────────────────────

  function noticeAdd(c, p) {
    var data = C().load(c);
    var w = win(c);
    var person = sitePerson(c, data, p.pid, w.first, Dates.add(w.today, AHEAD_DAYS));
    var pid = str(person['참여자ID']);
    var name = str(person['이름']);
    var kind = str(p.kind);
    if (KINDS.indexOf(kind) < 0) fail('무슨 일인지 골라 주세요.');
    var v = C().entryCheck(c, data, { pid: pid, kind: kind, from: p.from, to: p.to, minutes: p.minutes, reason: p.reason });
    if (v.reason.length < 2) fail('사유를 적어 주세요. 수행기관이 이 내용을 보고 확인해요.');
    if (v.from < w.first) fail('지난달 1일보다 앞선 날은 수행기관에 직접 알려 주세요.');
    if (v.to > Dates.add(w.today, AHEAD_DAYS)) fail('두 달 넘게 남은 날은 가까워지면 알려 주세요.');
    for (var ym = v.from.slice(0, 7); ym <= v.to.slice(0, 7); ym = Dates.ymAdd(ym, 1)) monthOpen(c, data, ym);
    var dayKind = isDayKind(kind);
    var dates = Dates.range(v.from, v.to);
    var away = dates.filter(function (d) { return !here(c, person, d); })[0];
    if (away) fail(Dates.label(away) + '은 ' + name + ' 님이 이 기관에서 일하는 날이 아니에요. 날짜를 확인해 주세요.');
    C().pendingNotices(data, v.from, v.to).forEach(function (n) {
      if (str(n['참여자ID']) !== pid) return;
      var other = str(n['종류']);
      if (dayKind ? isDayKind(other) : other === kind) {
        fail('이미 알린 날이 들어 있어요(' + Dates.label(Dates.normalize(n['시작일'])) + ' ' + other + '). 앞서 알린 것을 취소하거나 수행기관의 확인을 기다려 주세요.');
      }
    });
    if (dayKind) {
      var mine = data.entries.filter(function (e) { return str(e['참여자ID']) === pid; });
      var map = Attendance.groupPunches(data.punches);
      dates.forEach(function (d) {
        var hit = Attendance.entriesOn(mine, d).filter(function (e) { return Attendance.DAY_TYPES.indexOf(e['종류']) >= 0 || e['종류'] === Attendance.OFF_TYPE; })[0];
        if (hit) fail(Dates.label(d) + '은 수행기관이 이미 ' + C().ro(str(hit['종류'])) + ' 넣은 날이에요. 다르면 수행기관에 알려 주세요.');
        var g = map[pid + '|' + d];
        if (g && (g.ins.length || g.outs.length)) fail(Dates.label(d) + '은 출퇴근을 체크한 날이에요. 그날 체크를 지운 뒤에 알려 주세요.');
      });
    }
    dayLimit(c, data, w, 'notices', 1);
    var files = Array.isArray(p.files) ? p.files : [];
    if (files.length) dayLimit(c, data, w, 'files', files.length);
    if (files.length > MAX_FILES) fail('서류는 한 번에 ' + MAX_FILES + '개까지 붙일 수 있어요. 나머지는 “서류” 화면에서 올려 주세요.');
    // 파일을 모두 검사한 뒤에 저장한다(하나가 틀리면 아무것도 남기지 않게)
    files.forEach(function (f) {
      f = f && typeof f === 'object' ? f : {};
      if (Evidence.KINDS.indexOf(str(f.kind)) < 0 || str(f.kind) === '근무상황일지') fail('붙이는 서류가 무엇인지 골라 주세요.');
      Evidence.checkFile(f);
    });
    var id = 'Q' + c.randomId();
    files.forEach(function (f) {
      C().fileStore(c, data, { ym: v.from.slice(0, 7), person: person, siteId: c.site.id, kind: str(f.kind), link: id, file: f, state: '제출' });
    });
    c.repo.append('근태제출', [{
      '제출ID': id, '배치기관ID': c.site.id, '참여자ID': pid, '시작일': v.from, '종료일': v.to, '종류': kind, '분': v.minutes, '사유': v.reason,
      '제출자': C().who(c), '제출시각': C().stamp(c), '상태': '제출'
    }]);
    C().audit(c, '근태 알림', id + ' ' + name + ' ' + v.from + (v.to !== v.from ? '~' + v.to : ''), kind + (v.minutes ? ' ' + v.minutes + '분' : '') + ' · 사유: ' + v.reason + (files.length ? ' · 서류 ' + files.length + '건' : ''));
    return home(c, { ym: p.ym });
  }

  function noticeCancel(c, p) {
    var data = C().load(c);
    var n = (data.notices || []).filter(function (x) { return str(x['제출ID']) === str(p.id) && str(x['배치기관ID']) === c.site.id; })[0];
    if (!n) fail('알린 것을 찾을 수 없어요. 화면을 새로 고쳐 주세요.');
    if (str(n['상태']) !== '제출') fail('수행기관이 이미 확인한 알림은 취소할 수 없어요. 다르면 수행기관에 알려 주세요.');
    var at = C().stamp(c);
    c.repo.update('근태제출', n._row, { '상태': '취소', '처리자': C().who(c), '처리시각': at, '처리메모': '배치기관이 취소' });
    (data.evidence || []).forEach(function (e) {
      if (str(e['연결']) === str(n['제출ID']) && str(e['상태']) === '제출') { c.repo.update('증빙서류', e._row, { '상태': '취소', '처리자': C().who(c), '처리시각': at, '처리메모': '알림을 취소함' }); trash(c, e); }
    });
    C().audit(c, '근태 알림 취소', str(n['제출ID']) + ' ' + str(n['참여자ID']) + ' ' + Dates.normalize(n['시작일']), str(n['종류']));
    return home(c, { ym: p.ym });
  }

  // ── 서류 ─────────────────────────────

  function fileAdd(c, p) {
    var data = C().load(c);
    var w = win(c);
    var ym = C().needYm(p.ym);
    if (ym < Dates.ymAdd(w.cur, -12) || ym > Dates.ymAdd(w.cur, 2)) fail('연월을 확인해 주세요.');
    var person = sitePerson(c, data, p.pid, Dates.monthFirst(ym), Dates.monthLast(ym));
    var kind = str(p.kind);
    if (Evidence.KINDS.indexOf(kind) < 0) fail('무슨 서류인지 골라 주세요.');
    var link = C().linkCheck(data, str(person['참여자ID']), p.link, c.site.id);
    if (kind === '근무상황일지' && link) fail('근무상황일지는 달마다 한 사람에 한 건으로 올려 주세요.');
    // 서명받은 근무상황일지는 그 달 근무가 끝난 뒤의 것이다
    if (kind === '근무상황일지' && (ym > w.cur || (ym === w.cur && w.today < Dates.monthLast(ym)))) fail(C().monthName(ym) + ' 근무상황일지는 그 달 마지막 날부터 올릴 수 있어요.');
    var pid = str(person['참여자ID']);
    var used = (data.evidence || []).filter(function (e) { return str(e['참여자ID']) === pid && str(e['연월']) === ym && /^배치기관 /.test(str(e['올린이'])); }).length;
    if (used >= PERSON_MONTH_FILES) fail('이 달에 ' + str(person['이름']) + ' 님 서류를 너무 많이 올렸어요. 수행기관에 알려 주세요.');
    dayLimit(c, data, w, 'files', 1);
    C().fileStore(c, data, { ym: ym, person: person, siteId: c.site.id, kind: kind, link: link, file: p.file, state: '제출' });
    return home(c, { ym: p.view });
  }
  /** 오늘 이 기관이 쓴 양이 하루 한도를 넘지 않는지 본다(체크 줄·알림·서류). */
  function dayLimit(c, data, w, what, adding) {
    var by = C().who(c);
    var n = what === 'punches' ? data.punches.filter(function (r) { return str(r['입력자']) === by && str(r['서버시각']).slice(0, 10) === w.today; }).length
      : what === 'notices' ? (data.notices || []).filter(function (r) { return str(r['배치기관ID']) === c.site.id && str(r['제출시각']).slice(0, 10) === w.today; }).length
        : (data.evidence || []).filter(function (r) { return str(r['배치기관ID']) === c.site.id && /^배치기관 /.test(str(r['올린이'])) && str(r['올린시각']).slice(0, 10) === w.today; }).length;
    if (n + adding > DAY_LIMIT[what]) fail('오늘은 더 넣을 수 없어요(하루 한도). 내일 다시 하거나 수행기관에 알려 주세요.');
  }
  /** 수행기관이 확인하기 전에 뺀 서류는 드라이브 휴지통으로 보낸다(30일 동안은 되살릴 수 있다). 줄은 남는다. */
  function trash(c, e) {
    if (str(e['파일ID']) && c.files && typeof c.files.trash === 'function') {
      try { c.files.trash(str(e['파일ID'])); } catch (err) { /* 파일을 못 지워도 줄은 '취소'로 남는다 */ }
    }
  }
  /** 잘못 올린 서류를 뺀다. 수행기관이 확인하기 전에만. */
  function fileCancel(c, p) {
    var data = C().load(c);
    var e = (data.evidence || []).filter(function (x) { return str(x['서류ID']) === str(p.id) && str(x['배치기관ID']) === c.site.id; })[0];
    if (!e || !/^배치기관 /.test(str(e['올린이']))) fail('서류를 찾을 수 없어요. 화면을 새로 고쳐 주세요.');
    var eym = Dates.isYm(str(e['연월'])) ? str(e['연월']) : win(c).cur;
    sitePerson(c, data, str(e['참여자ID']), Dates.monthFirst(eym), Dates.monthLast(eym));
    if (str(e['상태']) !== '제출') fail('수행기관이 이미 확인한 서류는 뺄 수 없어요.');
    c.repo.update('증빙서류', e._row, { '상태': '취소', '처리자': C().who(c), '처리시각': C().stamp(c), '처리메모': '배치기관이 뺌' });
    trash(c, e);
    C().audit(c, '서류 뺌', str(e['서류ID']) + ' ' + str(e['연월']) + ' ' + str(e['참여자ID']), Evidence.LABEL[str(e['종류'])] || str(e['종류']));
    return home(c, { ym: p.view });
  }

  // ── 월 제출 ─────────────────────────────

  function monthSubmit(c, p) {
    var data = C().load(c);
    var w = win(c);
    var ym = C().needYm(p.ym);
    if (ym !== w.prev && ym !== w.cur) fail('지난달과 이번 달만 제출할 수 있어요.');
    var v = view(c, data, ym);
    if (!v.canSubmit.ok) fail(v.canSubmit.reasons.join(' '));
    c.repo.append('월제출', [{ '연월': ym, '배치기관ID': c.site.id, '제출자': C().who(c), '제출시각': C().stamp(c), '인원': v.canSubmit.people, '근무일': v.canSubmit.days }]);
    C().audit(c, '월 체크 제출', ym + ' ' + c.site.name, v.canSubmit.people + '명 · 근무 ' + v.canSubmit.days + '일');
    return home(c, { ym: ym });
  }

  // ── 근무상황일지(서명 받을 것) 열기 ─────────────────────────────

  /** 근무상황일지를 새 창으로 열 때 쓰는 10분짜리 표(그 달 것만). 주소에 확인번호를 넣지 않으려고 쓴다. */
  /**
   * 표는 서버만 아는 비밀값(ctx.secret)으로 만든다. 확인번호해시로 만들면 주소(키·표)만 가진 사람이
   * 확인번호 100만 개를 자기 컴퓨터에서 맞혀 볼 수 있다(틀린 횟수에 잡히지 않는다).
   * 링크를 새로 만들면(접속키해시가 바뀌면) 앞서 만든 표는 못 쓴다.
   */
  function docTicket(c, ym, exp) {
    var secret = typeof c.secret === 'function' ? str(c.secret()) : '';
    if (secret.length < 32) fail('아직 준비되지 않았어요. 수행기관에 알려 주세요.');
    return String(c.hash('doc|' + secret + '|' + c.site.id + '|' + c.site.keyHash + '|' + ym + '|' + exp));
  }
  function docLink(c, p) {
    var ym = C().needYm(p.ym);
    var exp = Math.floor(c.now / 60000) + 10;
    return { t: exp + '.' + docTicket(c, ym, exp), ym: ym };
  }
  /** 표(t)로 근무상황일지를 만든다. 자기 기관 참여자 것만. */
  function doc(ctx, p) {
    var row = siteByKey(ctx, p.k);
    var c = siteCtx(ctx, row);
    var m = /^(\d{6,12})\.([0-9a-f]{16,128})$/.exec(str(p.t));
    var nowMin = Math.floor(ctx.now / 60000);
    if (!m || +m[1] < nowMin) fail(DOC_OLD);
    var ym = C().needYm(p.ym);
    if (+m[1] > nowMin + 11 || m[2] !== docTicket(c, ym, m[1])) {
      // 만료 전인데 맞지 않는 표는 만든 것이다 — 확인번호를 맞혀 보는 길이 되지 않게 틀린 횟수에 넣는다
      var n = ctx.lock(function () { return bump(ctx, c.site.id); });
      fail(n >= MAX_FAIL ? LOCKED : DOC_OLD);
    }
    var data = C().load(c);
    var month = C().build(c, ym, data, false);
    var mine = {};
    sitePeople(c, data, month.first, month.last).forEach(function (x) { mine[str(x['참여자ID'])] = 1; });
    var pid = str(p.pid);
    if (pid && !mine[pid]) fail('이 기관의 참여자가 아니에요.');
    var copy = {};
    Object.keys(month).forEach(function (k) { copy[k] = month[k]; });
    copy.rows = month.rows.filter(function (r) { return mine[r.id]; });
    copy.snapshot = (month.snapshot || []).filter(function (r) { return mine[r.id]; });
    // 이름과 출퇴근 기록이 담긴 문서라, 연 것을 변경 기록에 남긴다
    // 같은 것을 잇달아 여는 것(새로 고침·인쇄)은 10분에 한 줄만 남긴다 — 변경 기록을 채워 버리지 못하게
    var target = ym + ' ' + c.site.name, what = pid ? pid : '기관 전체 ' + copy.rows.length + '명';
    var since = Dates.kst(ctx.now - 10 * 60000), sinceAt = since.date + ' ' + since.seconds;
    var seen = c.repo.all('감사로그').slice(-200).some(function (a) {
      return str(a['행동']) === '근무상황일지 열람' && str(a['대상']) === target && str(a['내용']) === what && str(a['시각']) >= sinceAt;
    });
    if (!seen) C().audit(c, '근무상황일지 열람', target, what);
    return Docs.worklog(copy, pid, { signing: C().today(c) });
  }

  var ACTIONS = {
    enter: enter, home: home, 'check.save': checkSave, 'check.clear': checkClear,
    'notice.add': noticeAdd, 'notice.cancel': noticeCancel, 'file.add': fileAdd, 'file.cancel': fileCancel,
    'month.submit': monthSubmit, 'doc.link': docLink
  };
  var WRITE = { enter: 1, 'check.save': 1, 'check.clear': 1, 'notice.add': 1, 'notice.cancel': 1, 'file.add': 1, 'file.cancel': 1, 'month.submit': 1 };

  function handle(ctx, action, payload) {
    var fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
    if (!fn) fail('알 수 없는 요청이에요.');
    var p = payload && typeof payload === 'object' ? payload : {};
    // 확인번호 대조는 잠근 채로, 방금 다시 읽은 값으로 한다 — 동시에 여러 번 보내도 틀린 횟수가 하나씩 쌓이고 5번이면 막힌다
    var who = ctx.lock(function () {
      forget(ctx);
      var w = identify(ctx, p);
      if (w.wrong) return { fails: bump(ctx, str(w.wrong['배치기관ID'])) };
      return w;
    });
    if (who.fails) fail(who.fails >= MAX_FAIL ? LOCKED : '확인번호가 맞지 않아요. ' + (MAX_FAIL - who.fails) + '번 더 틀리면 잠겨요.');
    if (!WRITE[action]) return fn(siteCtx(ctx, who.site), p);
    return ctx.lock(function () {
      forget(ctx); // 잠그기 전에 읽은 것은 버리고 다시 확인한다
      var again = identify(ctx, p);
      if (!again.site) fail(BAD_LINK);
      return fn(siteCtx(ctx, again.site), p);
    });
  }

  return { handle: handle, doc: doc, keyHash: keyHash, pinHash: pinHash, MAX_FAIL: MAX_FAIL, KINDS: KINDS, ACTIONS: ACTIONS };
})();
