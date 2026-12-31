// 신규 Apps Script 프로젝트 두 개를 만들고, 편집기에서 배포할 준비를 합니다.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline/promises');

const { loadShared } = require('./gas-loader');

const root = path.join(__dirname, '..');
const { Brand } = loadShared();
const staging = path.join(root, '.' + Brand.id + '-install');
const npm = process.env.npm_execpath;
const update = process.argv.includes('--update'); // npm run update:google — 고친 코드를 앞서 만든 프로젝트에 다시 올린다
const targets = [
  { dir: 'site', title: Brand.name + ' 배치기관 출퇴근 체크' },
  { dir: 'admin', title: Brand.name + ' 수행기관 근태관리' }
];

function run(program, args, cwd) {
  const result = spawnSync(program, args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(args.at(-1) + ' 단계가 중단됐습니다.');
}

function clasp(args, cwd) {
  run(process.execPath, [npm, 'exec', '--yes', '--package=@google/clasp@3.3.0', '--', 'clasp', '--user', Brand.id, ...args], cwd);
}

async function confirmInstall() {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question('위에 나온 계정이 배포할 기관 계정이 맞고 계속하려면 “설치”를 입력하세요. ');
    return answer.trim() === '설치';
  } finally {
    prompt.close();
  }
}

function prepareProject({ dir, title }) {
  const project = path.join(staging, dir);
  fs.mkdirSync(project, { recursive: true });
  const config = path.join(project, '.clasp.json');
  const done = path.join(project, '.uploaded');

  if (!fs.existsSync(config)) {
    clasp(['--project', project, 'create-script', '--type', 'standalone', '--title', title, '--rootDir', 'files'], project);
  }
  const settings = JSON.parse(fs.readFileSync(config, 'utf8'));
  if (path.resolve(project, settings.rootDir || '.') !== path.join(project, 'files') || !/^[\w-]+$/.test(settings.scriptId || '')) {
    throw new Error(title + '의 설치 설정을 확인해 주세요.');
  }
  if (update || !fs.existsSync(done)) {
    fs.cpSync(path.join(root, 'build', dir), path.join(project, 'files'), {
      recursive: true,
      filter: (file) => !path.basename(file).startsWith('.')
    });
    clasp(['--project', config, 'push', '--force'], project);
    fs.writeFileSync(done, '');
  }
  return title + '\nhttps://script.google.com/d/' + settings.scriptId + '/edit';
}

async function main() {
  if (Number(process.versions.node.split('.')[0]) < 22 || !npm) {
    throw new Error('Node.js 22 이상을 설치하고 npm run install:google 로 실행해 주세요.');
  }
  if (!process.stdin.isTTY) throw new Error('터미널에서 직접 실행해 주세요.');
  console.log('같은 폴더에서 다시 실행하면 앞서 만든 프로젝트에서 이어갑니다.');
  console.log('첫 설치 전 https://script.google.com/home/usersettings 에서 Google Apps Script API를 켜 주세요.');
  clasp(['login'], root);
  clasp(['show-authorized-user'], root);
  if (!await confirmInstall()) return;
  run(process.execPath, [path.join(root, 'tools', 'build.js')], root);
  const editors = targets.map(prepareProject);
  const next = editors.join('\n\n') + '\n\n설치 안내(docs/설치-안내.md)의 ' + (update ? '“새 버전으로 갱신하기”' : '4단계') + '부터 이어서 진행해 주세요.\n';
  fs.writeFileSync(path.join(staging, '편집기-주소.txt'), next, 'utf8');
  console.log('\n' + next);
}

main().catch((error) => {
  console.error(error.message);
  console.error('오류를 해결한 뒤 같은 폴더에서 다시 실행하면 생성된 프로젝트에서 이어갑니다.');
  process.exitCode = 1;
});
