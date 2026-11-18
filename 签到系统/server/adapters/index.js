import { createMockAdapter } from './mock.js';
import { createZyhAdapter } from './zyh.js';
import { createDektAdapter } from './dekt.js';

const FACTORIES = {
  mock: createMockAdapter,
  zyh: createZyhAdapter,
  dekt: createDektAdapter,
};

export function createAdapter(stage, ctx) {
  const f = FACTORIES[stage.adapter];
  if (!f) throw new Error(`未知适配器：${stage.adapter}（可选：${Object.keys(FACTORIES).join(' / ')}）`);
  return f(stage, ctx);
}

export const ADAPTER_NAMES = Object.keys(FACTORIES);
