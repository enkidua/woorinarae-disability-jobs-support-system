/**
 * 하루 근태 만들기.
 * 출퇴근 원본(배치기관 담당자의 체크, 고치지 않음) + 수행기관 근태 입력(취소만 가능) + 휴일 + 근무일정 → 날짜별 상태와 '확인 필요'.
 *
 * - 출근은 그날 가장 먼저 넣은 기록, 퇴근은 가장 나중에 넣은 기록 ('취소' 처리된 기록은 뺀다).
 * - 담당자가 넣은 날 단위 입력(연가·병가·결근 등)이 있으면 그것이 우선한다.
 * - 체크 방식이 '수기'(종이 근무상황일지)인 참여자는 입력이 없으면 근무로 본다.
 */
var Attendance = (function () {
  var DAY_TYPES = ['근무', '결근', '연가', '병가', '공가', '특별휴가', '휴직'];
  var MIN_TYPES = ['지각', '조퇴', '외출'];
  var TIME_TYPES = ['출근시각', '퇴근시각'];
  // 복지일자리(월 56시간까지)에서 그 달 근무하지 않는 날. 근무일이 아니게 되므로 임금도 결근도 없다.
  // 월 임금을 받는 유형에는 쓰지 않는다(결근 공제를 피하는 데 쓰이지 않게).
  var OFF_TYPE = '휴무';
  var FLAG_TEXT = {
    NO_RECORD: '출퇴근 기록이 없어요',
    NO_OUT: '퇴근 기록이 없어요',
    NO_IN: '출근 기록이 없어요',
    OFF_PUNCH: '근무 없는 날로 넣었는데 출퇴근 기록이 있어요',
    MIN_CHECK: '지각·조퇴 분을 확인해 주세요'
  };
  // 기록으로 잡힌 지각·조퇴가 이만큼 길고 그날 휴게시간이 있으면, 휴게시간이 걸쳐 있는지 담당자가 분을 정한다
  var REST_CHECK_MIN = 60;

  /** 확인 방식은 둘뿐이다: 배치기관(화면에서 체크) · 수기(종이 근무상황일지). 빈칸이나 옛 값('앱')은 배치기관으로 본다. */
  function methodName(v) { return String(v || '').trim() === '수기' ? '수기' : '배치기관'; }
  /** '수기~2027-03-14;배치기관~2027-06-30' → 그 날짜까지 쓰던 방식 목록 */
  function methodHistory(p) {
    return String(p['체크방식이력'] || '').split(';').map(function (x) {
      var m = /^\s*(앱|배치기관|수기)~(\d{4}-\d{2}-\d{2})\s*$/.exec(x);
      return m ? { method: methodName(m[1]), until: m[2] } : null;
    }).filter(Boolean).sort(function (a, b) { return a.until < b.until ? -1 : 1; });
  }
  function methodOn(hist, current, date) {
    for (var i = 0; i < hist.length; i++) if (date <= hist[i].until) return hist[i].method;
    return current;
  }
  /** 'S001~2027-02-28;S002~2027-05-31' → 그 날짜까지 일하던 배치기관 목록 (배치기관을 옮긴 사람) */
  function siteHistory(p) {
    return String(p['배치기관이력'] || '').split(';').map(function (x) {
      var m = /^\s*([^~;]*)~(\d{4}-\d{2}-\d{2})\s*$/.exec(x);
      return m ? { site: m[1].trim(), until: m[2] } : null;
    }).filter(Boolean).sort(function (a, b) { return a.until < b.until ? -1 : 1; });
  }
  /** 그 날짜에 일한 배치기관ID */
  function siteOn(p, date) {
    var hist = siteHistory(p);
    for (var i = 0; i < hist.length; i++) if (date <= hist[i].until) return hist[i].site;
    return String(p['배치기관ID'] || '').trim();
  }
  /** from~to 가운데(참여 기간 안) 하루라도 그 배치기관에서 일했는가 */
  function siteDuring(p, siteId, from, to) {
    var a = Dates.normalize(p['참여시작일']);
    var b = Dates.normalize(p['참여종료일']);
    if (Dates.isYmd(a) && a > from) from = a;
    if (Dates.isYmd(b) && b < to) to = b;
    if (!Dates.isYmd(from) || !Dates.isYmd(to) || from > to) return false;
    var hist = siteHistory(p);
    if (!hist.length) return String(p['배치기관ID'] || '').trim() === siteId;
    // 구간마다: (앞 구간 끝 다음날 ~ 이 구간 끝) 동안 hist[i].site
    var prev = '0000-01-01';
    for (var i = 0; i < hist.length; i++) {
      if (hist[i].site === siteId && hist[i].until >= from && prev <= to) return true;
      prev = Dates.add(hist[i].until, 1);
    }
    return String(p['배치기관ID'] || '').trim() === siteId && prev <= to;
  }

  function isCanceled(e) { return !!String(e['취소시각'] || '').trim(); }
  function byTime(a, b) {
    var x = String(a['서버시각'] || a['입력시각'] || '');
    var y = String(b['서버시각'] || b['입력시각'] || '');
    return x < y ? -1 : x > y ? 1 : 0;
  }

  /** 출퇴근 원본 → { 'P001|2027-02-03': {ins:[], outs:[]} } (취소된 기록 제외) */
  function groupPunches(punches) {
    var canceled = {};
    (punches || []).forEach(function (p) {
      if (p['종류'] === '취소' && p['대상기록ID']) canceled[p['대상기록ID']] = true;
    });
    var map = {};
    (punches || []).slice().sort(byTime).forEach(function (p) {
      if (canceled[p['기록ID']] || (p['종류'] !== '출근' && p['종류'] !== '퇴근')) return;
      var key = p['참여자ID'] + '|' + Dates.normalize(p['날짜']);
      var g = map[key] = map[key] || { ins: [], outs: [] };
      (p['종류'] === '출근' ? g.ins : g.outs).push(p);
    });
    return map;
  }

  function entriesOn(entries, date) {
    return (entries || []).filter(function (e) {
      if (isCanceled(e)) return false;
      var a = Dates.normalize(e['시작일']);
      var b = Dates.normalize(e['종료일']) || a;
      return a <= date && date <= b;
    }).sort(byTime);
  }

  function last(list, types) {
    var hit = null;
    list.forEach(function (e) { if (types.indexOf(e['종류']) >= 0) hit = e; });
    return hit;
  }

  /**
   * @param o { participant, scheduleList, holidays:{date:name}, punchMap, entries(참여자 것만), from, to, today }
   */
  function buildDays(o) {
    var p = o.participant;
    var pid = p['참여자ID'];
    var start = Dates.normalize(p['참여시작일']) || '0000-01-01';
    var end = Dates.normalize(p['참여종료일']) || '9999-12-31';
    var current = methodName(p['체크방식']);
    var hist = methodHistory(p);
    var today = o.today || '9999-12-31';
    var canOff = String(p['사업유형'] || '').trim() === '복지';

    return Dates.range(o.from, o.to).map(function (date) {
      var method = methodOn(hist, current, date);
      var sched = Schedule.dayOf(o.scheduleList, date);
      var hours = sched ? sched.hours : 0;
      var inP = date >= start && date <= end;
      var holiday = o.holidays[date] || '';
      var g = o.punchMap[pid + '|' + date] || { ins: [], outs: [] };
      var list = entriesOn(o.entries, date);
      var dayEntry = last(list, DAY_TYPES);
      var inFix = last(list, ['출근시각']);
      var outFix = last(list, ['퇴근시각']);
      var punchIn = g.ins.length ? g.ins[0]['시각'] : '';
      var punchOut = g.outs.length ? g.outs[g.outs.length - 1]['시각'] : '';
      var day = {
        date: date, label: Dates.label(date), hours: hours,
        start: sched ? sched.start : '', end: sched ? sched.end : '', rest: sched ? Number(sched.rest) || 0 : 0,
        inP: inP, holiday: holiday, status: '', source: '',
        in: inFix ? inFix['시각'] : punchIn, out: outFix ? outFix['시각'] : punchOut,
        punchIn: punchIn, punchOut: punchOut,
        lateMin: 0, earlyMin: 0, extraMin: 0, minuteNote: '', flags: [], entryIds: list.map(function (e) { return e['입력ID']; })
      };
      if (inFix || outFix) day.source = '시각 정정';

      if (!inP) { day.status = hours > 0 ? '미참여' : ''; return day; }
      if (hours > 0 && canOff && last(list, [OFF_TYPE])) {
        day.hours = 0; day.start = ''; day.end = ''; day.off = true;
        day.status = '휴무';
        day.source = '근무 없는 날(근태 입력)';
        if (punchIn || punchOut) day.flags.push(flag('OFF_PUNCH', day));
        return day;
      }
      if (hours <= 0) {
        day.status = '휴무';
        if (punchIn || punchOut) day.minuteNote = '근무일이 아닌 날 기록';
        return day;
      }

      // 근무일이 유급휴일과 겹치면 근로 의무가 없다(지침). 결근·연가를 넣어도 휴일이 우선한다. 휴직 중만 예외.
      if (holiday && !(dayEntry && dayEntry['종류'] === '휴직')) {
        day.status = '유급휴일';
        day.source = holiday + (dayEntry ? ' · ' + dayEntry['종류'] + ' 입력은 휴일이라 적용하지 않음' : '');
      } else if (dayEntry) {
        day.status = dayEntry['종류'];
        day.source = '근태 입력';
      } else if (date > today) {
        day.status = '예정';
      } else if (method === '수기') {
        day.status = '근무';
        day.source = '종이 근무상황일지';
      } else if (day.in && day.out) {
        day.status = '근무';
        // 그날이 지난 뒤에 넣은 체크는 표시해 둔다(수행기관이 볼 수 있게)
        var later = [g.ins[0], g.outs[g.outs.length - 1]].some(function (x) { return x && /^나중/.test(String(x['비고'] || '')); });
        day.source = day.source || ('배치기관 체크' + (later ? ' · 나중에 넣음' : ''));
      } else if (date === today) {
        day.status = day.in ? '근무 중' : '오늘';
      } else if (day.in) {
        day.status = '근무';
        day.flags.push(flag('NO_OUT', day));
      } else if (day.out) {
        day.status = '근무';
        day.flags.push(flag('NO_IN', day));
      } else {
        day.status = '확인 필요';
        day.flags.push(flag('NO_RECORD', day));
      }

      // 지각·조퇴: 기록 기준 자동 계산. 담당자가 분을 넣었으면 그 값을 쓴다.
      if (day.status === '근무' || day.status === '근무 중') {
        var autoLate = 0, autoEarly = 0;
        if (day.start && day.in) autoLate = Math.max(0, Dates.timeToMin(day.in) - Dates.timeToMin(day.start));
        if (day.end && day.out) autoEarly = Math.max(0, Dates.timeToMin(day.end) - Dates.timeToMin(day.out));
        var lateE = list.filter(function (e) { return e['종류'] === '지각'; });
        var earlyE = list.filter(function (e) { return e['종류'] === '조퇴'; });
        var outE = list.filter(function (e) { return e['종류'] === '외출'; });
        day.lateMin = lateE.length ? Number(lateE[lateE.length - 1]['분'] || 0) : autoLate;
        day.earlyMin = earlyE.length ? Number(earlyE[earlyE.length - 1]['분'] || 0) : autoEarly;
        // 기록으로만 잡힌 지각·조퇴(근태 입력 없음) — 근태 신청서를 받아야 한다
        day.autoLate = !lateE.length && autoLate > 0;
        day.autoEarly = !earlyE.length && autoEarly > 0;
        day.extraMin = outE.reduce(function (s, e) { return s + Number(e['분'] || 0); }, 0);
        // 기록에서 잡은 분은 시계 차이라서 휴게시간이 들어 있을 수 있고, 외출과 같은 시간을 두 번 셀 수 있다.
        // 그런 날은 담당자가 지각·조퇴 분을 넣어 정하게 하고(확인 필요), 어떤 경우에도 그날 근무시간보다 많이 빼지 않는다.
        if (day.status === '근무') {
          var dayMin = Math.round(day.hours * 60);
          var total = day.lateMin + day.earlyMin + day.extraMin;
          var why = [];
          if (day.rest > 0 && ((day.autoLate && autoLate >= REST_CHECK_MIN) || (day.autoEarly && autoEarly >= REST_CHECK_MIN))) {
            why.push('기록상 ' + (day.autoLate ? '지각 ' + autoLate + '분' : '') + (day.autoLate && day.autoEarly ? ' · ' : '') + (day.autoEarly ? '조퇴 ' + autoEarly + '분' : '') +
              '에 휴게시간(' + day.rest + '분)이 들어 있을 수 있어요');
          }
          if ((day.autoLate || day.autoEarly) && day.extraMin > 0) {
            why.push('기록상 ' + (day.autoLate ? '지각과' : '조퇴와') + ' 외출 ' + day.extraMin + '분이 함께 있어 같은 시간을 두 번 뺄 수 있어요 — 같은 시간이면 외출 입력을 취소하고, 따로 나간 것이면 ' + (day.autoLate ? '지각' : '조퇴') + ' 분을 넣어 주세요');
          }
          if (total > dayMin) why.push('지각·조퇴·외출을 합친 ' + total + '분이 그날 근무시간 ' + dayMin + '분보다 길어요');
          if (why.length) {
            var f = flag('MIN_CHECK', day);
            f.text = why.join(' · ') + '. 실제로 빠진 분을 넣어 주세요(하루를 다 쉬었으면 결근·연가로).';
            f.minutes = { late: day.lateMin, early: day.earlyMin, extra: day.extraMin, day: dayMin };
            day.flags.push(f);
          }
          if (total > dayMin) {
            var over = total - dayMin;
            ['extraMin', 'earlyMin', 'lateMin'].forEach(function (k) { var cut = Math.min(day[k], over); day[k] -= cut; over -= cut; });
          }
        }
        var notes = [];
        if (day.lateMin) notes.push('지각 ' + day.lateMin + '분');
        if (day.earlyMin) notes.push('조퇴 ' + day.earlyMin + '분');
        if (day.extraMin) notes.push('외출 ' + day.extraMin + '분');
        day.minuteNote = notes.join(' · ');
      }
      return day;
    });
  }

  function flag(code, day) {
    return { code: code, date: day.date, label: day.label, text: FLAG_TEXT[code] };
  }

  return {
    DAY_TYPES: DAY_TYPES, MIN_TYPES: MIN_TYPES, TIME_TYPES: TIME_TYPES, OFF_TYPE: OFF_TYPE,
    groupPunches: groupPunches, buildDays: buildDays, entriesOn: entriesOn, methodHistory: methodHistory, methodOn: methodOn, methodName: methodName,
    siteHistory: siteHistory, siteOn: siteOn, siteDuring: siteDuring
  };
})();
