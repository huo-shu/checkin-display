/**
 * 录制器的端到端自测：起一个假站点，让页面自己点击/输入/发请求，验证四类记录都落盘。
 *   node devtools/test-record.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { recordSession, buildSummary } from './record.mjs';

const PORT = 7819;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..', '签到系统', 'data', 'record', '_selftest');
const SECRET = 'zzz-not-a-real-secret-42';

const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>录制自测页</title></head>
<body>
  <h1>活动验证</h1>
  <form id="f" action="/activity/query.do" method="post">
    <input name="username" id="u" value="">
    <input name="password" id="p" type="password" value="" placeholder="请输入密码">
    <button id="query" type="button">查询名单</button>
  </form>
  <button id="other">打开名单</button>
  <script>
    // 拆开拼接：让服务端返回的 HTML 里不含完整口令，这样才能验证“DOM 里的值是否泄漏”
    const S = 'zzz-not' + '-a-real' + '-secret-42';
    document.getElementById('u').value = '张三';
    document.getElementById('p').value = S;
    document.getElementById('p').dispatchEvent(new Event('change', { bubbles: true }));

    document.getElementById('query').addEventListener('click', () => {
      fetch('/api/list.do?page=1', { method: 'POST', body: 'activityId=88&password=' + S })
        .then(r => r.json())
        .then(d => console.log('loaded', d.total));
    });
    setTimeout(() => document.getElementById('query').click(), 700);
    setTimeout(() => document.getElementById('other').click(), 1200);
    setTimeout(() => { history.pushState({}, '', '/activity/sign'); }, 1900);
  </script>
</body></html>`;

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/list.do')) {
    const payload = {
      code: 0,
      data: {
        total: 235,
        rows: [
          { id: 1, name: '王雨桐', studentNo: '20230001', status: '已签到' },
          { id: 2, name: '李子涵', studentNo: '20230002', status: '未签到' },
          { id: 3, name: '陈思远', studentNo: '20230003', status: '未签到' },
        ],
      },
    };
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(payload));
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});

await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
fs.rmSync(OUT, { recursive: true, force: true });

console.log('[录制自测] 启动…');
const result = await recordSession({
  url: `http://127.0.0.1:${PORT}/`,
  outDir: OUT,
  headless: true,
  seconds: 7,
  shots: true,
  profile: path.resolve(HERE, '..', '签到系统', 'data', 'record', '_selftest-profile'),
  log: () => {},
});

const read = (f) => fs.readFileSync(path.join(result.dir, f), 'utf8');
const events = read('events.jsonl').trim().split('\n').map(JSON.parse);
const nets = read('network.jsonl').trim().split('\n').map(JSON.parse);
const all = read('events.jsonl') + read('network.jsonl');

let pass = 0;
const ok = (name, cond) => {
  if (cond) {
    pass += 1;
    console.log('  ok   ' + name);
  } else {
    console.log('  FAIL ' + name);
    process.exitCode = 1;
  }
};

console.log('\n[结果]');
ok('捕获到点击事件', events.some((e) => e.type === 'click' && /查询名单|打开名单/.test(e.target?.text || '')));
ok('捕获到输入变更', events.some((e) => e.type === 'change'));
ok('捕获到单页路由跳转', events.some((e) => e.type === 'navigate' && e.kind === 'spa-pushState'));
ok('捕获到 console 输出', events.some((e) => e.type === 'console' && /loaded/.test(e.text || '')));
ok('捕获到 XHR 请求与响应体', nets.some((n) => n.url.includes('/api/list.do') && /王雨桐/.test(n.body || '')));
ok('捕获到请求参数', nets.some((n) => n.url.includes('/api/list.do') && /activityId=88/.test(n.postData || '')));
ok('密码字段已打码', !all.includes(SECRET) && events.some((e) => e.type === 'change' && e.value === '***'));
ok('密码参数已打码', nets.some((n) => n.url.includes('/api/list.do') && /password=\*\*\*/.test(n.postData || '')));
ok('生成了截图', fs.readdirSync(path.join(result.dir, 'screens')).length > 0);
ok('摘要含疑似名单接口', /疑似名单接口/.test(read('summary.md')) && /data\.rows/.test(read('summary.md')));

console.log(`\n  输出目录：${result.dir}`);
console.log(`  通过 ${pass}/10\n`);

server.close();
