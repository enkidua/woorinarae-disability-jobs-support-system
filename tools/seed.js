// 로컬 개발·테스트용 예시 데이터 (가상 인물). 실제 참여자 정보가 아니다.
// 2027년 1월은 마감 확정까지 끝난 상태, 2월은 마감 중(확인 필요 몇 건 남김)으로 만든다.
// 출퇴근 기록은 모두 배치기관 담당자가 체크한 것이다(참여자가 직접 누르는 화면은 없다).
const crypto = require('crypto');

const SCHEDULE = '09:00-13:30 휴게30';

function rng(seed) {
  let s = seed;
  return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
}

function build(G) {
  const { Dates, Holidays } = G;
  const r = rng(7);
  const sites = [
    ['S001', '행복동 주민센터', '김담당'], ['S002', '새솔구립도서관', '이사서'],
    ['S003', '한빛시립미술관', '박큐레'], ['S004', '한빛구청', '최주무']
  ].map(([id, name, mgr]) => ({ '배치기관ID': id, '이름': name, '담당자': mgr, '담당자메일': '', '담당자전화': '', '상태': '사용' }));

  const people = [
    ['P001', '김하늘', '1985-04-12', 'S001', '민원실 안내·환경정리', '2027-01-01', '', '배치기관', '문자'],
    ['P002', '박서준', '1990-09-03', 'S001', '우편물 분류', '2027-01-01', '', '배치기관', '문자'],
    ['P003', '이도윤', '1979-12-21', 'S002', '도서 정리', '2027-01-01', '', '배치기관', '전화'],
    ['P004', '최유나', '1993-06-30', 'S003', '전시실 안내 보조', '2027-01-01', '', '배치기관', '문자'],
    ['P005', '정민서', '1988-02-17', 'S004', '자료 정리', '2027-02-15', '', '수기', '문자'],
    ['P006', '송민재', '1982-11-08', 'S004', '사무 보조', '2027-01-01', '2027-02-19', '배치기관', '배치기관 담당자 통해']
  ].map(([id, name, birth, site, job, start, end, method, contact]) => ({
    '참여자ID': id, '이름': name, '생년월일': birth, '사업유형': '시간제', '배치기관ID': site, '주요업무': job,
    '참여시작일': start, '참여종료일': end, '체크방식': method, '선호연락': contact, '휴대폰': '',
    '상태': '참여중', '생성시각': '2026-12-20 10:00:00'
  }));

  const schedules = people.map((p) => ({
    '참여자ID': p['참여자ID'], '적용시작일': p['참여시작일'], '월': SCHEDULE, '화': SCHEDULE, '수': SCHEDULE, '목': SCHEDULE, '금': SCHEDULE,
    '토': '', '일': '', '메모': '참여조건합의서', '입력자': '예시', '입력시각': '2026-12-20 10:00:00'
  }));

  const holidays = Holidays.PRESETS[2027].map(([d, n]) => ({ '날짜': d, '이름': n, '종류': '공휴일' }));
  const hol = Holidays.map(holidays);

  // 일부러 비워 둘 기록(확인 필요 만들기)
  const skipOut = { 'P002|2027-02-17': 1 };
  const skipAll = { 'P006|2027-02-10': 1 };
  const absent = { 'P001|2027-02-04': 1 };
  const sick = { 'P003|2027-02-18': 1, 'P003|2027-02-19': 1 };
  const late = { 'P004|2027-02-03': '09:25', 'P004|2027-02-16': '09:15' };

  const punches = [];
  let seq = 0;
  const checker = {};
  for (const p of people) {
    const s = sites.find((x) => x['배치기관ID'] === p['배치기관ID']);
    checker[p['참여자ID']] = '배치기관 ' + s['이름'] + ' ' + s['담당자'];
  }
  function punch(pid, date, time, kind) {
    seq++;
    const sec = String(Math.floor(r() * 60)).padStart(2, '0');
    punches.push({
      '기록ID': 'R' + String(seq).padStart(5, '0'), '서버시각': date + 'T' + time + ':' + sec + '+09:00', '날짜': date, '시각': time,
      '참여자ID': pid, '종류': kind, '대상기록ID': '', '입력주체': '배치기관', '입력자': checker[pid], '비고': '당일 체크'
    });
  }
  for (const d of Dates.range('2027-01-01', '2027-02-28')) {
    const dow = Dates.dow(d);
    if (dow === 0 || dow === 6 || hol[d]) continue;
    for (const p of people) {
      if (p['체크방식'] !== '배치기관') continue;
      const pid = p['참여자ID'];
      if (d < p['참여시작일'] || (p['참여종료일'] && d > p['참여종료일'])) continue;
      const k = pid + '|' + d;
      if (skipAll[k] || absent[k] || sick[k]) continue;
      const inTime = late[k] || '08:' + (45 + Math.floor(r() * 14));
      punch(pid, d, inTime, '출근');
      if (r() < 0.04) punch(pid, d, Dates.minToTime(Dates.timeToMin(inTime) + 1), '출근'); // 두 번 들어간 출근(첫 기록만 인정)
      if (!skipOut[k]) punch(pid, d, '13:' + (30 + Math.floor(r() * 9)), '퇴근');
    }
  }

  const entries = [
    { '입력ID': 'E0001', '참여자ID': 'P001', '시작일': '2027-02-04', '종료일': '2027-02-04', '종류': '결근', '사유': '연락 없이 출근하지 않음(배치기관 확인)', '근거': '배치기관 담당자 통화 2.4 10:20', '입력자': '이지원', '입력시각': '2027-02-04 10:25:11' },
    { '입력ID': 'E0002', '참여자ID': 'P003', '시작일': '2027-02-18', '종료일': '2027-02-19', '종류': '병가', '사유': '감기 몸살', '근거': '근태신청서 2.17 · 진료확인서', '입력자': '이지원', '입력시각': '2027-02-17 16:02:40' }
  ];

  const settlements = [];
  const ded = { '국민연금': 50550, '건강보험': 40390, '장기요양보험': 5230, '고용보험': 10110, '소득세': 0 };
  for (const p of people) {
    if (p['참여시작일'] <= '2027-01-31') {
      settlements.push(Object.assign({ '연월': '2027-01', '참여자ID': p['참여자ID'], '근무상황일지수령': '받음', '수정자': '예시', '수정시각': '2027-02-03 09:00:00' }, ded));
    }
  }
  for (const pid of ['P001', 'P002', 'P003', 'P004']) {
    settlements.push(Object.assign({ '연월': '2027-02', '참여자ID': pid, '근무상황일지수령': '받음', '수정자': '예시', '수정시각': '2027-03-02 09:00:00' }, ded));
  }

  const settings = [
    { '키': '기관명', '값': G.Brand.org || '○○장애인복지관', '설명': '' },
    { '키': '정원', '값': '6', '설명': '' },
    { '키': '연간인건비예산', '값': '80000000', '설명': '' }
  ];
  const admins = [
    { '이메일': 'staff@example.org', '이름': '이지원', '권한': '관리자', '상태': '사용' }
  ];

  return {
    '참여자': people, '배치기관': sites, '근무일정': schedules, '휴일': holidays, '출퇴근원본': punches,
    '근태입력': entries, '월정산': settlements, '설정': settings, '관리자': admins
  };
}

