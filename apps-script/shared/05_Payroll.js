/**
 * 월 보수(세전) 계산 엔진 — 일반형(전일제·시간제)·특화형·복지일자리.
 *
 * 지침 산식(2026 본문 / 2027 서식21):
 *   월 임금 − {근로시간당 1일 임금액 × (결근일 + 미근로일)} − (주휴 1일분 × 미발생 주휴일)
 *   = 월 임금 − 시급 × (C 미근로시간 + D 미주휴시간)
 * - 주휴일은 그 주 소정근로일을 개근했을 때만 생긴다.
 *   · 중도참여 주: 참여일 이후 소정근로일을 개근하면 생긴다.
 *   · 중도종료 주: 종료일 뒤에 그 주 소정근로일이 남아 있으면 생기지 않는다.
 * - 참여 전·종료 후의 소정근로일은 공휴일이어도 미근로일로 센다.
 * - 월 근로일수가 5일 이하이면 1일 임금액 × (근로일수 + 주휴일수)로 계산한다.
 * - 지각·조퇴·외출을 임금에서 빼기로 한 시간은 미근로시간(C)에 넣는다(주휴에는 영향 없음).
 * - 복지일자리는 근로시간(A) × 시급.
 * - 1일 임금액·주휴 1일분은 10원 미만을 올린다. 지침 예시: 3.8시간 × 10,320 = 39,216 → 39,220원,
 *   4.7시간 × 10,320 = 48,504 → 48,510원(특화형 12월).
 * - 지각·조퇴 공제액은 10원 미만을 버린다(일하지 않은 시간보다 더 빼지 않도록).
 */
