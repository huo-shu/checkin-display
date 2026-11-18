import { createAdapter } from './adapters/index.js';
import { loadRosterFile } from './roster.js';
import { saveSelection } from './selection.js';

const keyOf = (p) => String(p.no || p.id || p.name || '').trim();
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const jitter = (ms) => Math.round(ms * (0.94 + Math.random() * 0.12));

// 按姓名拼音排序（Node 自带完整 ICU，zh 排序即拼音序）
const byName = new Intl.Collator('zh-Hans-CN', { usage: 'sort', sensitivity: 'base' });

// “刚签到”只认这个时间窗内的验证记录，避免把历史数据当成新签到
const FRESH_MS = 10 * 60 * 1000;

/**
 * 轮询引擎。
 *
 * 直接回应用户提出的两个疑虑：
 *  1) “一直点导出会不会太频繁” → 本系统从不点导出。导出会在服务端生成文件，是重操作且有副作用；
 *     这里只打列表接口（读），并且有 minMs 硬下限 + 单飞 + 退避三重约束。
 *  2) “一直点刷新不确定能不能及时更新” → 不刷新整页。整页刷新会重建 DOM、丢掉亮码页状态，
 *     而且每次刷新都是一次完整页面渲染。这里用增量接口轮询，并给出明确的“数据新鲜度”。
 *
 * 节奏策略：
 *  - 活动进行中（近 2 分钟有新增签到）：baseMs（默认 20s）
 *  - 长时间无变化：逐级放慢到 maxIdleMs（默认 60s）
 *  - 连续失败：指数退避至 maxBackoffMs（默认 180s）
 *  - 未登录/未校准：直接降到 maxIdleMs 并暂停，不空转
 *  - 无大屏连接：降到最慢，保证不白烧请求
 */
export class Engine {
  constructor({ config, browser, audit, onChange }) {
    this.config = config;
    this.browser = browser;
    this.audit = audit;
    this.onChange = onChange;
    this.adapter = null;
    this.adapters = new Map();
    this.stageData = new Map();
    this.timer = null;
    this.codeTimer = null;
    this.busy = false;
    this.clients = 0;
    this.startedAt = Date.now();
    this.lastChangeAt = 0;
    this.errorStreak = 0;
    this.currentDelay = config.polling.baseMs;

    this.state = {
      activity: config.activity,
      stageIndex: clamp(config.initialStageIndex || 0, 0, config.stages.length - 1),
      stages: config.stages.map((s) => ({ id: s.id, title: s.title, mode: s.mode, status: 'pending' })),
      code: { kind: 'none', text: '', imageDataUrl: '', updatedAt: 0, note: '正在读取…' },
      roster: {
        expected: 0,
        signed: 0,
        unsigned: [],
        signedList: [],
        listMode: 'unsigned',
        missingRoster: false,
        recent: [],
        source: '',
      },
      sync: {
        state: 'idle',
        lastOkAt: 0,
        lastTryAt: 0,
        nextAt: 0,
        intervalMs: config.polling.baseMs,
        error: '',
        reason: '',
        requests: 0,
      },
      notice: config.display?.notice || '',
      serverTime: Date.now(),
    };
  }

  snapshot() {
    return {
      ...this.state,
      serverTime: Date.now(),
      stageMeta: this.currentStageMeta(),
      stageInfo: this.currentStageInfo(),
      stagesInfo: this.config.stages.map((s) => this.infoOf(s)),
      polling: this.config.polling,
      display: this.config.display,
    };
  }

  /** 只暴露面板需要的少量配置，避免把整份 config 推到前端 */
  currentStageInfo() {
    return this.infoOf(this.currentStage());
  }

  infoOf(stage) {
    const c = stage.config || {};
    return {
      id: stage.id,
      adapter: stage.adapter,
      activityId: c.activityId || '',
      activityName: c.activityName || c.activityTitle || '',
      host: c.host || '',
      captureEveryMs: Number(c.captureEveryMs) || 0,
    };
  }