/** 메모리 저장소를 만들고 1월 마감까지 확정해 둔다. */
function makeRepo(G) {
  const repo = G.Repo.MemoryRepo(build(G));
  const ctx = {
    repo, now: Date.parse('2027-02-03T09:30:00+09:00'),
    user: { email: 'staff@example.org', name: '이지원', role: '관리자' },
    lock: (fn) => fn(), randomId: () => crypto.randomBytes(4).toString('hex')
  };
  const res = G.AdminService.handle(ctx, 'close', { ym: '2027-01' });
  G.AdminService.handle(ctx, 'check.save', { ym: '2027-01', key: '전산 입력', value: '완료 2.8' });
  G.AdminService.handle(ctx, 'check.save', { ym: '2027-01', key: '임금명세서 전달', value: '완료 2.10' });
  return { repo, closed: res };
}

/** 1×1 PNG, 한 쪽짜리 빈 PDF — 예시 서류 파일(내용 없음) */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n').toString('base64');

/** 메모리에 두는 증빙 파일 보관함(로컬 개발·테스트용) */
function memoryFiles() {
  const map = new Map();
  let n = 0;
  return {
    save: (f) => { const id = 'F' + String(++n).padStart(4, '0'); map.set(id, { name: f.name, mime: f.mime, data: f.data, ym: f.ym, site: f.site }); return { id }; },
    read: (id) => map.get(id) || null,
    map
  };
}
function sha256(text) { return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex'); }

/**
 * 로컬 화면 확인용: 배치기관 접속 링크를 만들고, 배치기관이 낸 것(월 제출·근태 알림·서류)을 조금 넣는다.
 * 테스트의 기본 장부(build)에는 넣지 않는다. 링크의 키와 확인번호는 여기서만 돌려준다(로컬 서버가 콘솔에 보여 준다).
 * @param make(now, site) → ctx   site=true 이면 배치기관 화면용(로그인한 사람 없음)
 */
function demo(G, repo, make) {
  const admin = (a, p, now) => G.AdminService.handle(make(now || '2027-03-02T08:50:00+09:00'), a, p);
  const links = {};
  for (const s of repo.all('배치기관')) links[s['배치기관ID']] = admin('site.access', { id: s['배치기관ID'], mode: 'issue' }, '2027-02-26T10:00:00+09:00');
  const site = (id, a, p, now) => G.SiteService.handle(make(now, true), a, Object.assign({ k: links[id].key, pin: links[id].pin }, p));
  // 1월은 네 기관 모두 냈다(확정된 달)
  for (const s of repo.all('배치기관')) {
    repo.append('월제출', [{ '연월': '2027-01', '배치기관ID': s['배치기관ID'], '제출자': '배치기관 ' + s['이름'] + ' ' + s['담당자'], '제출시각': '2027-02-01 16:10:00', '인원': 1, '근무일': 20 }]);
  }
  // 2월: 새솔구립도서관·한빛시립미술관은 냈고 서명본도 올렸다(수행기관이 아직 열어 보지 않았다 — 종이로 받았다는 표시는 지워 둔다)
  for (const r of repo.all('월정산')) {
    if (r['연월'] === '2027-02' && (r['참여자ID'] === 'P003' || r['참여자ID'] === 'P004')) repo.update('월정산', r._row, { '근무상황일지수령': '' });
  }
  const at = '2027-03-02T08:40:00+09:00';
  site('S002', 'file.add', { ym: '2027-02', pid: 'P003', kind: '근태신청서', link: 'E0002', file: { name: '근태신청서_2월.pdf', mime: 'application/pdf', data: PDF } }, at);
  site('S002', 'file.add', { ym: '2027-02', pid: 'P003', kind: '근무상황일지', file: { name: '2월 근무상황일지.pdf', mime: 'application/pdf', data: PDF } }, at);
  site('S002', 'month.submit', { ym: '2027-02' }, at);
  site('S003', 'file.add', { ym: '2027-02', pid: 'P004', kind: '근무상황일지', file: { name: '일지 사진.png', mime: 'image/png', data: PNG } }, at);
  site('S003', 'month.submit', { ym: '2027-02' }, at);
  // 한빛구청: 2월 10일 결근을 알렸고 수행기관이 아직 확인하지 않았다
  site('S004', 'notice.add', { pid: 'P006', kind: '결근', from: '2027-02-10', to: '2027-02-10', reason: '연락 없이 나오지 않았고 다음 날 본인이 몸이 아팠다고 함' }, at);
  // 행복동 주민센터: 박서준 2월 17일 퇴근 체크가 빠져 있다(배치기관 화면에서 채울 것)
  return links;
}

module.exports = { build, makeRepo, demo, memoryFiles, sha256, PNG, PDF };
