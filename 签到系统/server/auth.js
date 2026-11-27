/**
 * 操作人会话。
 *
 * 规则（按使用场景定）：
 *  - 第一次进入需要验证；之后只要一直在操作就不掉线
 *  - 60 秒没有受保护操作 → 自动失效（防止无人看守时被误触）
 *  - 换绑活动不再注销（换活动是连续工作，反复验证只会碍事）
 *  - 会话只在内存，进程重启即失效
 */

const NAME_RE = /^[\u4e00-\u9fa5]{2,10}$/;
// 口令来自 .env（OPERATOR_PASSWORD），对外发布版默认 password。
// 不在源码里保存任何具体口令；调用时读取，便于现场改完 .env 后重启生效。
const passwordOf = () => process.env.OPERATOR_PASSWORD || 'password';
// 允许用环境变量压低超时，便于自动化测试
const IDLE_MS = Number(process.env.CHECKIN_IDLE_MS) > 0 ? Number(process.env.CHECKIN_IDLE_MS) : 60 * 1000;

let session = null;

export function login(name, password) {
  const n = String(name ?? '').trim();
  if (!NAME_RE.test(n)) return { ok: false, error: '姓名需为 2~10 个汉字' };
  if (String(password ?? '') !== passwordOf()) return { ok: false, error: '密码不正确' };
  session = { name: n, at: Date.now(), lastActiveAt: Date.now() };
  return { ok: true, operator: n };
}

export function logout() {
  session = null;
}

/** 每次受保护操作都续期 */
export function touch() {
  if (session) session.lastActiveAt = Date.now();
}

export function isExpired() {
  return !!session && Date.now() - session.lastActiveAt > IDLE_MS;
}

/** 校验并续期：返回是否有效 */
export function requireOperator() {
  if (!session) return false;
  if (Date.now() - session.lastActiveAt > IDLE_MS) {
    session = null;
    return false;
  }
  session.lastActiveAt = Date.now();
  return true;
}

export function operatorName() {
  if (!session) return '';
  if (Date.now() - session.lastActiveAt > IDLE_MS) return '';
  return session.name;
}

export function remainingMs() {
  if (!session) return 0;
  return Math.max(0, IDLE_MS - (Date.now() - session.lastActiveAt));
}

export const IDLE_TIMEOUT_MS = IDLE_MS;
