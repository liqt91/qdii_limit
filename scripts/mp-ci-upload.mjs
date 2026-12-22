#!/usr/bin/env node
/**
 * 不安装微信开发者工具，通过 npx 调官方 miniprogram-ci CLI 上传开发版本。
 * 固定 CLI 版本，使用 npm 缓存，不把它的庞大依赖树装进本项目。
 *
 * 密钥默认放在仓库根目录 private.<appid>.key（已被 .gitignore 排除），也可用
 * MP_PRIVATE_KEY_PATH 指定其他本地路径。脚本不读取、打印或记录密钥内容。
 *
 * 用法：npm run mp:upload -- --version 0.1.0
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT_PATH = path.join(ROOT, 'miniprogram');
const CI_PACKAGE = 'miniprogram-ci@2.1.31';

function usage() {
  console.log(`用法：
  npm run mp:upload -- --version <x.y.z> [--desc <项目备注>] [--robot <1-30>] [--key <路径>]

选项：
  --version  上传版本号，例如 0.1.0（必填）
  --desc     项目备注，显示在版本管理中；不传则使用 CI 默认备注
  --robot    CI 机器人编号 1-30，默认：1
  --key      密钥文件路径；也可设 MP_PRIVATE_KEY_PATH
  --help     显示帮助，不调用 miniprogram-ci、不上传

密钥：
  默认读取仓库根目录 private.<appid>.key；该文件不会进入 Git。
  在 mp.weixin.qq.com → 开发管理 → 开发设置 → 小程序代码上传密钥中生成，
  并配置代码上传 IP 白名单。首次执行会下载 CLI 到 npm 缓存，之后复用。`);
}

function parseArgs(argv) {
  const out = { robot: 1 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (!['--version', '--desc', '--robot', '--key'].includes(arg)) {
      throw new Error(`未知参数：${arg}；用 --help 查看用法`);
    }
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`${arg} 缺少值`);
    if (arg === '--version') out.version = value;
    else if (arg === '--desc') out.desc = value;
    else if (arg === '--key') out.key = value;
    else out.robot = Number(value);
  }
  return out;
}

function run(command, args) {
  return spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      npm_config_registry: 'https://registry.npmjs.org',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
    },
  });
}

function npxInvocation() {
  const candidates = [
    process.env.npm_execpath ? path.join(path.dirname(process.env.npm_execpath), 'npx-cli.js') : '',
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ].filter(Boolean);
  const cli = candidates.find((p) => fs.existsSync(p));
  if (cli) return { command: process.execPath, prefix: [cli] };
  if (process.platform === 'win32') throw new Error('找不到 npm 自带的 npx-cli.js，已避免调用 npx.cmd');
  return { command: 'npx', prefix: [] };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  if (!args.version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(args.version)) {
    throw new Error('必须提供合法版本号，例如 --version 0.1.0');
  }
  if (!Number.isInteger(args.robot) || args.robot < 1 || args.robot > 30) {
    throw new Error('--robot 必须是 1-30 的整数');
  }

  const projectConfig = JSON.parse(fs.readFileSync(path.join(PROJECT_PATH, 'project.config.json'), 'utf8'));
  const appid = projectConfig.appid;
  if (!/^wx[0-9a-f]{16}$/.test(appid || '')) throw new Error('project.config.json 的 appid 无效');

  const keySetting = args.key || process.env.MP_PRIVATE_KEY_PATH || `private.${appid}.key`;
  const privateKeyPath = path.isAbsolute(keySetting) ? keySetting : path.join(ROOT, keySetting);
  if (!fs.existsSync(privateKeyPath) || !fs.statSync(privateKeyPath).isFile()) {
    throw new Error(
      `找不到代码上传密钥：${privateKeyPath}\n` +
      `请把微信公众平台下载的密钥放到这个位置，或用 MP_PRIVATE_KEY_PATH 指定；不要把密钥提交到 Git。`
    );
  }
  if (fs.statSync(privateKeyPath).size < 100) throw new Error('代码上传密钥文件内容异常，请重新下载');

  console.log(`[mp:upload] 上传前运行小程序门禁（AppID ${appid}，版本 ${args.version}）`);
  const checked = run(process.execPath, [path.join(ROOT, 'scripts', 'mp-check.mjs')]);
  if (checked.error) throw checked.error;
  if (checked.status !== 0) throw new Error('mp-check 未通过，已中止上传');

  const npx = npxInvocation();
  const uploaded = run(npx.command, [
    ...npx.prefix,
    '--yes', CI_PACKAGE,
    'upload',
    '--pp', PROJECT_PATH,
    '--pkp', privateKeyPath,
    '--appid', appid,
    '--uv', args.version,
    ...(args.desc ? ['--ud', args.desc] : []),
    '-r', String(args.robot),
    '--use-project-config', 'true',
  ]);
  if (uploaded.error) throw uploaded.error;
  if (uploaded.status !== 0) throw new Error(`miniprogram-ci 上传失败（退出码 ${uploaded.status}）`);
  console.log('[mp:upload] 上传成功。微信公众平台 → 管理 → 版本管理 → 开发版本 → 设为体验版。');
}

try {
  main();
} catch (e) {
  console.error(`[mp:upload] 失败：${(e && e.message) || e}`);
  process.exitCode = 1;
}
