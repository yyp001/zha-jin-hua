#!/usr/bin/env node
/**
 * 前端构建：src/js/*.js → public/js/*.js（压缩 + 混淆）
 *
 * 为什么要这一步：
 *   浏览器必须下载 JS 才能执行，所以前端代码「藏不住」。能做的只有让它在开发者
 *   工具里变成一堆 a/b/c，把人工阅读成本抬到不值得。真正值钱的逻辑（牌型判定、
 *   发牌随机、结算、赔率）本来就在服务端 game.js，前端只做渲染与交互。
 *
 * 目录约定：
 *   src/js/*.js      ← 唯一可读源码（不在静态目录，浏览器拿不到）
 *   public/js/*.js   ← 本脚本产出的混淆版（仓库内保留，因为部署是直接 node server.js）
 *
 * 刻意不参与混淆的文件：
 *   public/pets.js / public/phrases.js
 *     —— 服务端用 require 读同一份做白名单（单一数据源），混淆会破坏这个架构保证；
 *        且它们只是宠物名/动作名/台词文本这类数据，浏览器本来就要用，暴露无风险。
 *   public/vendor/*
 *     —— 第三方库（three.js 等），已是发行压缩版，无需二次处理。
 *
 * 用法：
 *   node scripts/build-frontend.js           构建
 *   node scripts/build-frontend.js --check   只校验产物是否与源码同步（CI 用，不写文件）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { minify } = require('terser');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'js');
const OUT = path.join(ROOT, 'public', 'js');
const CHECK = process.argv.includes('--check');

// 头部注释在混淆后会被删掉，这里统一补一行「这是产物，别改」，避免以后有人误改产物
const BANNER = '/*! 前端产物，由 scripts/build-frontend.js 从 src/js 生成，请勿直接修改 */\n';

// terser 配置：为什么这么写
//   mangle.properties = false  → 不混淆属性名。代码大量用 `window.Pets3D.init`、`state.players`
//                                这类跨文件约定，混淆属性名会直接打断模块间通信。
//   mangle.toplevel   = false  → 不混淆 IIFE 外的顶层名（本项目都是 IIFE，其实影响很小，
//                                但保留 false 更保险，避免动到面向全局的绑定）。
//   compress.passes   = 2      → 两轮压缩，让死代码消除更彻底一些（体积 / 时间可接受）。
//   format.ascii_only = false  → 保留中文注释与字符串原样，避免被转成 \uXXXX 反而变大。
const TERSER_OPTS = {
  compress: {
    passes: 2,
    drop_console: false,   // 保留 console，出问题时还能在控制台看到线索
    drop_debugger: true,
  },
  mangle: {
    properties: false,
    toplevel: false,
  },
  format: {
    ascii_only: false,
    comments: false,
    preamble: BANNER.trim(),
  },
};

function fmtKB(n) { return (n / 1024).toFixed(1) + ' KB'; }

async function build() {
  if (!fs.existsSync(SRC)) {
    console.error('找不到源码目录：' + SRC);
    process.exit(1);
  }
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.js')).sort();
  if (!files.length) {
    console.error('src/js 里没有 .js 文件');
    process.exit(1);
  }
  fs.mkdirSync(OUT, { recursive: true });

  let totalIn = 0, totalOut = 0;
  const report = [];
  const stale = [];

  for (const name of files) {
    const srcPath = path.join(SRC, name);
    const outPath = path.join(OUT, name);
    const code = fs.readFileSync(srcPath, 'utf8');
    let out;
    try {
      const r = await minify({ [name]: code }, TERSER_OPTS);
      if (!r || typeof r.code !== 'string') throw new Error('terser 未返回代码');
      out = r.code;
    } catch (e) {
      console.error('  ✗ ' + name + ' 压缩失败：' + (e && e.message));
      process.exitCode = 1;
      continue;
    }
    // 产物自检：语法必须仍然合法，否则整站会白屏
    try {
      new Function(out);   // 只解析不执行
    } catch (e) {
      console.error('  ✗ ' + name + ' 产物语法非法：' + (e && e.message));
      process.exitCode = 1;
      continue;
    }

    const inSize = Buffer.byteLength(code, 'utf8');
    const outSize = Buffer.byteLength(out, 'utf8');
    totalIn += inSize; totalOut += outSize;
    const ratio = inSize ? Math.round((1 - outSize / inSize) * 100) : 0;
    report.push({ name, inSize, outSize, ratio });

    if (CHECK) {
      const cur = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
      if (cur !== out) stale.push(name);
    } else {
      fs.writeFileSync(outPath, out);
    }
  }

  if (CHECK) {
    if (stale.length) {
      console.error('产物与源码不同步（请运行 npm run build）：' + stale.join(', '));
      process.exit(1);
    }
    console.log('产物与源码一致：' + files.length + ' 个文件');
    return;
  }

  // 打印体积对比表，方便判断收益
  const w = Math.max(...report.map((r) => r.name.length));
  console.log('前端构建完成（压缩 + 混淆）\n');
  report.forEach((r) => {
    console.log('  ' + r.name.padEnd(w) + '  ' +
      fmtKB(r.inSize).padStart(9) + ' → ' + fmtKB(r.outSize).padStart(9) +
      '  -' + String(r.ratio).padStart(2) + '%');
  });
  const totalRatio = totalIn ? Math.round((1 - totalOut / totalIn) * 100) : 0;
  console.log('\n  合计 ' + fmtKB(totalIn) + ' → ' + fmtKB(totalOut) + '  （-' + totalRatio + '%）');
  console.log('  产物目录: public/js/  源码目录: src/js/');
}

build().catch((e) => { console.error(e); process.exit(1); });
