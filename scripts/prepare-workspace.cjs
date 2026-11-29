'use strict';
/** 固定源码的正式CRM开发准备入口。复用底座/Rental源码准备和原npm锁投影，
 * 不安装、复制依赖、读取.env、生成Client或执行迁移；默认单CRM，双Core须显式给定Rental。 */
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const slash = value => path.resolve(value).split(path.sep).join('/');
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (repo, args) => execFileSync('git', ['--no-replace-objects', '--no-lazy-fetch', ...args],
  { cwd: repo, windowsHide: true, maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const projects = ['packages/crm-core', 'apps/crm-api', 'apps/crm-admin'];
const sourcePaths = ['README.md', 'LICENSE', 'package.json', 'source-dependencies.lock.json',
  'scripts/prepare-workspace.cjs', ...projects];
function fixed(repo, commit) {
  if (!path.isAbsolute(repo) || !/^[a-f0-9]{40}$/.test(commit ?? '')
    || slash(git(repo, ['rev-parse', '--show-toplevel']).toString().trim()) !== slash(repo)
    || git(repo, ['rev-parse', '--verify', commit + '^{commit}']).toString().trim() !== commit)
    throw Error('源码须指定真实仓库根目录和完整固定提交');
}
function metadata(bytes) { return JSON.parse(Buffer.from(bytes).toString('utf8')); }

async function prepareCrmWorkspace(options) {
  const platformRepo = path.resolve(options.platformRepo), deps = path.resolve(options.deps), commit = options.commit;
  fixed(root, commit); fixed(platformRepo, options.platformCommit);
  const collaboration = Boolean(options.rentalRepo || options.rentalCommit);
  if (collaboration && (!options.rentalRepo || !options.rentalCommit)) throw Error('双Core必须同时固定Rental仓库与完整提交');
  if (collaboration) fixed(options.rentalRepo, options.rentalCommit);
  // 当前运行的准备器/公共编译器必须确是指定版本，不能让活动WIP改写锁算法。
  for (const [repo, revision, paths] of [[root, commit, sourcePaths], [platformRepo, options.platformCommit,
    ['scripts', 'packages/core-contracts', 'packages/platform-contracts', 'package-lock.json', 'tsconfig.base.json']]]) {
    git(repo, ['diff', '--quiet', revision, '--', ...paths]);
    if (git(repo, ['ls-files', '--others', '--exclude-standard', '--', ...paths]).toString().trim())
      throw Error('正式准备入口或源码存在未冻结文件');
  }
  const prepare = require(path.join(platformRepo, 'scripts/prepare-rental-workspace.cjs'));
  const { readBuildSnapshot } = require(path.join(platformRepo, 'scripts/rental-build-snapshot.cjs'));
  const { projectWorkspaceLock } = require(path.join(platformRepo, 'scripts/rental-host-lock.cjs'));
  const seed = prepare.compileFixedPlatformContracts(platformRepo, options.platformCommit, deps, true);
  const api = seed.load(seed.exported('@rental-os/core-contracts/platform-source', true));
  const source = { repository: 'https://github.com/JinPen-G/Zelo', commit: options.platformCommit };
  const platform = await api.readPlatformSourceFromGit(platformRepo, source);
  const rental = collaboration ? prepare.readIndependentRentalSource(options.rentalRepo, options.rentalCommit, { mode: 'development' }) : undefined;
  const base = rental ? prepare.projectRentalDevelopmentWorkspace({ repo: platformRepo, deps, commit: source.commit, profile: 'host' }, platform, rental, api) : platform;
  const files = new Map(base.files), originalLock = metadata(files.get('package-lock.json'));
  // 选入CRM之后根锁及工作区已改变，不再声称是未修改的零Core/Rental源码归档。
  files.delete('platform.source.json'); files.delete('development.workspace.json');
  const originalRoot = metadata(files.get('package.json')), own = readBuildSnapshot(commit, root, sourcePaths, root);
  for (const [file, bytes] of own.files) {
    const relative = file.slice(slash(root).length + 1);
    if (!projects.some(project => relative.startsWith(project + '/'))) continue;
    if (files.has(relative)) throw Error('CRM源码路径与所选固定底座冲突：' + relative);
    if (/(?:^|\/)(?:dist(?:-[^/]+)?|generated|node_modules|output|docs|\.env(?:\..*)?)(?:\/|$)/.test(relative))
      throw Error('CRM源码含非交付材料：' + relative);
    files.set(relative, bytes);
  }
  const lock = structuredClone(originalLock), workspaces = new Map();
  for (const directory of [...originalRoot.workspaces, ...projects]) {
    const pkg = metadata(files.get(directory + '/package.json'));
    if (workspaces.has(directory)) throw Error('重复工作区：' + directory);
    workspaces.set(directory, pkg);
    if (projects.includes(directory)) {
      const key = 'node_modules/' + pkg.name;
      if (lock.packages[directory] || lock.packages[key]) throw Error('CRM包身份已被所选依赖占用：' + pkg.name);
      lock.packages[directory] = pkg; lock.packages[key] = { resolved: directory, link: true };
    }
  }
  const runtime = { name: collaboration ? 'zelo-rental-crm-development' : 'zelo-crm-development', version: metadata(own.files.get(slash(root) + '/package.json')).version,
    private: true, license: 'MIT', workspaces: [...workspaces.keys()],
    dependencies: Object.fromEntries([...workspaces.values()].map(pkg => [pkg.name, pkg.version])),
    devDependencies: originalRoot.devDependencies,
    scripts: { 'build:core': 'npm run build -w @rental-os/platform-core-host && npm run build -w @rental-os/crm-core',
      'build:api': collaboration ? 'npm run build -w @rental-os/rental-api && npm run build:core && npm run build:collaboration -w @rental-os/crm-api'
        : 'npm run build -w @rental-os/platform-api && npm run build:core && npm run build -w @rental-os/crm-api',
      'build:admin': 'npm run ' + (collaboration ? 'build:collaboration' : 'build') + ' -w @rental-os/crm-admin',
      start: 'npm run ' + (collaboration ? 'start:collaboration' : 'start') + ' -w @rental-os/crm-api' } };
  const projected = projectWorkspaceLock(lock, workspaces, runtime, { verifySpecifications: true });
  // 与原Rental开发准备器相同，开发工具的已锁可选peer保持原字节；不重新解版本。
  for (const [file, value] of Object.entries(originalLock.packages)) if (file.startsWith('node_modules/') && !value.link && !projected.lock.packages[file])
    projected.lock.packages[file] = value;
  files.set('package.json', json(projected.root)); files.set('package-lock.json', json(projected.lock));
  files.set('README.md', Buffer.from('# CRM固定开发组合\n\n' +
    `入口为${collaboration ? 'Rental＋CRM普通协作' : '独立CRM'}。使用Node 24.13.0，先npm ci --ignore-scripts，再按apps/crm-api/README.md准备唯一宿主Client与固定标准包。\n\n` +
    '本材料只含已固定源码/原锁，不包含依赖、Client、凭据或迁移已执行声明。build:api编译服务；build:admin还要求同次完整包和部署锁。\n' +
    '三方来源、选择范围及文件摘要见crm.workspace.json；此组合不作为零Core底座发行。\n'));
  const evidence = { format: 'zelo-crm-development-source-1', platform: source,
    crm: { repository: 'https://github.com/JinPen-G/Zelo-crm-core', commit }, rental: rental?.source ?? null,
    collaboration, coreIds: collaboration ? ['rental', 'crm'] : ['crm'], prepared: true, installed: false, deployment: 'pending',
    base: { sourceReceipt: base.files.has('development.workspace.json') ? sha256(base.files.get('development.workspace.json'))
      : sha256(base.files.get('platform.source.json')) },
    npmLocks: { base: sha256(base.files.get('package-lock.json')), projected: sha256(files.get('package-lock.json')) },
    files: [...files].sort(([a], [b]) => a < b ? -1 : 1).map(([file, bytes]) => ({ path: file, bytes: bytes.byteLength, sha256: sha256(bytes) })) };
  files.set('crm.workspace.json', json(evidence));
  const archive = seed.load(seed.exported('@rental-os/core-contracts/archive', true)).createCoreArchive(files);
  return { files, archive, evidence };
}
async function main(args) {
  const flags = { '--platform-repo': 'platformRepo', '--platform-commit': 'platformCommit', '--commit': 'commit',
    '--rental-repo': 'rentalRepo', '--rental-commit': 'rentalCommit', '--deps': 'deps', '--out': 'out' }, options = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = flags[args[i]], value = args[i + 1];
    if (!name || !value || value.startsWith('--') || options[name]) throw Error('未知、重复或缺值的CRM准备参数');
    options[name] = value;
  }
  if (['platformRepo', 'platformCommit', 'commit', 'deps', 'out'].some(name => !options[name]) || !path.isAbsolute(options.out))
    throw Error('须指定 --platform-repo --platform-commit --commit --deps --out <新.tgz绝对路径>；双Core另指定 --rental-repo --rental-commit');
  if (options.out.replaceAll('\\', '/').split('/').some(part => ['docs', 'node_modules', '.git'].includes(part.toLowerCase())))
    throw Error('归档输出不能进入私有资料、依赖或Git目录');
  const result = await prepareCrmWorkspace(options);
  require(path.resolve(options.platformRepo, 'scripts/package-rental-host.cjs')).writeArchive(options.out, result.archive.bytes);
  console.log(JSON.stringify({ file: options.out, sha256: result.archive.sha256, files: result.files.size,
    platform: result.evidence.platform, crm: result.evidence.crm, rental: result.evidence.rental, installed: false, deployment: 'pending' }));
}
module.exports = { prepareCrmWorkspace };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
