/**
 * 生成新角色的 512×512 角色卡（public/img/role_<role>.webp）
 *
 * 流程：_role_card.html 里一次性加载全部模型（Rocketbox 正面朝 -X，页面内已转正），
 * 逐个 renderRole(i) 取 dataURL → 写 PNG → PIL 转 WebP（与既有 7 张同规格）。
 *
 * 用法：DISPLAY=:99 node scripts/gen_role_cards.js qiang you zheng ...
 */
const fs = require('fs');
const path = require('path');
const cdp = require('../test/cdp');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OUT = path.join(__dirname, '..', 'public', 'img');

(async () => {
  const roles = process.argv.slice(2);
  if (!roles.length) {
    console.error('用法: node scripts/gen_role_cards.js <role...>');
    process.exit(1);
  }
  const b = await cdp.launch({ width: 700, height: 700 });
  try {
    const url = 'http://127.0.0.1:8765/_role_card.html?roles=' + roles.join(',') + '&t=' + Date.now();
    await b.goto(url, 3000);
    for (let i = 0; i < 240; i++) {
      const err = await b.eval('window.__err || ""');
      if (err) throw new Error('页面报错: ' + err);
      const n = await b.eval('window.__count || 0');
      if (n >= roles.length) break;
      await sleep(500);
    }
    await sleep(600);
    const n = await b.eval('window.__count || 0');
    if (n < roles.length) throw new Error('只加载了 ' + n + '/' + roles.length + ' 个模型');

    const tmpDir = '/tmp/role-cards';
    fs.mkdirSync(tmpDir, { recursive: true });
    for (let i = 0; i < roles.length; i++) {
      const dataUrl = await b.eval('window.renderRole(' + i + ')');
      const b64 = String(dataUrl).split(',')[1];
      if (!b64) throw new Error('renderRole(' + i + ') 未返回图');
      fs.writeFileSync(path.join(tmpDir, roles[i] + '.png'), Buffer.from(b64, 'base64'));
      console.log('渲染 ' + roles[i] + '  ok');
    }
    console.log('PNG 输出到 ' + tmpDir);
  } finally {
    b.close();
  }
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
