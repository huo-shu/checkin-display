/**
 * 第二课堂字段推断自测：用录制里看到的真实列构造样本，验证 inferMapping / isVerified。
 *   node tools/test-dekt-map.mjs
 */
import { inferMapping, isVerified, inferActivityKeys, columnStats } from '../server/adapters/dekt.js';

let pass = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log('  ok   ' + name);
  } else {
    console.log('  FAIL ' + name + (extra ? ' → ' + extra : ''));
    process.exitCode = 1;
  }
};

// 按名单弹窗的列顺序构造：学号 姓名 院系 班级 报名时间 报名状态 验证状态 验证时间
const row = {
  id: 'A1B2C3D4E5F60718293A4B5C6D7E8F90',
  activity_id: '71121247D66A454FA09C7BE621CAF264',
  activity_name: '防艾观影11.14',
  student_code: '202501084202',
  student_name: '曾毅涵',
  department_name: '环境与灾害治理学院',
  class_name: '环科B252',
  signup_time: '2026-11-13 23:19:12',
  signup_status: '已报名',
  verify_status: '已验证',
  verify_time: '2026-11-14 19:06:20',
};

const map = inferMapping([row]);
console.log('[映射]', JSON.stringify({ name: map.nameKey, no: map.noKey, verify: map.verifyKey }));

ok('姓名字段识别为 student_name', map.nameKey === 'student_name', map.nameKey);
ok('学号字段识别为 student_code', map.noKey === 'student_code', map.noKey);
ok('验证字段识别为 verify_status（不是 signup_status）', map.verifyKey === 'verify_status', map.verifyKey);

ok('已验证 → 已签到', isVerified('已验证') === true);
ok('未验证 → 未签到', isVerified('未验证') === false);
ok('已报名 不被误判为已签到', isVerified('已报名') === false);
ok('空值 → 未签到', isVerified('') === false);
ok('枚举 1 → 已签到', isVerified('1') === true);
ok('枚举 0 → 未签到', isVerified('0') === false);

// 换一套命名（下划线/驼峰）也应能识别
const alt = {
  stuName: '林明月',
  stuNo: '202501034101',
  college: '应急经济与物资保障学院',
  className: '营销B251',
  signStatus: '未签到',
};
const m2 = inferMapping([alt]);
console.log('[映射-备用]', JSON.stringify({ name: m2.nameKey, no: m2.noKey, verify: m2.verifyKey }));
ok('备用命名：姓名', m2.nameKey === 'stuName', m2.nameKey);
ok('备用命名：学号', m2.noKey === 'stuNo', m2.noKey);
ok('备用命名：状态', m2.verifyKey === 'signStatus', m2.verifyKey);
ok('未签到 → 未签到', isVerified('未签到') === false);

console.log(`\n通过 ${pass}/11\n`);

/* ---------------- 活动列表字段推断 ---------------- */
// 复现线上表现：每行都带一个相同的 32 位 activity_type_id，以及重复的「校级活动」列。
// 旧逻辑“取第一个 32 位 hex”会选中 activity_type_id，导致所有行 ID 相同、全部显示“当前”。
const sharedHex = 'F'.repeat(32);
const acts = [
  {
    activity_type_id: sharedHex,
    id: 'A1B2C3D4E5F60718293A4B5C6D7E8F90',
    activity_name: '防艾观影11.14',
    activity_level_name: '校级活动',
    start_time: '2026-11-14 19:00:00',
    end_time: '2026-11-14 21:00:00',
  },
  {
    activity_type_id: sharedHex,
    id: 'B1C2D3E4F5061728394A5B6C7D8E9F01',
    activity_name: '防艾观影11.15',
    activity_level_name: '校级活动',
    start_time: '2026-11-15 19:00:00',
    end_time: '2026-11-15 21:00:00',
  },
];

const keys = inferActivityKeys(acts);
console.log('\n[活动列表]', JSON.stringify({ id: keys.idKey, title: keys.titleKey, start: keys.startKey }));

ok('活动 ID 选中 id 列，而不是重复的 activity_type_id', keys.idKey === 'id', keys.idKey);
ok('标题选中 activity_name，而不是“校级活动”列', keys.titleKey === 'activity_name', keys.titleKey);
ok('开始时间选中 start_time', keys.startKey === 'start_time', keys.startKey);

const st = columnStats(acts);
ok('activity_type_id 被判为“非唯一”', st.activity_type_id.unique === false);
ok('activity_level_name 被判为“非唯一”', st.activity_level_name.unique === false);
ok('两行的 id 不同', acts[0].id !== acts[1].id);

console.log(`\n通过 ${pass} 项\n`);
