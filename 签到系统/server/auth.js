/**
 * 操作人校验。
 *
 * 目的只有一个：防止非校青协管理人员误操作这套软件。不是账号体系，所以：
 *  - 密码是固定的共享口令，写在代码里（用户明确要求）
 *  - 会话只存在内存里，进程重启即失效，每次打开软件都要重新输入
 *  - 换绑活动会主动注销，避免"换了活动还是上一个人"的操作留痕错位
 */

const NAME_RE = /^[\u4e00-\u9fa5]{2,10}$/;
const PASSWORD = 'xqx-gly-hdqd';

let session = null;

export function login(name, password) {
  const n = String(name ?? '').trim();
  if (!NAME_RE.test(n)) return { ok: false, error: '姓名需为 2~10 个汉字' };
  if (String(password ?? '') !== PASSWORD) return { ok: false, error: '密码不正确' };
  session = { name: n, at: Date.now() };
  return { ok: true, operator: n };
}

export function logout() {
  session = null;
}

export function operatorName() {
  return session?.name || '';
}

export function requireOperator() {
  return !!session;
}

/** 换绑活动后强制重新登录 */
export function invalidate() {
  session = null;
}
