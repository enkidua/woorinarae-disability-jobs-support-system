/**
 * 참여자별 근무일정.
 * '근무일정' 시트: 참여자ID, 적용시작일, 월, 화, 수, 목, 금, 토, 일
 * 칸 값 예: '09:00-13:00' / '09:00-18:00 휴게60' / '4'(시간만) / 빈칸(쉬는 날)
 */
var Schedule = (function () {
  var COLS = ['일', '월', '화', '수', '목', '금', '토']; // 인덱스 = 요일 번호

  function parseCell(v) {
    if (v === null || v === undefined) return null;
    var s = String(v).trim();
    if (!s || s === '-' || s === '휴무') return null;
    if (/^\d+(\.\d+)?$/.test(s)) {
      var h = Number(s);
      return h > 0 && h <= 12 ? { start: '', end: '', hours: h, rest: null, waive: false } : null;
    }
    var m = /^(\d{1,2}:\d{2})\s*[-~]\s*(\d{1,2}:\d{2})(?:\s*휴게\s*(?:(\d+)\s*분?|(없음|미이용|생략)))?$/.exec(s);
    if (!m) throw new Error('근무일정 형식을 알 수 없습니다: "' + s + '" (예: 09:00-13:30 휴게30)');
    var a = Dates.timeToMin(m[1]);
    var b = Dates.timeToMin(m[2]);
    if (a === null || b === null || b > 24 * 60) throw new Error('근무일정 시각이 맞지 않습니다: "' + s + '"');
    var rest = m[3] ? Number(m[3]) : 0;
    var waive = !!m[4]; // 2027 개정: 4시간 근로자가 휴게시간 미이용을 명시적으로 요청한 경우
    var hours = (b - a - rest) / 60;
    if (!(hours > 0)) throw new Error('근무일정 시간이 맞지 않습니다: "' + s + '"');
    return { start: Dates.minToTime(a), end: Dates.minToTime(b), hours: Math.round(hours * 100) / 100, rest: rest, waive: waive };
  }

  /** 시트 행 → { 참여자ID: [{from, days:[일..토]}] } (적용시작일 오름차순) */
  function index(rows) {
    var map = {};
    (rows || []).forEach(function (r) {
      var pid = String(r['참여자ID'] || '').trim();
      var from = Dates.normalize(r['적용시작일']);
      if (!pid) return;
      if (!Dates.isYmd(from)) { (map['!bad'] = map['!bad'] || []).push({ pid: pid, value: String(from) }); return; }
      var list = map[pid] = map[pid] || [];
      list.errors = list.errors || [];
      var days = COLS.map(function (c) {
        try { return parseCell(r[c]); } catch (e) { list.errors.push(from + ' ' + c + '요일: ' + e.message); return null; }
      });
      list.push({ from: from, days: days });
    });
    Object.keys(map).forEach(function (k) {
      if (k === '!bad') return; // 적용시작일을 읽을 수 없는 줄
      var errors = map[k].errors;
      // 같은 적용시작일이면 나중에 넣은 줄이 이긴다(고쳐 넣기)
      map[k] = map[k].map(function (x, i) { x.i = i; return x; }).sort(function (a, b) { return a.from < b.from ? -1 : a.from > b.from ? 1 : a.i - b.i; });
      map[k].errors = errors;
    });
    return map;
  }

  /** 그날 적용되는 줄. 첫 줄의 적용시작일보다 앞선 날은 첫 줄을 쓴다. */
  function rowOn(list, ymd) {
    if (!list || !list.length) return null;
    var cur = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].from <= ymd) cur = list[i]; else break;
    }
    return cur || list[0];
  }
  function dayOf(list, ymd) {
    var cur = rowOn(list, ymd);
    return cur ? cur.days[Dates.dow(ymd)] : null;
  }
  /** 한 줄(주간 일정)의 주 소정근로시간 */
  function rowHours(row) {
    var sum = 0;
    row.days.forEach(function (d) { if (d) sum += d.hours; });
    return Math.round(sum * 100) / 100;
  }

  function hoursOn(list, ymd) {
    var d = dayOf(list, ymd);
    return d ? d.hours : 0;
  }

  /** 일정표를 사람이 읽는 문장으로: '월·화·수·목·금 09:00-13:30 휴게30분(4시간)' — 같은 일정 요일은 묶는다 */
  function describe(list, ymd) {
    if (!list || !list.length) return '';
    var order = [1, 2, 3, 4, 5, 6, 0];
    var groups = [];
    order.forEach(function (i) {
      var d = dayOf(list, Dates.add(ymd, (i - Dates.dow(ymd) + 7) % 7));
      if (!d) return;
      var text = d.start ? d.start + '-' + d.end + (d.rest ? ' 휴게' + d.rest + '분' : (d.waive ? ' 휴게없음' : '')) + '(' + d.hours + '시간)' : d.hours + '시간';
      var g = groups.filter(function (x) { return x.text === text; })[0];
      if (g) g.days.push(COLS[i]); else groups.push({ text: text, days: [COLS[i]] });
    });
    return groups.map(function (g) { return g.days.join('·') + ' ' + g.text; }).join(' / ');
  }

  /**
   * 지침: 4시간 이상이면 근로시간 도중 30분 이상, 8시간 이상이면 1시간 이상 휴게(근로기준법 제54조).
   * 근무요일마다 근무시간과 휴게시간을 적어야 한다.
   */
  function restProblems(list) {
    var out = [];
    if (!list || !list.length) return out;
    var cur = list[list.length - 1];
    cur.days.forEach(function (d, i) {
      if (!d) return;
      if (d.rest === null) out.push(COLS[i] + ' 근무시간(시작·끝)이 적혀 있지 않아요');
      else if (d.hours >= 8 && d.rest < 60) out.push(COLS[i] + ' ' + d.hours + '시간 근무에 휴게 ' + d.rest + '분 — 1시간 이상 필요');
      else if (d.hours === 4 && d.waive) return; // 본인이 휴게시간 미이용을 요청(2027 개정) — 요청 서류 보관
      else if (d.hours >= 4 && d.rest < 30) out.push(COLS[i] + ' ' + d.hours + '시간 근무에 휴게 ' + d.rest + '분 — 30분 이상 필요' + (d.hours === 4 ? ' (본인이 미이용을 요청했으면 “휴게없음”으로 적기)' : ''));
    });
    return out;
  }

  /** ymd부터 7일 동안의 소정근로시간 합 */
  function weeklyHours(list, ymd) {
    var sum = 0;
    for (var i = 0; i < 7; i++) sum += hoursOn(list, Dates.add(ymd, i));
    return Math.round(sum * 100) / 100;
  }

  return { COLS: COLS, parseCell: parseCell, index: index, rowOn: rowOn, rowHours: rowHours, dayOf: dayOf, hoursOn: hoursOn, describe: describe, restProblems: restProblems, weeklyHours: weeklyHours };
})();
