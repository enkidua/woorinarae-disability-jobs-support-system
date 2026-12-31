// Apps Script처럼 apps-script/shared/*.js 를 하나의 전역 공간에 불러온다.
// 테스트와 로컬 서버가 실제 배포 코드와 똑같은 파일을 쓰도록 하기 위함.
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const SHARED = path.join(__dirname, '..', 'apps-script', 'shared');

function loadShared(extra) {
  const context = vm.createContext(Object.assign({ console }, extra || {}));
  const files = fs.readdirSync(SHARED).filter((f) => f.endsWith('.js')).sort();
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(SHARED, f), 'utf8'), context, { filename: 'shared/' + f });
  }
  return context;
}

// vm 안에서 만든 객체를 테스트에서 비교할 수 있게 평범한 값으로 바꾼다.
function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

module.exports = { loadShared, plain, SHARED };
