// 참여자 부담분만 계산한다. 사업안내 p.67의 유형별 가입 범위 적용.
// 연금공단 연도별 보험료율, 건강보험법 시행령 제44조, 장기요양보험법 시행령 제4조,
// 고용산재보험료징수법 시행령 제12조. 산재는 사업주 부담이다.
var Deductions = (function () {
  // 연금은 근로자 몫(만분율), 요양은 소득 대비 전체 요율(백만분율).
  var rates = {
    2026: { pension: 475, care: 9448 },
    2027: { pension: 500, care: 9994 }
  };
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

  function calculate(ym, r, s, payDay) {
    var rate = rates[ym.slice(0, 4)];
    var values = {}, profile = {}, manual = [], notes = [];
    fields.forEach(function (key) { profile[key] = s[key] || ''; });
    var result = { values: values, profile: profile, manual: manual, notes: notes };
    if (!rate || !r.pay || ['전일제', '시간제', '복지'].indexOf(r.type) < 0) return result;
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
    values['국민연금'] = !welfare && fullMonth && pensionAge ? ten(pensionBase * rate.pension / 10000) : 0;
    values['건강보험'] = !welfare && fullMonth ? ten(healthBase * 3595 / 100000) : 0;
    var health = String(s['건강보험'] == null ? '' : s['건강보험']).trim() === '' ? values['건강보험'] : Number(String(s['건강보험']).replace(/,/g, '')) || 0;
    values['장기요양보험'] = welfare ? 0 : ten(health * rate.care / 71900);
    values['고용보험'] = newSenior ? 0 : ten(taxable * 9 / 1000);
    var income = incomeTax(taxable, Number(s['공제가족수'] || 1), Number(s['공제자녀수'] || 0), Number(s['원천징수율'] || 100), payDay);
    if (income !== null) {
      result.income = income;
      result.local = ten(income / 10);
      values['소득세'] = income + result.local;
    } else notes.push('월 과세급여 1천만원 이상 · 소득세 직접 입력');
    result.taxable = taxable;
    result.pensionBase = pensionBase;
    result.healthBase = healthBase;
    return result;
  }
  return { calculate: calculate, fields: fields, validate: validate, incomeTax: incomeTax };
})();
