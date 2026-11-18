/**
 * 只读守卫。
 *
 * 本系统的职责是“把平台上的签到状态读出来并展示”，不承担任何审核、导出、补录动作。
 * 因此所有经适配器发出的请求都要先过这里：命中写入/导出特征词直接抛错，绝不静默放行。
 *
 * 设计取舍：
 * - 用“特征词黑名单”而不是“白名单”，是因为两个平台路径未知，白名单会误伤读接口；
 *   黑名单对本项目风险面（审核通过/驳回/导出/导入/删除）覆盖度高。
 * - 命中即抛错而非仅告警：宁可功能不可用，也不能误写平台数据。
 */

const DENY_PATTERNS = [
  [/pass\.do/i, '审核通过'],
  [/unpass\.do/i, '审核驳回'],
  [/revoke\.do/i, '撤销审核'],
  [/\/auth\.do/i, '审核提交'],
  [/authBack\.do/i, '审核驳回'],
  [/export/i, '导出'],
  [/download/i, '下载'],
  [/import/i, '导入'],
  [/upload/i, '上传'],
  [/delete/i, '删除'],
  [/remove/i, '移除'],
  [/save/i, '保存'],
  [/submit/i, '提交'],
  [/update/i, '更新'],
  [/\/edit/i, '编辑'],
  [/\/add\.do/i, '新增'],
  [/reset/i, '重置'],
  [/logout/i, '登出'],
];

export class WriteBlockedError extends Error {
  constructor(url, label) {
    super(`只读守卫已拦截「${label}」操作：${url}。本系统不允许对平台做任何写入。`);
    this.name = 'WriteBlockedError';
    this.code = 'WRITE_BLOCKED';
  }
}

export function assertReadOnly(url) {
  for (const [re, label] of DENY_PATTERNS) {
    if (re.test(url)) throw new WriteBlockedError(url, label);
  }
}

export function isReadOnly(url) {
  try {
    assertReadOnly(url);
    return true;
  } catch {
    return false;
  }
}
