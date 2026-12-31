/**
 * 날짜 도우미.
 * 날짜는 모두 'YYYY-MM-DD' 문자열, 연월은 'YYYY-MM', 시각은 'HH:MM'.
 * 서버 시각(ms)은 서울 시간(UTC+9, 일광절약시간 없음)으로 바꿔 쓴다.
 */
var Dates = (function () {
  var DAY = 86400000;
  var KST = 9 * 3600000;
  var DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toMs(ymd) {
    var p = String(ymd).split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]);
  }
  function fromMs(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  /** 실제로 있는 날짜만 참 (2027-02-30, 2027-00-10 은 거짓) */
  function isYmd(s) {
    s = String(s);
    if (!/^(19|20)\d{2}-\d{2}-\d{2}$/.test(s)) return false;
    return fromMs(toMs(s)) === s;
  }
  function isYm(s) { return /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(String(s)); }
  function add(ymd, n) { return fromMs(toMs(ymd) + n * DAY); }
  function dow(ymd) { return new Date(toMs(ymd)).getUTCDay(); }
  function diff(a, b) { return Math.round((toMs(b) - toMs(a)) / DAY); }
  function monthFirst(ym) { return ym + '-01'; }
  function monthLast(ym) {
    var p = ym.split('-');
    return fromMs(Date.UTC(+p[0], +p[1], 0));
  }
  function range(from, to) {
    var out = [];
    for (var d = from; d <= to; d = add(d, 1)) out.push(d);
    return out;
  }
  function ymAdd(ym, n) {
    var p = ym.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1 + n, 1));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1);
  }
  /** n개월 뒤 같은 날(없는 날이면 그 달 말일): 1.31 + 1개월 = 2.28 */
  function addMonths(ymd, n) {
    var p = ymd.split('-');
    var ym = ymAdd(p[0] + '-' + p[1], n);
    var last = monthLast(ym);
    var d = ym + '-' + p[2];
    return d > last ? last : d;
  }
  /** 그 주의 주휴일(일요일). 일요일이면 그날 */
  function sundayOnOrAfter(ymd) { return add(ymd, (7 - dow(ymd)) % 7); }
  /** 서버 시각(ms) → 서울 날짜·시각 */
  function kst(ms) {
    var d = new Date(ms + KST);
    var h = d.getUTCHours();
    var m = d.getUTCMinutes();
    return {
      date: fromMs(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())),
      time: pad(h) + ':' + pad(m),
      seconds: pad(h) + ':' + pad(m) + ':' + pad(d.getUTCSeconds()),
      minutes: h * 60 + m
    };
  }
  function timeToMin(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim());
    if (!m || +m[2] > 59) return null;
    return (+m[1]) * 60 + (+m[2]);
  }
  function minToTime(min) { return pad(Math.floor(min / 60)) + ':' + pad(min % 60); }
  /** '2027-02-04' → '2.4(목)' */
  function label(ymd) {
    var p = ymd.split('-');
    return (+p[1]) + '.' + (+p[2]) + '(' + DOW_KO[dow(ymd)] + ')';
  }
  /** 셀에 Date가 들어온 경우(사람이 직접 입력)도 문자열로 맞춘다. */
  /** 시트 칸 값 → 'YYYY-MM-DD'. 손으로 적은 '2027. 1. 5', '2027/1/5', '2027.01.05.' 도 읽는다. 날짜가 아니면 그대로 돌려준다. */
  function normalize(v) {
    if (v instanceof Date) {
      // 서울의 옛 시차(1954~61년 +8:30, 1987~88년 서머타임)까지 맞게 읽는다 — 9시간만 더하면 그때 생년월일이 하루 어긋난다
      try {
        var parts = {};
        new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
          .formatToParts(v).forEach(function (x) { parts[x.type] = x.value; });
        var iso = parts.year + '-' + parts.month + '-' + parts.day;
        if (isYmd(iso)) return iso;
      } catch (e) { /* Intl 을 못 쓰면 아래 계산으로 */ }
      return fromMs(v.getTime() + KST - (v.getTime() + KST) % DAY);
    }
    if (typeof v === 'string') {
      var m = /^\s*((?:19|20)\d{2})\s*[.\-\/]\s*(\d{1,2})\s*[.\-\/]\s*(\d{1,2})\s*\.?\s*$/.exec(v);
      if (m) {
        var s = m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]);
        if (isYmd(s)) return s;
      }
    }
    return v;
  }

  return {
    DOW_KO: DOW_KO, pad: pad, isYmd: isYmd, isYm: isYm, add: add, dow: dow, diff: diff,
    monthFirst: monthFirst, monthLast: monthLast, range: range, ymAdd: ymAdd, addMonths: addMonths, sundayOnOrAfter: sundayOnOrAfter, kst: kst,
    timeToMin: timeToMin, minToTime: minToTime, label: label, normalize: normalize
  };
})();
