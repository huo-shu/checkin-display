import fs from 'node:fs';
import path from 'node:path';
import { DATA } from './paths.js';

/**
 * 活动选择（运行时绑定）。
 *
 * 为什么不写回 config.json：配置里还有注释性字段和手写顺序，程序回写容易把它弄乱；
 * 而且活动是每场变的，配置是每题变的，分开更清晰。selection.json 优先级高于 config。
 */

const FILE = path.join(DATA, 'selection.json');

export function loadSelection() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return {};
  }
}

export function saveSelection(stageId, sel) {
  const all = loadSelection();
  all[stageId] = { ...sel, at: Date.now() };
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(all, null, 2), 'utf8');
  return all;
}

/** 把 selection.json 覆盖到 config 上 */
export function applySelection(config) {
  const sel = loadSelection();
  let headerFrom = null;
  for (const stage of config.stages) {
    const s = sel[stage.id];
    if (!s || !s.id) continue;
    stage.config = { ...stage.config, activityId: s.id };
    if (s.code) stage.config.activityCode = s.code;
    if (s.title) {
      if (stage.adapter === 'dekt') stage.config.activityName = s.title;
      else stage.config.activityTitle = s.title;
      if (!headerFrom) headerFrom = s.title;
    }
  }
  // 大屏顶部的活动名跟着当前绑定走，避免选完活动标题还是 config 里的旧值
  if (headerFrom) config.activity = { ...config.activity, name: headerFrom };
  return config;
}