  currentStage() {
    return this.config.stages[this.state.stageIndex];
  }

  currentStageMeta() {
    const s = this.currentStage();
    return { id: s.id, title: s.title, mode: s.mode, hint: s.hint, adapter: s.adapter, index: this.state.stageIndex };
  }

  emit() {
    this.state.serverTime = Date.now();
    this.onChange?.(this.snapshot());
  }

  adapterFor(stage) {
    if (!this.adapters.has(stage.id)) {
      this.adapters.set(
        stage.id,
        createAdapter(stage, { config: this.config, browser: this.browser, audit: this.audit })
      );
    }
    return this.adapters.get(stage.id);
  }

  /** 按阶段 ID 取适配器（不切换当前阶段），供活动列表等旁路调用 */
  adapterForId(stageId) {
    const stage = this.config.stages.find((s) => s.id === stageId);
    if (!stage) throw new Error(`未知阶段：${stageId}`);
    return this.adapterFor(stage);
  }

  setClients(n) {
    this.clients = n;
  }

  async start() {
    await this.activate(this.state.stageIndex, { silent: true });
  }

  async activate(index, { silent = false } = {}) {
    const stage = this.config.stages[index];
    if (!stage) return;
    this.clearTimer();
    this.state.stageIndex = index;
    this.adapter = this.adapterFor(stage);

    this.state.stages = this.config.stages.map((s, i) => ({
      id: s.id,
      title: s.title,
      mode: s.mode,
      status: i < index ? 'done' : i === index ? 'active' : 'pending',
    }));

    this.state.code = { kind: 'none', text: '', imageDataUrl: '', updatedAt: 0, note: '正在读取…' };
    this.state.roster = {
      expected: 0,
      signed: 0,
      unsigned: [],
      signedList: [],
      listMode: stage.mode === 'qr' ? 'unsigned' : 'unsigned',
      missingRoster: false,
      recent: this.stageData.get(stage.id)?.recent || [],
      source: '',
    };
    this.errorStreak = 0;
    this.currentDelay = this.config.polling.baseMs;
    if (!silent) this.emit();

    await this.readCode({ quiet: true });
    this.startCodeTimer();
    await this.tick('阶段切换');
  }

  /**
   * 动态码的“重新取图”节奏。
   *
   * 为什么需要：第二课堂的亮码是一人一刷，码可能在服务端自动轮换。
   * 我们展示的是页面截图的副本，如果平台自己换了码而截图没更新，屏幕上就是一个失效码。
   * 定时重取只是一次 DOM 截图，不发请求、不点按钮，因此可以安全地做。
   * 注意：这与“刷新二维码”（点平台的刷新按钮）是两件事，后者会消耗掉当前码，只能由人触发。
   */
  startCodeTimer() {
    this.clearCodeTimer();
    const ms = Number(this.currentStage().config?.captureEveryMs || 0);
    if (!Number.isFinite(ms) || ms < 5000) return;
    this.codeTimer = setTimeout(async () => {
      await this.readCode({ quiet: true });
      this.startCodeTimer();
    }, ms);
    if (this.codeTimer.unref) this.codeTimer.unref();
  }

  clearCodeTimer() {
    if (this.codeTimer) clearTimeout(this.codeTimer);
    this.codeTimer = null;
  }

  async readCode({ quiet = false } = {}) {
    const stage = this.currentStage();
    try {
      const code = await this.adapter.readCode();
      this.state.code = { ...code, updatedAt: Date.now() };
      this.emit();
      return code;
    } catch (e) {
      this.state.code = { kind: 'none', text: '', imageDataUrl: '', updatedAt: Date.now(), note: e.message };
      if (!quiet) this.emit();
      return this.state.code;
    }
  }

