/**
 * 연가·병가 사용 현황 (지침 Ⅱ-복무).
 * - 연가(일반형·특화형): 1개월 개근하면 다음 달(1년 미만 계약자는 개근한 다음 날)에 1일 발생.
 *   1.1~12.31 계약자는 최대 11일. 중도 참여자는 최대일수가 더 적다. 복지일자리는 연가가 없다.
 * - 발생분을 넘는 연가는 '당겨쓰기'(미발생 잔여의 30%, 7~8월 50%) 범위에서만 가능하므로 알려 준다.
 * - 당겨쓴 연가가 결근 등으로 끝내 발생하지 않으면 그 연가일은 결근일이 된다.
 *   결근일에 지급된 임금과 그 주 주휴수당을 마지막 달 임금에서 뺀다(지침 예: 12월에 하루 결근 → 10일만 발생 → 2일분 차감).
 *   → 결근·휴직이 있는 기간(1개월 단위)마다 연가 1일이 발생하지 않는 것으로 계산한다(마지막 기간 포함).
 * - 지각·조퇴를 연가에서 빼기로 한 시간은 누계해서 1일 근로시간(전일제 8·시간제 4·특화형 5)마다 연가 1일로 친다.
 *   남은 연가가 없으면 연가에서 뺄 수 없고 임금에서 공제한다.
 * - 병가(유급)는 인정 범위 10일.
 */
var Leave = (function () {
  var SICK_LIMIT = 10;

  /**
   * @param o {
   *   type, start, end, year(숫자), asOf(대상 월 말일), final(그 해 참여의 마지막 달인지),
   *   days: [{date, status, inP, hours}] (그 해 1.1 ~ asOf),
   *   lateMinutes: 연가에서 빼기로 한 지각·조퇴 누계(분, 그 해 asOf까지)
   * }
   */
  function summary(o) {
    var ys = o.year + '-01-01';
    var ye = o.year + '-12-31';
    var start = o.start && o.start > ys ? o.start : ys;
    var end = o.end && o.end < ye ? o.end : ye;
    var dayHours = Rates.DAY_HOURS[o.type] || null;
    var by = {};
    var used = 0, sick = 0;
    var leaveDates = [];
    (o.days || []).forEach(function (d) {
      if (d.date < ys || d.date > o.asOf || !d.inP || !(d.hours > 0)) return;
      by[d.date] = d.status;
      if (d.status === '연가') { used++; leaveDates.push(d.date); }
      if (d.status === '병가') sick++;
    });
    leaveDates.sort();
    var out = {
      applies: !!dayHours, final: !!o.final, used: used, lateMinutes: o.lateMinutes || 0, lateDays: 0, usedTotal: used, usedExact: used,
      accrued: 0, max: 0, finalAccrued: 0, sickUsed: sick, sickLimit: SICK_LIMIT, sickOver: sick > SICK_LIMIT,
      over: false, overExact: false, ahead: false, excessDates: [], excessMinutes: 0
    };
    if (!dayHours) {
      out.over = used > 0; // 복지일자리는 연가가 없다
      return out;
    }
    var dayMin = dayHours * 60;
    out.lateDays = Math.floor(out.lateMinutes / dayMin);
    out.usedTotal = used + out.lateDays;
    out.usedExact = used + out.lateMinutes / dayMin;

    // 발생 기간: 1.1 시작이면 달력 월, 아니면 참여 시작일부터 1개월씩
    var fullYear = start === ys;
    var lost = 0; // 결근·휴직이 있어 연가가 생기지 않는 기간 수
    for (var k = 1; k <= 12; k++) {
      var pStart = fullYear ? Dates.addMonths(ys, k - 1) : Dates.addMonths(start, k - 1);
      var grant = fullYear ? Dates.addMonths(ys, k) : Dates.addMonths(start, k);
      if (pStart > end) break;
      var granted = grant <= end; // 발생하는 날에 참여 중이어야 한다
      if (granted) out.max++;
      if (pStart > o.asOf) continue; // 아직 오지 않은 기간
      var pEnd = Dates.add(grant, -1);
      if (pEnd > end) pEnd = end;
      if (pEnd > o.asOf) pEnd = o.asOf;
      var perfect = true;
      for (var d = pStart; d <= pEnd; d = Dates.add(d, 1)) {
        if (Payroll.UNPAID[by[d]]) { perfect = false; break; }
      }
      if (!perfect) lost++;
      if (granted && grant <= o.asOf && perfect) out.accrued++;
    }
    out.finalAccrued = Math.max(0, out.max - lost);
    out.over = out.usedTotal > out.max;
    out.overExact = out.usedExact > out.max + 1e-9;
    out.ahead = !out.over && out.usedTotal > out.accrued;
    if (o.final) {
      // 마지막 달: 끝내 발생하지 않은 연가로 쉰 날(나중에 쓴 날부터)과 연가 없이 뺀 지각·조퇴 시간
      var ex = Math.max(0, used - out.finalAccrued);
      out.excessDates = ex ? leaveDates.slice(-ex) : [];
      var room = Math.max(0, out.finalAccrued - used) * dayMin;
      out.excessMinutes = Math.max(0, out.lateMinutes - room);
    }
    return out;
  }

  function text(l) {
    if (!l) return '';
    var parts = [];
    if (l.applies) {
      parts.push('연가 ' + l.usedTotal + '일 사용 · 발생 ' + (l.final ? l.finalAccrued : l.accrued) + '일 · 최대 ' + l.max + '일' +
        (l.lateDays ? ' (지각·조퇴 누계 ' + l.lateMinutes + '분 = ' + l.lateDays + '일 포함)' : (l.lateMinutes ? ' · 지각·조퇴 누계 ' + l.lateMinutes + '분' : '')));
    }
    parts.push('병가 ' + l.sickUsed + ' / ' + l.sickLimit + '일');
    return parts.join(' · ');
  }

  return { summary: summary, text: text, SICK_LIMIT: SICK_LIMIT };
})();
