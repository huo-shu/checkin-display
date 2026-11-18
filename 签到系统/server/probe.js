import fs from 'node:fs';
import path from 'node:path';
import { PROBE } from './paths.js';

/**
 * 平台探测（只被动观察，不发任何业务请求）。
 *
 * 用途：第二课堂没有手册，不知道名单接口长什么样。
 * 做法：挂上 CDP 的 Network 域，记录“页面自己发出的”请求；由人去点刷新/翻页，
 * 我们只旁听并把候选接口、二维码元素、页面上的编码候选整理成报告。
 * 全程不点击平台按钮、不提交表单。
 */

const MAX_BODY = 400_000;

export async function probe(page, { seconds = 25, onEvent } = {}) {
  const client = await page.createCDPSession();
  await client.send('Network.enable');

  const reqs = new Map();
  const bodies = new Map();

  client.on('Network.requestWillBeSent', (ev) => {
    reqs.set(ev.requestId, {
      id: ev.requestId,
      url: ev.request.url,
      method: ev.request.method,
      type: ev.type,
      postData: ev.request.postData || '',
      status: 0,
      mimeType: '',
      ts: Date.now(),
    });
  });

  client.on('Network.responseReceived', (ev) => {
    const r = reqs.get(ev.requestId);
    if (!r) return;
    r.status = ev.response.status;
    r.mimeType = ev.response.mimeType || '';
  });

  client.on('Network.loadingFinished', async (ev) => {
    const r = reqs.get(ev.requestId);
    if (!r || r.status !== 200) return;
    const isJson = /json/i.test(r.mimeType);
    const isDoc = /html/i.test(r.mimeType);
    if (!isJson && !isDoc) return;
    try {
      const body = await client.send('Network.getResponseBody', { requestId: ev.requestId });
      const text = body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body;
      bodies.set(ev.requestId, text.slice(0, MAX_BODY));
    } catch {
      /* 有些响应体取不到，忽略 */
    }
  });

  onEvent?.({ type: 'probe-start', seconds });
  await new Promise((r) => setTimeout(r, seconds * 1000));

  // 页面结构候选：方形图片/画布 + 疑似编码文本
  const domInfo = await page
    .evaluate(() => {
      const squares = [...document.querySelectorAll('img, canvas')]
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            tag: el.tagName,
            id: el.id || '',
            cls: typeof el.className === 'string' ? el.className : '',
            src: (el.getAttribute('src') || '').slice(0, 120),
            w: Math.round(r.width),
            h: Math.round(r.height),
            square: Math.abs(r.width - r.height) / Math.max(r.width, r.height) < 0.15,
          };
        })
        .filter((x) => x.w >= 100 && x.h >= 100 && x.square)
        .sort((a, b) => b.w - a.w)
        .slice(0, 8);
      const text = (document.body?.innerText || '').slice(0, 6000);
      return { squares, text, title: document.title, url: location.href };
    })
    .catch(() => ({ squares: [], text: '', title: '', url: page.url() }));

  const codeHits = [...(domInfo.text || '').matchAll(/(?:活动编码|签到码|编码|口令)[：:\s]*([0-9A-Za-z]{4,12})/g)].map((m) => m[1]);

  const apis = [];
  for (const [id, r] of reqs) {
    const body = bodies.get(id);
    if (!body) continue;
    if (!/json/i.test(r.mimeType)) continue;
    let json;
    try {
      json = JSON.parse(body);
    } catch {
      continue;
    }
    apis.push(summarize(r, json));
  }

  apis.sort((a, b) => b.recordCount - a.recordCount);

  const report = {
    capturedAt: new Date().toISOString(),
    page: { url: domInfo.url, title: domInfo.title },
    apis,
    totalRequests: reqs.size,
    qrCandidates: domInfo.squares,
    codeCandidates: [...new Set(codeHits)],
    hint:
      'apis[].recordCount 最大、且字段里含姓名/学号的，通常就是名单接口。' +
      '把对应 url / method / params 填进 data/calibration/dekt.json 的 listApi，' +
      '再用 mapping 指向字段名（支持 a.b.c 形式）。',
  };

  try {
    fs.mkdirSync(PROBE, { recursive: true });
    const file = path.join(PROBE, `dekt-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(report, null, 2), 'utf8');
    report.file = file;
  } catch {
    /* 落盘失败不影响返回 */
  }

  await client.send('Network.disable').catch(() => {});
  await client.detach().catch(() => {});
  return report;
}

function summarize(req, json) {
  const arrays = [];
  const walk = (node, prefix, depth) => {
    if (!node || depth > 3) return;
    if (Array.isArray(node)) {
      arrays.push({ path: prefix, items: node });
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (v && typeof v === 'object') walk(v, prefix ? `${prefix}.${k}` : k, depth + 1);
      }
    }
  };
  walk(json, '', 0);

  const best = arrays.sort((a, b) => b.items.length - a.items.length)[0];
  const items = best?.items || [];
  const sampleObj = items.find((x) => x && typeof x === 'object') || {};
  const keys = Object.keys(sampleObj).slice(0, 40);

  const nameLike = keys.filter((k) => /name|姓名|xm|student/i.test(k));

  return {
    url: req.url.replace(/^https?:\/\/[^/]+/, ''),
    fullUrl: req.url,
    method: req.method,
    postData: (req.postData || '').slice(0, 300),
    arrayPath: best?.path || '',
    recordCount: items.length,
    keys,
    nameLikeKeys: nameLike,
    sample: items.slice(0, 3),
  };
}