  async refreshCode() {
    try {
      const r = await this.adapter.refreshCode();
      await this.readCode({ quiet: true });
      this.emit();
      return { ok: !!r?.ok, message: r?.message || (r?.ok ? '已刷新' : '刷新失败'), stage: this.currentStage().id };
    } catch (e) {
      this.state.code = { ...this.state.code, note: e.message };
      this.emit();
      return { ok: false, message: e.message };
    }
  }

  /** 单飞：上一次没跑完就跳过本次，避免请求堆积 */
  async tick(reason) {
    if (this.busy) return;
    this.busy = true;
    const stage = this.currentStage();
    const sync = this.state.sync;
    sync.lastTryAt = Date.now();
    sync.reason = reason;

    try {
      const ready = await this.adapter.ensureReady();
      if (!ready.ok) {
        sync.state = ready.needLogin ? 'login' : 'paused';
        sync.error = '';
        sync.reason = ready.reason || '';
        this.currentDelay = this.config.polling.maxIdleMs;
      } else {
        sync.state = 'polling';
        this.emit();
        const data = await this.adapter.readRoster();
        this.applyRoster(stage, data);
        sync.state = 'ok';
        sync.lastOkAt = Date.now();
        sync.error = '';
        sync.reason = data.source || '';
        sync.requests += 1;
        this.errorStreak = 0;
        this.currentDelay = this.computeInterval();
      }
    } catch (e) {
      if (e.code === 'AUTH_EXPIRED') {
        // 会话过期：提示人工重新登录，并把节奏降到最慢，别拿失效会话反复撞
        sync.state = 'login';
        sync.reason = e.message;
        sync.error = '';
        this.errorStreak = 0;
        this.currentDelay = this.config.polling.maxIdleMs;
      } else {
        this.errorStreak += 1;
        sync.state = 'error';
        sync.error = e.message;
        this.currentDelay = Math.min(
          this.config.polling.maxBackoffMs,
          this.computeInterval() * Math.pow(2, Math.min(this.errorStreak, 4))
        );
      }
    } finally {
      this.busy = false;
      sync.intervalMs = this.currentDelay;
      this.schedule();
      this.emit();
    }
  }

  /** 缓存按「阶段 + 活动」隔离：换活动不能沿用上一场的对比基线 */
  activityKeyOf(stage) {
    return String(stage.config?.activityId || stage.config?.activityName || 'default');
  }

  cacheKeyOf(stage) {
    return `${stage.id}:${this.activityKeyOf(stage)}`;
  }

  /** 按阶段取缓存（跨阶段过滤用，忽略活动维度） */
  dataOfStage(stageId) {
    for (const [k, v] of this.stageData) {
      if (k === stageId || k.startsWith(stageId + ':')) return v;
    }
    return null;
  }