var Payroll = (function () {
  // '확인 필요'·'예정'·'오늘'·'근무 중'은 초안에서 근무로 본다(마감 전에 모두 확정해야 함).
  var PAID = { '근무': 1, '유급휴일': 1, '연가': 1, '병가': 1, '공가': 1, '특별휴가': 1, '확인 필요': 1, '예정': 1, '오늘': 1, '근무 중': 1 };
  var UNPAID = { '결근': 1, '휴직': 1 };

  function ceil10(x) { return Math.ceil(x / 10 - 1e-9) * 10; }
  function floor10(x) { return Math.floor(x / 10 + 1e-9) * 10; }
  function round1(x) { return Math.round(x * 10 + 1e-9) / 10; }
  function money(hours, hourly) { return ceil10(hours * hourly); }
  function won(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function hrs(n) { return String(Math.round(n * 100) / 100); }

  /**
   * @param {Object} o
   *   ym, type, rate:{hourly, monthly, hourlyOnly}, start, end,
   *   hoursOn(date) → 소정근로시간(0이면 근무일 아님),
   *   statusOn(date) → '근무'|'유급휴일'|'연가'|'병가'|'공가'|'특별휴가'|'결근'|'휴직'|…,
   *   rate.weekly(있으면 주휴 1일분의 기준이 되는 주 소정근로시간),
   *   weeklyHolidayDow(기본 0=일요일), deductMinutes(임금에서 뺄 지각·조퇴·외출 분),
   *   extra: [{kind, hours, amount, dates}] 이 달 임금에서 더 빼는 금액(마지막 달의 연가 초과 사용 정산)
   */
  function compute(o) {
    var first = Dates.monthFirst(o.ym);
    var last = Dates.monthLast(o.ym);
    var hourly = o.rate.hourly;
    var monthly = o.rate.monthly;
    var whDow = o.weeklyHolidayDow === undefined ? 0 : o.weeklyHolidayDow;
    var start = o.start || '0000-01-01';
    var end = o.end || '9999-12-31';
    function inP(d) { return d >= start && d <= end; }
    function status(d) { return o.statusOn ? (o.statusOn(d) || '근무') : '근무'; }

    var items = [];         // 빠지는 항목(근거)
    var A = 0, B = 0, C = 0, D = 0;
    var paidDays = 0, paidAmount = 0, holidayAmount = 0, holidays = 0, scheduledDays = 0;
    var warnings = [];

    Dates.range(first, last).forEach(function (d) {
      var h = o.hoursOn(d);
      if (h > 0) {
        scheduledDays++;
        if (!inP(d)) {
          items.push({ date: d, kind: d < start ? '참여 전 미근로' : '종료 후 미근로', hours: h, amount: money(h, hourly) });
          C += h;
        } else {
          var st = status(d);
          if (UNPAID[st]) {
            items.push({ date: d, kind: st, hours: h, amount: money(h, hourly) });
            C += h;
          } else {
            if (!PAID[st]) warnings.push(Dates.label(d) + ' 상태 "' + st + '"를 유급으로 보았습니다.');
            A += h;
            paidDays++;
            paidAmount += money(h, hourly);
          }
        }
      }
      if (Dates.dow(d) === whDow && !o.rate.hourlyOnly) {
        var wk = weeklyHoliday(d, o.hoursOn, inP, status, start, o.rate.weekly);
        if (wk.hours > 0) {
          if (wk.generated) {
            B += wk.hours;
            holidays++;
            holidayAmount += money(wk.hours, hourly);
          } else {
            D += wk.hours;
            items.push({ date: d, kind: '미발생 주휴', hours: wk.hours, amount: money(wk.hours, hourly), reason: wk.reason });
          }
        }
      }
    });

    var deductHours = (o.deductMinutes || 0) / 60;
    var deductAmount = deductHours > 0 ? floor10(deductHours * hourly) : 0;
    if (deductHours > 0) {
      items.push({ date: '', kind: '지각·조퇴·외출', hours: Math.round(deductHours * 100) / 100, amount: deductAmount, minutes: o.deductMinutes });
      C += deductHours;
    }

    var extraAmount = 0;
    (o.extra || []).forEach(function (x) {
      if (!(x.amount > 0)) return;
      items.push({ date: '', kind: x.kind, hours: Math.round((x.hours || 0) * 100) / 100, amount: x.amount, dates: x.dates || '', carry: true });
      extraAmount += x.amount;
    });

    var wage, method, base;
    var capped = false;
    var deductTotal = items.reduce(function (s, it) { return s + it.amount; }, 0);
    if (o.rate.hourlyOnly) {
      method = '근로시간 × 시급';
      base = money(A, hourly);
      if (monthly !== null && monthly !== undefined && base > monthly) {
        warnings.push('월 상한(' + won(monthly) + '원)을 넘어 상한으로 맞췄습니다.');
        base = monthly;
        capped = true;
      }
      wage = base - deductAmount - extraAmount;
    } else if (paidDays <= 5) {
      // 근로일이 없어도 앞 주 개근으로 생긴 주휴일이 있으면 그만큼은 지급한다.
      method = paidDays === 0 && holidays === 0 ? '근로일 없음' : '근로일 5일 이하';
      base = paidAmount + holidayAmount;
      wage = base - deductAmount - extraAmount;
    } else {
      method = '월 임금에서 차감';
      base = monthly;
      wage = monthly - deductTotal;
    }
    if (wage < 0) wage = 0;
    if (monthly !== null && monthly !== undefined && wage > monthly) {
      warnings.push('계산값이 월 임금보다 커서 월 임금으로 맞췄습니다.');
      wage = monthly;
    }

    var result = {
      ym: o.ym,
      type: o.type,
      hourly: hourly,
      monthly: monthly,
      method: method,
      wage: wage,
      A: Math.round(A * 100) / 100,
      B: Math.round(B * 100) / 100,
      C: Math.round(C * 100) / 100,
      D: Math.round(D * 100) / 100,
      workDays: paidDays,
      scheduledDays: scheduledDays,
      weeklyHolidays: holidays,
      deductTotal: deductTotal,
      deductAmount: deductAmount,
      extraAmount: extraAmount,
      baseAmount: base,
      capped: capped,
      items: items,
      warnings: warnings
    };
    result.lines = lines(result);
    result.formula = formula(result);
    return result;
  }

  /** 주휴일 d(보통 일요일)에 주휴가 생기는지 */
  function weeklyHoliday(d, hoursOn, inP, status, start, standard) {
    var days = Dates.range(Dates.add(d, -6), d);
    var weekly = 0;
    var scheduled = [];
    days.forEach(function (x) {
      var h = hoursOn(x);
      if (h > 0) { weekly += h; scheduled.push(x); }
    });
    if (weekly < 15) return { hours: 0, generated: false, reason: '주 15시간 미만' };
    // 주휴 1일분은 그 달 유형 기준(주 소정근로시간)으로 정한다. 지침은 달마다 한 값이다(12월 시간제 3.8시간·전일제 7.5시간).
    // 11월 말과 12월 초가 한 주에 섞여 그 주 일정 합이 19.4·38.5시간이 되어도 주휴 1일분은 12월 값이다.
    // 기준이 없으면(단가에 주시간이 없는 경우) 그 주 일정 합으로 계산한다.
    var hours = round1((standard > 0 ? standard : weekly) * 8 / 40);
    var inside = scheduled.filter(inP);
    if (!inside.length) return { hours: hours, generated: false, reason: '그 주에 참여하지 않음' };
    var leftAfterEnd = scheduled.some(function (x) { return x >= start && !inP(x); });
    if (leftAfterEnd) return { hours: hours, generated: false, reason: '종료일 뒤에 그 주 근무일이 남음' };
    var absent = inside.filter(function (x) { return UNPAID[status(x)]; });
    if (absent.length) return { hours: hours, generated: false, reason: absent.map(Dates.label).join(', ') + ' ' + status(absent[0]) };
    return { hours: hours, generated: true };
  }

  /** 지침 표기처럼 묶은 근거: '4시간 결근 1일 × 42,800원' */
  function lines(r) {
    var groups = {};
    var order = [];
    r.items.forEach(function (it) {
      var kind = it.kind === '참여 전 미근로' || it.kind === '종료 후 미근로' ? '미근로' : it.kind;
      var key = kind + '|' + it.hours;
      if (!groups[key]) { groups[key] = { kind: kind, hours: it.hours, count: 0, unit: it.amount, amount: 0, dates: [] }; order.push(key); }
      groups[key].count++;
      groups[key].amount += it.amount;
      groups[key].carry = !!it.carry;
      if (it.date) groups[key].dates.push(Dates.label(it.date));
      else if (it.dates) groups[key].dates.push(it.dates);
    });
    return order.map(function (k) {
      var g = groups[k];
      var text = g.kind === '미발생 주휴'
        ? '미발생 주휴 ' + g.count + '일 × ' + won(g.unit) + '원'
        : g.kind === '지각·조퇴·외출'
          ? '지각·조퇴·외출 ' + hrs(g.hours) + '시간 = ' + won(g.unit) + '원'
          : g.carry
            ? g.kind + ' ' + hrs(g.hours) + '시간 = ' + won(g.amount) + '원'
            : hrs(g.hours) + '시간 ' + g.kind + ' ' + g.count + '일 × ' + won(g.unit) + '원';
      return { text: text, amount: g.amount, dates: g.dates.join(', ') };
    });
  }

  function formula(r) {
    var minus = (r.deductAmount ? ' − 지각·조퇴 ' + won(r.deductAmount) + '원' : '') + (r.extraAmount ? ' − 연가 초과 사용 ' + won(r.extraAmount) + '원' : '');
    if (r.method === '근로시간 × 시급') {
      var head = hrs(r.A) + '시간 × ' + won(r.hourly) + '원';
      if (r.capped) head += ' = ' + won(money(r.A, r.hourly)) + '원 → 월 상한 ' + won(r.monthly) + '원';
      return head + minus + (r.capped && !minus ? '' : ' = ' + won(r.wage) + '원');
    }
    if (r.method === '근로일 없음') return '근로일이 없어 0원';
    if (r.method === '근로일 5일 이하') {
      var b5 = '1일 임금액 × (근로일 ' + r.workDays + ' + 주휴일 ' + r.weeklyHolidays + ') = ' + won(r.baseAmount) + '원';
      return minus ? b5 + minus + ' = ' + won(r.wage) + '원' : b5;
    }
    if (!r.items.length) return won(r.monthly) + '원 (빠진 날 없음)';
    var exact = r.monthly - r.hourly * (r.C + r.D);
    if (Math.abs(exact - r.wage) < 0.5) {
      return won(r.monthly) + ' − ' + won(r.hourly) + ' × (C ' + hrs(r.C) + ' + D ' + hrs(r.D) + ') = ' + won(r.wage) + '원';
    }
    // 10원 단위 반올림 때문에 시간 산식과 몇 원 다를 때는 항목별 금액으로 보여 준다.
    return won(r.monthly) + ' − ' + r.lines.map(function (l) { return won(l.amount); }).join(' − ') + ' = ' + won(r.wage) + '원';
  }

  return { compute: compute, money: money, ceil10: ceil10, floor10: floor10, won: won, PAID: PAID, UNPAID: UNPAID };
})();
