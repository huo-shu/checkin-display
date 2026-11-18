/**
 * 演示适配器。
 *
 * 存在的意义：平台账号、人机验证、活动 ID 都不在本机时，界面与轮询逻辑仍然要能被验证。
 * 行为尽量贴近真实活动：初始 60% 已签到，之后按泊松感缓慢增长，便于观察名单消减与节奏变化。
 */

const SURNAMES = '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤';
const GIVEN = ['子涵', '雨桐', '浩然', '思远', '嘉怡', '梓萱', '一鸣', '欣怡', '博文', '若曦', '宇航', '静怡', '晨曦', '天佑', '梦琪', '俊杰', '诗涵', '皓轩', '婉清', '泽宇', '雨欣', '子墨', '安琪', '睿哲'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makePeople(n, seed) {
  const rnd = mulberry32(seed);
  const set = new Set();
  const out = [];
  while (out.length < n) {
    const name = SURNAMES[Math.floor(rnd() * SURNAMES.length)] + GIVEN[Math.floor(rnd() * GIVEN.length)];
    if (set.has(name)) continue;
    set.add(name);
    const no = String(20230000 + Math.floor(rnd() * 89999));
    out.push({ id: no, name, no });
  }
  return out;
}

export function createMockAdapter(stage, ctx) {
  const seed = stage.id.split('').reduce((a, c) => a + c.charCodeAt(0), 7) * 131;
  const people = makePeople(stage.config.count || 48, seed);
  const signed = new Set();
  const initial = Math.floor(people.length * 0.6);
  for (let i = 0; i < initial; i++) signed.add(people[i].no);

  let codeText = String(100000 + Math.floor(mulberry32(seed + 1)() * 899999));
  let qrVersion = 0;
  let lastSignAt = 0;

  function qrSvg(version) {
    // 生成一个“看起来像二维码”的占位图：三个定位角 + 伪随机模块
    const n = 25;
    const rnd = mulberry32(seed + version * 977);
    let cells = '';
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const inFinder = (fx, fy) => x >= fx && x < fx + 7 && y >= fy && y < fy + 7;
        if (inFinder(0, 0) || inFinder(n - 7, 0) || inFinder(0, n - 7)) continue;
        if (rnd() > 0.52) cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
      }
    }
    const finder = (fx, fy) =>
      `<rect x="${fx}" y="${fy}" width="7" height="7"/><rect x="${fx + 1}" y="${fy + 1}" width="5" height="5" fill="#fff"/><rect x="${fx + 2}" y="${fy + 2}" width="3" height="3"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><g fill="#0b1220">${cells}${finder(0, 0)}${finder(n - 7, 0)}${finder(0, n - 7)}</g></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  return {
    id: stage.id,
    kind: 'mock',
    async ensureReady() {
      return { ok: true };
    },
    async readCode() {
      if (stage.mode === 'qr') {
        return { kind: 'image', imageDataUrl: qrSvg(qrVersion), note: `演示二维码 · 第 ${qrVersion + 1} 版` };
      }
      return { kind: 'text', text: codeText, note: '演示活动编码' };
    },
    async refreshCode() {
      qrVersion += 1;
      if (stage.mode === 'code') codeText = String(100000 + Math.floor(Math.random() * 899999));
      return { ok: true, message: '已刷新（演示）' };
    },
    async readRoster() {
      // 每 25 秒左右随机放行 1 人，模拟扫码
      const now = Date.now();
      if (now - lastSignAt > 25000 && signed.size < people.length && Math.random() > 0.25) {
        const rest = people.filter((p) => !signed.has(p.no));
        if (rest.length) {
          signed.add(rest[Math.floor(Math.random() * rest.length)].no);
          lastSignAt = now;
        }
      }
      return {
        expected: people,
        signed: people.filter((p) => signed.has(p.no)),
        source: '演示数据',
      };
    },
  };
}