  applyRoster(stage, data) {
    const fileRoster = stage.config?.rosterFile ? loadRosterFile(stage.config.rosterFile) : null;
    // 适配器返回数组（哪怕是空数组）就以它为准；返回 null 表示“平台给不了应到名单”，才回退到本地排班表
    const expectedFromPlatform = Array.isArray(data.expected);
    let expected = expectedFromPlatform ? data.expected : fileRoster?.people || [];
    const signed = data.signed || [];
    const signedKeys = new Set(signed.map(keyOf));

    // 跨阶段过滤：第二课堂只统计“已在志愿汇签到”的人
    if (stage.filterByStage) {
      const prev = this.dataOfStage(stage.filterByStage);
      if (prev && prev.signed.size) {
        expected = expected.filter((p) => prev.signed.has(keyOf(p)));
      }
    }

    const cacheKey = this.cacheKeyOf(stage);
    const prev = this.stageData.get(cacheKey);
    const now = Date.now();
    const recent = prev?.recent ? [...prev.recent] : [];

    // 只把「确实刚验证」的人算作刚签到：
    // 1) 必须相对本活动上一次快照是新增的；2) 验证时间必须落在 10 分钟窗口内。
    // 少了第 2 条，首次加载/换活动时会把历史记录成批显示成“刚签到”。
    if (prev && prev.signed.size) {
      for (const p of signed) {
        if (prev.signed.has(keyOf(p))) continue;
        const at = Number(p.verifyAt) || now;
        if (now - at > FRESH_MS) continue;
        recent.unshift({ name: p.name, no: p.no, at });
      }
    }

    const kept = recent
      .filter((r) => now - r.at <= FRESH_MS)
      .sort((a, b) => b.at - a.at)
      .slice(0, 6);

    const unsigned = expected
      .filter((p) => !signedKeys.has(keyOf(p)))
      .sort((a, b) => byName.compare(a.name, b.name) || String(a.no).localeCompare(String(b.no)));
    const signedList = [...signed].sort(
      (a, b) => byName.compare(a.name, b.name) || String(a.no).localeCompare(String(b.no))
    );

    if (kept.length && kept[0].at > (prev?.lastSeenAt || 0)) {
      this.lastChangeAt = now;
    }

    this.stageData.set(cacheKey, {
      signed: signedKeys,
      expected: expected.map(keyOf),
      recent: kept,
      lastSeenAt: kept[0]?.at || 0,
    });

    this.state.roster = {
      expected: expected.length,
      signed: signed.length,
      unsigned,
      signedList,
      listMode: expected.length ? 'unsigned' : 'signed',
      missingRoster: !expected.length,
      recent: kept,
      source: data.source || '',
    };
  }

  computeInterval() {
    const p = this.config.polling;
    const idleFor = Date.now() - (this.lastChangeAt || this.startedAt);
    let iv = p.baseMs;
    if (idleFor > p.idleAfterMs) iv = Math.round(p.baseMs * 1.5);
    if (idleFor > p.idleAfterMs * 2.5) iv = Math.round(p.baseMs * 2.5);
    if (idleFor > p.idleAfterMs * 5) iv = p.maxIdleMs;
    if (this.clients === 0 && Date.now() - this.startedAt > 120000) iv = Math.max(iv, p.maxIdleMs);
    return clamp(iv, p.minMs, p.maxIdleMs);
  }

  schedule() {
    this.clearTimer();
    const delay = jitter(this.currentDelay);
    this.state.sync.nextAt = Date.now() + delay;
    this.timer = setTimeout(() => this.tick('定时同步'), delay);
    if (this.timer.unref) this.timer.unref();
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** 人工触发：立刻同步一次，并把节奏重置回常规值 */
  async syncNow() {
    this.lastChangeAt = Date.now();
    this.errorStreak = 0;
    this.currentDelay = this.config.polling.baseMs;
    await this.tick('手动同步');
    return this.snapshot();
  }

  /** 从平台列表里选定活动：写 selection.json、重建适配器、立刻重读 */
  async selectActivity(stageId, { id, title }) {
    const stage = this.config.stages.find((s) => s.id === stageId);
    if (!stage) throw new Error(`未知阶段：${stageId}`);
    if (!id) throw new Error('缺少活动 ID');

    stage.config = { ...stage.config, activityId: id };
    if (title) {
      if (stage.adapter === 'dekt') stage.config.activityName = title;
      else stage.config.activityTitle = title;
    }
    saveSelection(stageId, { id, title });

    // 适配器在创建时缓存了活动 ID，换活动必须重建
    this.adapters.delete(stageId);
    if (this.currentStage().id === stageId) {
      this.adapter = this.adapterFor(stage);
      this.state.activity = { ...this.state.activity, name: title || this.state.activity.name };
      this.state.roster = { expected: 0, signed: 0, unsigned: [], signedList: [], listMode: 'unsigned', missingRoster: false, recent: [], source: '' };
      this.errorStreak = 0;
      this.currentDelay = this.config.polling.baseMs;
      this.emit();
      await this.readCode({ quiet: true });
      await this.tick('切换活动');
    }
    this.emit();
    return this.snapshot();
  }

  stop() {
    this.clearTimer();
    this.clearCodeTimer();
  }
}
