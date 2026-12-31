/**
 * 연도별 보수 단가.
 * 2026: 「2026년 장애인일자리사업 안내」 본문 값
 * 2027: 「2027년 장애인일자리사업 안내 개정사항(안)」 값 (확정본이 다르면 '설정' 시트에서 덮어쓴다)
 *
 * '설정' 시트 키: '2027.시급', '2027.시간제.월임금', '2027.시간제.12월임금', '2027.시간제.주시간', '2027.시간제.12월주시간'
 * 주시간 = 그 월 임금이 전제하는 주 소정근로시간. 근무일정이 이와 다르면 월 임금 산식을 쓸 수 없어 마감 전에 알린다.
 * 복지일자리는 주 14시간 이내(월 56시간), 근로시간 × 시급.
 */
var Rates = (function () {
  var DEFAULTS = {
    2026: {
      hourly: 10320,
      source: '2026년 사업안내 본문',
      types: {
        '전일제': { monthly: 2156880, december: 2022720, weekly: 40, weeklyDecember: 37.5 },
        '시간제': { monthly: 1078440, december: 1022720, weekly: 20, weeklyDecember: 19 },
        '특화형': { monthly: 1351920, december: 1269360, weekly: 25, weeklyDecember: 23.5 },
        '복지': { hourlyOnly: true, capHours: 56, weeklyMax: 14 }
      }
    },
    2027: {
      hourly: 10700,
      source: '2027년 개정사항(안)',
      types: {
        '전일제': { monthly: 2236300, december: 2097200, weekly: 40, weeklyDecember: 37.5 },
        '시간제': { monthly: 1123500, december: 1059300, weekly: 20, weeklyDecember: 19 },
        '특화형': { monthly: 1401700, december: 1316100, weekly: 25, weeklyDecember: 23.5 },
        '복지': { hourlyOnly: true, capHours: 56, weeklyMax: 14 }
      }
    }
  };
  // 시트에는 짧은 값(시간제·전일제·복지·특화형)을 적고, 화면에는 지침의 이름으로 보여 준다
  var LABELS = { '전일제': '일반형 전일제', '시간제': '일반형 시간제', '복지': '복지일자리', '특화형': '특화형일자리' };
  function label(type) { return LABELS[type] || String(type || ''); }
  var DAY_HOURS = { '전일제': 8, '시간제': 4, '특화형': 5 }; // 연가·병가 1일로 치는 시간

  function settingsMap(settings) {
    var map = {};
    (settings || []).forEach(function (r) { if (r['키']) map[String(r['키']).trim()] = r['값']; });
    return map;
  }
  /** 숫자가 아니면 null. '1,123,500원' → 1123500 */
  function num(v) {
    if (v === '' || v === null || v === undefined) return null;
    var s = String(v).replace(/[,\s원]/g, '');
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
  }

  /** 해당 연월·유형의 시급과 월 임금. */
  function resolve(year, type, month, settings) {
    var base = DEFAULTS[year];
    var map = settingsMap(settings);
    var t = base && base.types[type] ? base.types[type] : {};
    var isDec = month === 12;
    var hourlyOnly = type === '복지' || !!t.hourlyOnly;
    var over = {
      hourly: num(map[year + '.시급']),
      monthly: num(map[year + '.' + type + '.월임금']),
      december: num(map[year + '.' + type + '.12월임금']),
      weekly: num(map[year + '.' + type + '.주시간']),
      weeklyDecember: num(map[year + '.' + type + '.12월주시간'])
    };
    var hourly = over.hourly !== null ? over.hourly : (base ? base.hourly : null);
    if (hourly === null) throw new Error(year + '년 시급이 없습니다. 설정에 ' + year + '.시급 을 넣어 주세요.');
    var monthly, weekly = null, capHours = null, weeklyMax = null;
    if (hourlyOnly) {
      capHours = t.capHours || 56;
      weeklyMax = t.weeklyMax || 14;
      monthly = hourly * capHours; // 월 상한
    } else {
      var m = over.monthly !== null ? over.monthly : (t.monthly === undefined ? null : t.monthly);
      var d = over.december !== null ? over.december : (t.december === undefined ? m : t.december);
      monthly = isDec ? d : m;
      if (monthly === null) throw new Error(year + '년 ' + type + ' 월 임금이 없습니다. 설정에 ' + year + '.' + type + '.월임금 을 넣어 주세요.');
      var w = over.weekly !== null ? over.weekly : (t.weekly === undefined ? null : t.weekly);
      var wd = over.weeklyDecember !== null ? over.weeklyDecember : (t.weeklyDecember === undefined ? w : t.weeklyDecember);
      weekly = isDec ? wd : w;
      if (!(weekly > 0)) {
        throw new Error(year + '년 ' + type + ' 주 근무시간 기준이 없습니다. 설정에 ' + year + '.' + type + '.주시간을 넣어 주세요.');
      }
    }
    var overridden = over.hourly !== null || (!hourlyOnly && (isDec ? over.december !== null : over.monthly !== null));
    return {
      year: year, type: type, hourly: hourly, monthly: monthly, hourlyOnly: hourlyOnly,
      weekly: weekly, capHours: capHours, weeklyMax: weeklyMax, dayHours: DAY_HOURS[type] || null,
      source: overridden ? '설정 시트' : (base ? base.source : '설정 시트')
    };
  }

  return { DEFAULTS: DEFAULTS, DAY_HOURS: DAY_HOURS, LABELS: LABELS, label: label, resolve: resolve, num: num };
})();
