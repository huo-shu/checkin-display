import fs from 'node:fs';
import { CONFIG_FILE } from './paths.js';
import { applySelection } from './selection.js';

const DEFAULT_POLLING = {
  baseMs: 20000,      // 活动进行中的常规节奏
  minMs: 10000,       // 硬下限：任何情况下不得快于此值，防止压垮平台
  maxIdleMs: 60000,   // 长时间无变化后的慢速节奏
  maxBackoffMs: 180000, // 连续失败后的最大退避
  idleAfterMs: 120000,  // 多久无新增签到判定为“空闲”
};

const DEFAULT_STAGE = {
  id: 'stage',
  title: '签到',
  adapter: 'mock',
  mode: 'code', // code | qr
  hint: '',
  filterByStage: null,
  config: {},
};

export function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) throw new Error(`缺少配置文件：${CONFIG_FILE}`);
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));

  const config = {
    server: { port: 7801, host: '127.0.0.1' },
    activity: { name: '未命名活动', date: '', venue: '', org: '' },
    polling: { ...DEFAULT_POLLING },
    display: { showRecent: true, notice: '' },
    initialStageIndex: 0,
    ...raw,
    polling: { ...DEFAULT_POLLING, ...(raw.polling || {}) },
  };

  config.stages = (raw.stages || []).map((s, i) => ({
    ...DEFAULT_STAGE,
    ...s,
    index: i,
    config: s.config || {},
  }));

  if (!config.stages.length) throw new Error('config.json 至少需要配置一个 stage');

  for (const s of config.stages) {
    if (!['code', 'qr'].includes(s.mode)) throw new Error(`stage ${s.id}: mode 只能是 code 或 qr`);
  }
  if (config.polling.minMs < 5000) throw new Error('polling.minMs 不得小于 5000（保护平台）');

  return applySelection(config);
}
