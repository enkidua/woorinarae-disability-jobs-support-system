// 참여자 부담분만 계산한다. 사업안내 p.67의 유형별 가입 범위 적용. 산재는 사업주 부담이다.
// 국민연금법 부칙(2025.4.2 공포) 제4조: 근로자 몫 2026년 1만분의 475, 2027년 1만분의 500
// 건강보험법 시행령 제44조(2026·2027년 7.19%), 장기요양보험법 시행령 제4조
// 고용산재보험료징수법 시행령 제12조: 실업급여 1천분의 18 → 1천분의 20(대통령령 제37053호, 2027.1.1 시행). 절반이 근로자 몫
// 복지일자리는 월 보수가 80만원보다 적지만 3개월 이상 계속 근로하므로 2027년에도 고용보험에 든다(고용보험법 제10조제2항제2호).
var Deductions = (function () {
  /** 연도별 요율(%의 1만 배 정수). 장기요양만 소득 대비 전체 요율이고 나머지는 근로자 몫이다. '설정'에서 덮어쓴다. */
  var DEFAULTS = {
    2026: { '국민연금': 47500, '건강보험': 35950, '장기요양': 9448, '고용보험': 9000 },
    2027: { '국민연금': 50000, '건강보험': 35950, '장기요양': 9994, '고용보험': 10000 }
  };
  // 설정에 넣을 수 있는 범위(%). 근로자 몫 자리에 노사 합계(예: 건강보험 7.19)를 넣으면 걸리게 좁혀 두었다.
  var RATES = [
    { name: '국민연금', lo: 4, hi: 6.5, what: '근로자 몫' },
    { name: '건강보험', lo: 3, hi: 4.5, what: '근로자 몫' },
    { name: '장기요양', lo: 0.5, hi: 2.5, what: '소득 대비 전체 요율' },
    { name: '고용보험', lo: 0.5, hi: 1.5, what: '근로자 몫' }
  ];
  var RATE_KEY = /^(\d{4})\.(국민연금|건강보험|장기요양|고용보험)요율$/;

  /** '3.595' · '3.595%' → 35950. 숫자가 아니거나 소수 다섯째 자리 아래가 있으면 null */
  function rateNum(v) {
    var s = String(v === undefined || v === null ? '' : v).replace(/[%\s]/g, '');
    if (!/^\d{1,2}(\.\d{1,4})?$/.test(s)) return null;
    return Math.round(Number(s) * 10000);
  }
  /** 설정에 넣으려는 요율이 맞는지. 맞으면 빈 글자, 아니면 까닭 */
  function rateError(key, value) {
    var m = RATE_KEY.exec(key);
    var r = RATES.filter(function (x) { return m && x.name === m[2]; })[0];
    var n = rateNum(value);
    if (!r || n === null) return key + '은 퍼센트 숫자로 넣어 주세요(소수점 넷째 자리까지). 예: 3.595';
    if (n < r.lo * 10000 || n > r.hi * 10000) return key + '은 ' + r.what + '을 퍼센트로 넣어요(' + r.lo + ' ~ ' + r.hi + '). 넣은 값: ' + n / 10000;
    return '';
  }
  /** 그 해의 요율. 설정 값이 있으면 그것, 없으면 들어 있는 값, 둘 다 없으면 null */
  function ratesOf(year, settings) {
    var out = {}, base = DEFAULTS[year] || {};
    RATES.forEach(function (r) {
      var key = year + '.' + r.name + '요율';
      var v = settings && settings[key];
      var ok = v !== undefined && v !== null && String(v).trim() !== '' && !rateError(key, v);
      out[r.name] = ok ? rateNum(v) : base[r.name] === undefined ? null : base[r.name];
    });
    return out;
  }
  var fields = ['공제가족수', '공제자녀수', '원천징수율', '비과세액', '기준소득월액', '보수월액'];
  function ten(n) { return Math.floor(n / 10) * 10; }

  function incomeTax(taxable, family, children, percent, payDay) {
    if (taxable < 770000) return 0;
    if (taxable >= 10000000) return null;
    var low = 0, high = IncomeTaxTable.length;
    while (low < high) {
      var mid = Math.floor((low + high) / 2);
      if (IncomeTaxTable[mid][1] * 1000 <= taxable) low = mid + 1;
      else high = mid;
    }
    var row = IncomeTaxTable[low];
    var tax = row[1 + Math.min(family, 11)] - Math.max(0, family - 11) * (row[11] - row[12]);
    var credit = payDay < '2026-03-01' ? [0, 12500, 29160, 25000] : [0, 20830, 45830, 33330];
    tax -= credit[Math.min(children, 2)] + Math.max(0, children - 2) * credit[3];
    tax = ten(tax * percent / 100);
    return tax < 1000 ? 0 : tax;
  }

  function validate(s) {
    if (fields.some(function (k) {
      var value = s[k];
      return value !== undefined && value !== null && value !== '' && !/^\d{1,9}$/.test(String(value));
    })) return '공제 기준은 정수로 입력해 주세요.';
    var family = Number(s['공제가족수'] || 1);
    var children = Number(s['공제자녀수'] || 0);
    if (family < 1 || family > 99 || children >= family) return '본인을 포함한 가족 수는 1~99명, 자녀 수는 가족 수보다 적게 넣어 주세요.';
    if ([80, 100, 120].indexOf(Number(s['원천징수율'] || 100)) < 0) return '원천징수율은 80, 100, 120 중에 골라 주세요.';
    return '';
  }

  function calculate(ym, r, s, payDay, settings) {
    var year = ym.slice(0, 4);
    var rate = ratesOf(year, settings);
    var ready = RATES.some(function (x) { return rate[x.name] !== null; });
    var values = {}, profile = {}, manual = [], notes = [];
    fields.forEach(function (key) { profile[key] = s[key] || ''; });
    var result = { values: values, profile: profile, manual: manual, notes: notes };
    if (!ready || !r.pay || ['전일제', '시간제', '복지'].indexOf(r.type) < 0) return result;
    var error = validate(s);
    if (error) {
      notes.push(error);
      return result;
    }
    var taxable = Math.max(0, r.pay.wage - Number(s['비과세액'] || 0));
    var regular = Math.max(0, r.pay.monthly - Number(s['비과세액'] || 0));
    var pensionBase = Math.floor(Number(s['기준소득월액'] || regular) / 1000) * 1000;
    var healthBase = Number(s['보수월액'] || regular);
    var fullMonth = r.start <= ym + '-01';
    var welfare = r.type === '복지';
    var birth = Dates.isYmd(r.birth) ? r.birth : '';
    var pensionAge = !birth || ym <= String(Number(birth.slice(0, 4)) + 60) + birth.slice(4, 7);
    var newSenior = birth && r.start >= String(Number(birth.slice(0, 4)) + 65) + birth.slice(4);
    if (!birth) notes.push('생년월일 미입력 · 연령 예외 확인');
    if (!fullMonth && !welfare) notes.push('월 중 입사 · 연금과 건강보험은 다음 달부터 적용');
    if (newSenior) notes.push('65세 이후 신규 취득 가정 · 계속고용 여부 확인');
    if (!welfare && !pensionAge) notes.push('만 60세 도달월 경과 · 국민연금 제외');
    if (s['비과세액'] > r.pay.wage) notes.push('비과세액이 임금을 초과해 과세급여 0원 적용');
    // 요율이 없는 항목은 값을 만들지 않는다 — 0원으로 지나가지 않고 '직접 입력' 확인으로 올라간다
    function put(key, applies, rates, amount) {
      if (!applies) values[key] = 0;
      else if (rates.every(function (x) { return x !== null; })) values[key] = ten(amount());
    }
    put('국민연금', !welfare && fullMonth && pensionAge, [rate['국민연금']], function () { return pensionBase * rate['국민연금'] / 1000000; });
    put('건강보험', !welfare && fullMonth, [rate['건강보험']], function () { return healthBase * rate['건강보험'] / 1000000; });
    var typed = String(s['건강보험'] == null ? '' : s['건강보험']).trim();
    var health = typed === '' ? values['건강보험'] : Number(typed.replace(/,/g, '')) || 0;
    // 장기요양보험료 = 건강보험료 × 장기요양 요율 ÷ 건강보험 요율(노사 합계)
    put('장기요양보험', !welfare && health !== 0, [rate['건강보험'], rate['장기요양']], function () { return health * rate['장기요양'] / (rate['건강보험'] * 2); });
    put('고용보험', !newSenior, [rate['고용보험']], function () { return taxable * rate['고용보험'] / 1000000; });
    // 간이세액표는 들어 있는 해에만 쓴다. 표가 바뀌었는지 모르는 해에는 세금을 지어내지 않는다.
    var income = !DEFAULTS[year] ? null : incomeTax(taxable, Number(s['공제가족수'] || 1), Number(s['공제자녀수'] || 0), Number(s['원천징수율'] || 100), payDay);
    if (income !== null) {
      result.income = income;
      result.local = ten(income / 10);
      values['소득세'] = income + result.local;
    } else notes.push(DEFAULTS[year] ? '월 과세급여 1천만원 이상 · 소득세 직접 입력' : year + '년 간이세액표가 프로그램에 없어요 · 소득세 직접 입력');
    result.taxable = taxable;
    result.pensionBase = pensionBase;
    result.healthBase = healthBase;
    return result;
  }
  return { calculate: calculate, fields: fields, validate: validate, incomeTax: incomeTax, DEFAULTS: DEFAULTS, RATES: RATES, RATE_KEY: RATE_KEY, rateNum: rateNum, rateError: rateError, ratesOf: ratesOf };
})();
