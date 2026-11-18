import readline from 'node:readline/promises';
import { recordSession } from './record.mjs';

/**
 * 双击 start-record.bat 时走这里：先选平台，再进入录制。
 * 菜单放在 Node 里而不是 bat 里，是为了避开 cmd 的中文编码问题。
 */
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

console.log('');
console.log('  ╔══════════════════════════════════════════════╗');
console.log('  ║            会话录制探针                      ║');
console.log('  ╚══════════════════════════════════════════════╝');
console.log('');
console.log('   1  第二课堂   http://dekt.ncist.edu.cn/');
console.log('   2  志愿汇     https://vms.zyh365.com/');
console.log('');

const pick = (await rl.question('   请选择起始站点 [1]: ')).trim();
rl.close();

const url = pick === '2' ? 'https://vms.zyh365.com/' : 'http://dekt.ncist.edu.cn/';

// 自检用：只打印将要打开的地址，不启动浏览器
if (process.env.RECORD_DRYRUN === '1') {
  console.log(`\n   [DRY RUN] 将打开：${url}`);
  console.log('   [DRY RUN] 环境正常，可以正式运行。');
  process.exit(0);
}

await recordSession({
  url,
  stopOnEnter: true,
  shots: true,
  headless: process.env.RECORD_HEADLESS === '1', // 仅供自动化测试
});

console.log('  已完成。可以关闭这个窗口。');
