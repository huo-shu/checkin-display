import assert from 'node:assert';
import { assertReadOnly } from '../server/guard.js';
import { parseRosterText } from '../server/roster.js';
import { Engine } from '../server/engine.js';

let pass = 0;
const ok = (name, fn) => {
  try {
    fn();
    pass += 1;
    console.log('  ok   ' + name);
  } catch (e) {
    console.log('  FAIL ' + name + ' → ' + e.message);
    process.exitCode = 1;
  }
};

console.log('\n[1] 只读守卫');
const blocked = [
  '/duration/recheck/pass.do',
  '/duration/recheck/unpass.do',
  '/volunteer/hisduration/auth/auth.do',
  '/volunteer/hisduration/auth/authBack.do',
  '/activity/manage/exportExcel.do',
  '/activity/sign/delete.do',
  '/xsdw/import.do',
];
for (const u of blocked) {
  ok('拦截 ' + u, () => assert.throws(() => assertReadOnly(u)));
}
const allowed = [
  '/activity/sign/historyVolunteerDuration.do',
  '/duration/recheck/list.do',
  '/activity/manage_cp/listFromCache.do',
  '/volunteer/hisduration/auth/listFromCache.do',
];
for (const u of allowed) {
  ok('放行 ' + u, () => assertReadOnly(u));
}

console.log('\n[2] 名单解析');
ok('带表头 CSV', () => {
  const p = parseRosterText('姓名,学号\n张三,20230001\n李四,20230002\n');
  assert.equal(p.length, 2);
  assert.deepEqual(p[0], { id: '20230001', name: '张三', no: '20230001' });
});
ok('无表头 CSV', () => {
  const p = parseRosterText('张三,20230001\n李四,20230002\n');
  assert.equal(p.length, 2);
  assert.equal(p[1].name, '李四');
});
ok('去重与空行', () => {
  const p = parseRosterText('姓名,学号\n张三,1\n\n张三,1\n');
  assert.equal(p.length, 1);
});

console.log('\n[3] 轮询节奏（内置假适配器）');
const config = {
  activity: { name: 't' },
  stages: [{ id: 'zyh', title: 'A', adapter: 'zyh', mode: 'code', hint: '', config: { count: 20 } }],
  polling: { baseMs: 20000, minMs: 10000, maxIdleMs: 60000, maxBackoffMs: 180000, idleAfterMs: 120000 },
  display: {},
  initialStageIndex: 0,
};

// 不依赖真实平台：直接塞一个内存适配器，验证引擎的名单合并与节奏
const people = Array.from({ length: 20 }, (_, i) => ({ id: 'S' + i, name: '同学' + i, no: '2023' + String(i).padStart(4, '0') }));
const fake = {
  async ensureReady() {
    return { ok: true };
  },
  async readCode() {
    return { kind: 'text', text: '123456', note: 'test' };
  },
  async refreshCode() {
    return { ok: true };
  },
  async readMeta() {
    return { time: '', venue: '', source: '' };
  },
  async readRoster() {
    return { expected: people, signed: people.slice(0, 5), source: 'fake' };
  },
};
const engine = new Engine({ config, browser: {}, audit: () => {}, onChange: () => {} });
engine.adapters.set('zyh', fake);
await engine.start();
ok('首次读取到应到名单', () => assert.equal(engine.state.roster.expected, 20));
ok('未签到 = 应到 − 已签', () => {
  assert.equal(engine.state.roster.unsigned.length, 20 - engine.state.roster.signed);
});
ok('活跃期用基础节奏', () => {
  engine.lastChangeAt = Date.now();
  assert.equal(engine.computeInterval(), config.polling.baseMs);
});
ok('空闲 3 分钟放慢', () => {
  engine.lastChangeAt = Date.now() - 3 * 60 * 1000;
  assert.equal(engine.computeInterval(), 30000);
});
ok('空闲 15 分钟降到最慢', () => {
  engine.lastChangeAt = Date.now() - 15 * 60 * 1000;
  assert.equal(engine.computeInterval(), config.polling.maxIdleMs);
});
engine.stop();

console.log(`\n通过 ${pass} 项\n`);
