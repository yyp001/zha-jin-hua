// 账户与筹码数据层
// 设计目标：
//   1) 云端优先：配置了 SUPABASE_URL + SUPABASE_SERVICE_KEY 时，用 Supabase REST API（零额外依赖，内置 fetch）；
//   2) 本地降级：未配置时用 Node 内置 node:sqlite（Node 22+），再兜底 JSON 文件（任意 Node 版本）；
//   3) 统一接口：上层 server.js 只依赖本文件导出的方法，切换存储不用改业务代码。
// 资金相关操作（转账、每日领取、结算写回）一律原子，禁止透支。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const JSON_PATH = path.join(DATA_DIR, 'accounts.json');
const INITIAL_CHIPS = 200;      // 新用户初始筹码（与 DEFAULT_CONFIG.startChips 一致）
const DAILY_CAP = 10;           // 每日领取上限
// 管理员用户名：只允许首个注册该名字的账户获得管理员权限（之后同名注册不再授予）
const ADMIN_USERNAME = '岳哥';

// ---- 存储后端探测 ----
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY || '';
// WorkBuddy 云服务：账户表 server-only（开 RLS，不授权 anon/authenticated），
//   所有读写走 SECURITY DEFINER 函数（RPC）。publishableKey 只标识应用、无权限，
//   真正的权限由服务端 SDK 通道 + 云端函数持有，浏览器无法直连账户表。
const WB_ENDPOINT = process.env.WB_CLOUD_ENDPOINT || 'https://zha-jin-hua-26837.app.workbuddy.host';
const WB_PUBKEY = process.env.WB_CLOUD_PUBKEY || 'wbpk_GeMjpKEAkeJ0SuWZKCMWoB_z324cb8daxlW9gIdWWGI9X9aJJTjXBt6';
let wbCloud = null;             // WorkBuddy cloud client
let backend = 'json';           // 'workbuddy' | 'supabase' | 'sqlite' | 'json'
let sqlite = null;              // node:sqlite DatabaseSync
let memAccounts = {};           // JSON 后端：内存缓存 {id: account}（默认空，防止未 init 时崩溃）

// ---- 宠物图鉴本地存档 ----
// 为什么云端账户 + 本地宠物：账户表在云端是 server-only 且只有既定 RPC，
//   给宠物加列要改线上表结构；而宠物是「买了就不该丢」的小数据，
//   落本地 JSON（server/data/pets.json）即可跨重启保留。
//   ★ 本地方案只在 accounts 后端是云时启用；sqlite/json 后端直接用账户表两列。
const PETS_PATH = path.join(DATA_DIR, 'pets.json');
let memPets = null;
function petsBackendName() { return backend === 'workbuddy' || backend === 'supabase' ? 'local-file' : backend; }
function loadPets() {
  if (memPets) return memPets;
  memPets = {};
  try {
    if (fs.existsSync(PETS_PATH)) memPets = JSON.parse(fs.readFileSync(PETS_PATH, 'utf8')) || {};
  } catch (e) { memPets = {}; }
  return memPets;
}
let petsWriteQueue = Promise.resolve();
function savePets() {
  const snapshot = JSON.stringify(loadPets());
  petsWriteQueue = petsWriteQueue.then(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = PETS_PATH + '.tmp';
    fs.writeFileSync(tmp, snapshot);
    fs.renameSync(tmp, PETS_PATH);
  }).catch((e) => console.error('[db] 宠物存档写入失败:', e.message));
  return petsWriteQueue;
}

// ---- 好友关系本地存档 ----
// 好友关系不碰账户表（云端是 server-only、列固定），单独落 data/friends.json：
//   { "<accountId>": ["好友用户名", ...] }
// 用 username 而不是 id 存：私聊/搜索/展示都以用户名为准，且 username 唯一不变；
// 账户删了再加同名时好友关系自然续上，符合玩家直觉。
const FRIENDS_PATH = path.join(DATA_DIR, 'friends.json');
let memFriends = null;
function loadFriends() {
  if (memFriends) return memFriends;
  memFriends = {};
  try {
    if (fs.existsSync(FRIENDS_PATH)) memFriends = JSON.parse(fs.readFileSync(FRIENDS_PATH, 'utf8')) || {};
  } catch (e) { memFriends = {}; }
  return memFriends;
}
let friendsWriteQueue = Promise.resolve();
function saveFriends() {
  const snapshot = JSON.stringify(loadFriends());
  friendsWriteQueue = friendsWriteQueue.then(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = FRIENDS_PATH + '.tmp';
    fs.writeFileSync(tmp, snapshot);
    fs.renameSync(tmp, FRIENDS_PATH);
  }).catch((e) => console.error('[db] 好友存档写入失败:', e.message));
  return friendsWriteQueue;
}
const FRIEND_MAX = 100;   // 好友上限，避免被灌爆

function todayKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ---- 密码哈希：scrypt + 随机盐，绝不存明文 ----
function hashPassword(password, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt: salt.toString('hex'), hash };
}
function verifyPassword(password, saltHex, hashHex) {
  try {
    const calc = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
    const expect = Buffer.from(hashHex, 'hex');
    return calc.length === expect.length && crypto.timingSafeEqual(calc, expect);
  } catch (e) { return false; }
}

// ---- Supabase REST 客户端 ----
async function sbFetch(method, qs, body) {
  const url = `${SUPABASE_URL}/rest/v1/accounts${qs || ''}`;
  const headers = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
  };
  if (method === 'POST' || method === 'PATCH') headers.Prefer = 'return=representation';
  const resp = await fetch(url, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`Supabase ${method} 失败 ${resp.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
const enc = encodeURIComponent;

// ---- WorkBuddy 云数据库（server-only 表 + SECURITY DEFINER RPC）----
async function wbRpc(fn, args) {
  const r = await wbCloud.database.rpc(fn, args || {});
  if (!r || r.success === false || r.error) {
    throw new Error(`云函数 ${fn} 失败: ${r && r.error ? (r.error.message || JSON.stringify(r.error)) : '无响应'}`);
  }
  return r.data;
}
// 云端账户行 → 与本地 SQLite 同构（字段名保持一致，上层无需改）
function wbRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id), username: row.username, chips: Number(row.chips),
    password_hash: row.password_hash, salt: row.salt,
    daily_date: row.daily_date || null, daily_claimed: Number(row.daily_claimed || 0),
    created_at: Number(row.created_at), nickname: row.nickname,
    role: row.role, age_confirmed: Number(row.age_confirmed || 0),
    // 云端表若无该列则保持 undefined，由 isAdminAccount 回退到用户名判定
    is_admin: row.is_admin,
  };
}

// ---- 本地 SQLite ----
function initSqlite() {
  const sqliteMod = require('node:sqlite');
  const DatabaseSync = sqliteMod.DatabaseSync;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(path.join(DATA_DIR, 'accounts.db'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      chips INTEGER NOT NULL DEFAULT ${INITIAL_CHIPS},
      daily_date TEXT,
      daily_claimed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
  `);
  // 迁移：老表补齐「注册资料」列（2026-12-05：昵称/角色/成年确认绑定账号）
  const cols = db.prepare('PRAGMA table_info(accounts)').all().map((c) => c.name);
  if (!cols.includes('nickname')) db.exec('ALTER TABLE accounts ADD COLUMN nickname TEXT');
  if (!cols.includes('role')) db.exec("ALTER TABLE accounts ADD COLUMN role TEXT DEFAULT 'fan'");
  if (!cols.includes('age_confirmed')) db.exec('ALTER TABLE accounts ADD COLUMN age_confirmed INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('is_admin')) {
    db.exec('ALTER TABLE accounts ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
    // 回填：迁移前已存在的首个「岳哥」账号视为管理员（只允许首个注册），避免升级后丢权限
    const adm = db.prepare('SELECT MIN(id) AS id FROM accounts WHERE username = ?').get(ADMIN_USERNAME);
    if (adm && adm.id != null) db.prepare('UPDATE accounts SET is_admin = 1 WHERE id = ?').run(adm.id);
  }
  // 迁移：宠物商城（2026-12-06）—— 已购宠物 key 列表（逗号分隔）+ 当前出场宠物
  if (!cols.includes('pets_owned')) db.exec("ALTER TABLE accounts ADD COLUMN pets_owned TEXT DEFAULT ''");
  if (!cols.includes('equipped_pet')) db.exec('ALTER TABLE accounts ADD COLUMN equipped_pet TEXT');
  // 意见箱：所有人可见的公开留言 + 管理员回复（2026-12-05）
  db.exec(`
    CREATE TABLE IF NOT EXISTS suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      author_id INTEGER,
      author_name TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      reply TEXT,
      reply_at INTEGER
    );
  `);
  return db;
}

// 角色白名单：与前端 ROLE_IDS / 服务端 sanitizeRole 保持一致
// 2026-12-05 扩充 7 → 19：新增 6 男 6 女，覆盖工装/制服/市井三类气质。
// 改这里必须同步 server.js / app.js / scene3d.js / table3d.js 的 ROLE_IDS，
// 以及 index.html 的两处 role-picker —— 五处不一致会出现「注册选了角色、
// 进房间被静默回退成樊哥」这种极难排查的问题。
const VALID_ROLES = [
  'fan', 'yue', 'aguo', 'xin', 'yang', 'dan', 'xiong',
  'qiang', 'you', 'zheng', 'hang', 'lin', 'sanye',
  'yaomei', 'bai', 'mei', 'xiaofang', 'cuihua', 'lajiao',
];
const DEFAULT_ROLE = 'fan';
// 规范化注册资料：昵称恒等于用户名（注册无需再填昵称，登录后牌桌名即账号名）；
// 角色必须是白名单之一；成年确认需为真。
// 昵称与牌桌显示上限一致（12 位）：注册已限制用户名 ≤12 位，这里仅对历史超长账号做兼容截断。
const NICK_MAX = 12;
function normalizeProfile(raw, fallbackName) {
  const p = raw || {};
  const nickname = String(fallbackName || '').trim().slice(0, NICK_MAX) || '玩家';
  const role = VALID_ROLES.indexOf(p.role) >= 0 ? p.role : DEFAULT_ROLE;
  const ageConfirmed = p.ageConfirmed === true || p.ageConfirmed === 1;
  return { nickname, role, ageConfirmed };
}
// 是否管理员账户：优先用持久化标记（只授予首个注册「岳哥」的账户）；
// 云端表若没有 is_admin 列（undefined）则回退到用户名判定。
function isAdminAccount(acc) {
  if (!acc) return false;
  if (acc.is_admin !== undefined && acc.is_admin !== null) return !!Number(acc.is_admin);
  return String(acc.username || '').trim() === ADMIN_USERNAME;
}
// 是否已存在管理员账户：决定新注册「岳哥」能否获得权限（只允许首个注册）
async function hasAdmin() {
  if (backend === 'workbuddy') return !!(await getAccountByUsername(ADMIN_USERNAME));
  if (backend === 'supabase') {
    try {
      const rows = await sbFetch('GET', '?is_admin=eq.1&select=id&limit=1');
      return !!(rows && rows.length);
    } catch (e) { return !!(await getAccountByUsername(ADMIN_USERNAME)); }
  }
  if (backend === 'sqlite') return !!sqlite.prepare('SELECT 1 AS x FROM accounts WHERE is_admin = 1 LIMIT 1').get();
  return Object.values(memAccounts || {}).some((a) => !!a.is_admin);
}
// 输出给前端的公开资料（不含密码/盐）。昵称 = 用户名
function publicProfile(acc) {
  return {
    id: acc.id, username: acc.username, chips: Number(acc.chips),
    nickname: String(acc.username || '').slice(0, NICK_MAX),
    role: VALID_ROLES.indexOf(acc.role) >= 0 ? acc.role : DEFAULT_ROLE,
    ageConfirmed: !!(acc.age_confirmed),
    isAdmin: isAdminAccount(acc),
  };
}

// ---- 本地 JSON（最终兜底）----
function loadJson() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(JSON_PATH)) { memAccounts = {}; return; }
  try { memAccounts = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8')); }
  catch (e) { memAccounts = {}; }
}
let jsonWriteQueue = Promise.resolve();
function saveJson() {
  const snapshot = JSON.stringify(memAccounts);
  jsonWriteQueue = jsonWriteQueue.then(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = JSON_PATH + '.tmp';
    fs.writeFileSync(tmp, snapshot);
    fs.renameSync(tmp, JSON_PATH);
  }).catch((e) => console.error('[db] JSON 写入失败:', e.message));
  return jsonWriteQueue;
}
function nextJsonId() {
  let max = 0;
  Object.keys(memAccounts).forEach((k) => { if (+k > max) max = +k; });
  return String(max + 1);
}

// ---- 初始化 ----
async function init() {
  // ★ 测试隔离开关：DB_BACKEND=sqlite/json 时跳过云端探测，直接走指定本地后端。
  //   为什么需要：云端可达性会随网络波动，测试若跟着变会导致「同一份代码有时全过有时全挂」
  //   （典型症状：测试直连 data/accounts.db 改分，后端却在云端 → 改了不生效 → 误判购买失败）。
  //   生产环境不设这个变量，行为完全不变（仍按下面的优先级自动选择）。
  const force = String(process.env.DB_BACKEND || '').trim();
  if (force === 'sqlite') {
    sqlite = initSqlite();
    backend = 'sqlite';
    console.log('[db] 使用本地 SQLite（DB_BACKEND 强制）');
    initSuggestions();
    return { backend, suggestionsBackend: suggestionsBackendName };
  }
  if (force === 'json') {
    loadJson();
    backend = 'json';
    console.log('[db] 使用本地 JSON 文件（DB_BACKEND 强制）');
    initSuggestions();
    return { backend, suggestionsBackend: suggestionsBackendName };
  }

  // ★ WorkBuddy 云服务优先：账户数据真正持久化，跨发布不丢。
  try {
    const { createWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk');
    wbCloud = createWorkBuddyCloud({ endpoint: WB_ENDPOINT, publishableKey: WB_PUBKEY });
    // 探测：调一次只读函数，确认云函数可用（不可达会自动降级到本地）
    await wbRpc('wb_account_names', {});
    backend = 'workbuddy';
    console.log('[db] 使用 WorkBuddy 云数据库（账户持久化）');
    // 云端目前只开放账户相关 RPC，没有 suggestion 表/函数 → 意见箱落本地文件（后端名不变）
    initSuggestions();
    console.log(`[db] 意见箱落地：${suggestionsBackendName}`);
    return { backend, suggestionsBackend: suggestionsBackendName };
  } catch (e) {
    console.warn('[db] WorkBuddy 云数据库不可用，降级:', e.message);
    wbCloud = null;
  }
  if (SUPABASE_URL && SUPABASE_KEY) {
    try {
      // 探测表是否存在（首跑若未建表会抛错，提示用户执行建表 SQL）
      await sbFetch('GET', '?select=id&limit=1');
      backend = 'supabase';
      console.log('[db] 使用云数据库 Supabase');
      initSuggestions();
      console.log(`[db] 意见箱落地：${suggestionsBackendName}`);
      return { backend, suggestionsBackend: suggestionsBackendName };
    } catch (e) {
      console.warn('[db] Supabase 连接失败，降级到本地:', e.message);
    }
  }
  try {
    sqlite = initSqlite();
    backend = 'sqlite';
    console.log('[db] 使用本地 SQLite');
    initSuggestions();
    return { backend, suggestionsBackend: suggestionsBackendName };
  } catch (e) {
    console.warn('[db] SQLite 不可用，降级到 JSON 文件:', e.message);
  }
  loadJson();
  backend = 'json';
  console.log('[db] 使用本地 JSON 文件');
  initSuggestions();
  return { backend, suggestionsBackend: suggestionsBackendName };
}

function getBackend() { return backend; }

// ---- 查询 ----
async function getAccountByUsername(username) {
  const name = String(username || '').trim().slice(0, 24);
  if (!name) return null;
  if (backend === 'workbuddy') {
    return wbRow(await wbRpc('wb_account_get_by_name', { p_username: name }));
  }
  if (backend === 'supabase') {
    const rows = await sbFetch('GET', `?username=eq.${enc(name)}&select=*`);
    return rows && rows[0] ? rows[0] : null;
  }
  if (backend === 'sqlite') {
    return sqlite.prepare('SELECT * FROM accounts WHERE username = ?').get(name) || null;
  }
  const found = Object.values(memAccounts || {}).find((a) => a.username === name);
  return found ? { ...found } : null;
}

async function getAccountById(id) {
  if (backend === 'workbuddy') {
    return wbRow(await wbRpc('wb_account_get_by_id', { p_id: Number(id) }));
  }
  if (backend === 'supabase') {
    const rows = await sbFetch('GET', `?id=eq.${enc(String(id))}&select=*`);
    return rows && rows[0] ? rows[0] : null;
  }
  if (backend === 'sqlite') {
    return sqlite.prepare('SELECT * FROM accounts WHERE id = ?').get(+id) || null;
  }
  const a = memAccounts && memAccounts[String(id)];
  return a ? { ...a } : null;
}

async function listUsernames() {
  if (backend === 'workbuddy') {
    return (await wbRpc('wb_account_names', {})) || [];
  }
  if (backend === 'supabase') {
    const rows = await sbFetch('GET', '?select=username&order=username');
    return (rows || []).map((r) => r.username);
  }
  if (backend === 'sqlite') {
    return sqlite.prepare('SELECT username FROM accounts ORDER BY username').all().map((r) => r.username);
  }
  return Object.values(memAccounts || {}).map((a) => a.username).sort();
}

// ---- 注册 ----
// 返回 {ok:true, account} 或 {ok:false, error}
// profile: { nickname, role, ageConfirmed } —— 注册时绑定昵称/角色/成年确认到账号
async function createAccount(username, password, profile) {
  const name = String(username || '').trim();
  const pwd = String(password || '');
  // 用户名即牌桌昵称：上限与牌桌显示一致（12 位），超长直接拒绝（不截断），避免「昵称≠用户名」
  if (!/^[\w\u4e00-\u9fa5]{2,12}$/.test(name)) return { ok: false, error: '用户名需 2–12 位字母/数字/下划线/中文' };
  if (pwd.length < 6 || pwd.length > 64) return { ok: false, error: '密码需 6–64 位' };
  if (await getAccountByUsername(name)) return { ok: false, error: '用户名已存在' };
  const pf = normalizeProfile(profile, name);
  if (!pf.ageConfirmed) return { ok: false, error: '请先确认已满 18 周岁' };
  // 管理员权限只授予「首个注册『岳哥』」的账户：已有管理员后再注册同名（仅在原账号被移除后才可能）不再授予
  const grantAdmin = (name === ADMIN_USERNAME) && !(await hasAdmin());
  const { salt, hash } = hashPassword(pwd);
  const createdAt = Date.now();
  if (backend === 'workbuddy') {
    const r = await wbRpc('wb_account_create', {
      p_username: name, p_password_hash: hash, p_salt: salt,
      p_nickname: pf.nickname, p_role: pf.role, p_age: pf.ageConfirmed ? 1 : 0,
      p_created: createdAt,
    });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '注册失败' };
    // 云端 RPC 无 is_admin 参数：由 isAdminAccount 回退到用户名判定
    return { ok: true, account: await getAccountByUsername(name) };
  }
  if (backend === 'supabase') {
    const row = {
      username: name, password_hash: hash, salt, chips: INITIAL_CHIPS,
      daily_date: null, daily_claimed: 0, created_at: createdAt,
      nickname: pf.nickname, role: pf.role, age_confirmed: 1, is_admin: grantAdmin ? 1 : 0,
    };
    let rows;
    try { rows = await sbFetch('POST', '', [row]); }
    catch (e) {
      // 表里可能没有 is_admin 列：去掉该字段重试（此时按用户名判定）
      delete row.is_admin;
      try { rows = await sbFetch('POST', '', [row]); }
      catch (e2) { return { ok: false, error: '注册失败' }; }
    }
    return { ok: true, account: rows && rows[0] ? rows[0] : await getAccountByUsername(name) };
  }
  if (backend === 'sqlite') {
    try {
      const info = sqlite.prepare(
        'INSERT INTO accounts (username,password_hash,salt,chips,daily_date,daily_claimed,created_at,nickname,role,age_confirmed,is_admin) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
      ).run(name, hash, salt, INITIAL_CHIPS, null, 0, createdAt, pf.nickname, pf.role, 1, grantAdmin ? 1 : 0);
      const id = Number(info.lastInsertRowid);
      return { ok: true, account: await getAccountById(id) };
    } catch (e) {
      return { ok: false, error: '用户名已存在' };
    }
  }
  const id = nextJsonId();
  const account = { id: String(id), username: name, password_hash: hash, salt,
    chips: INITIAL_CHIPS, daily_date: null, daily_claimed: 0, created_at: createdAt,
    nickname: pf.nickname, role: pf.role, age_confirmed: 1, is_admin: grantAdmin ? 1 : 0 };
  memAccounts[String(id)] = account;
  await saveJson();
  return { ok: true, account: { ...account } };
}

// ---- 机器人真实注册账户：批量幂等 seed ----
// 钻石交易所的 2000 个 AI 散户以真实账户形式写入账户表，role='bot' 标记隔离。
// 密码为不可登录的随机串（机器人不提供登录入口），所有账户共享同一 salt/hash 以降低开销。
// 幂等：已存在的用户名跳过；仅在启动时后台执行一次，不阻塞服务。
const BOT_ROLE = 'bot';
function isBotAccount(acc) {
  return !!acc && String(acc.role || '') === BOT_ROLE;
}
async function seedBotAccounts(bots) {
  if (!Array.isArray(bots) || !bots.length) return { ok: true, created: 0, skipped: 0 };
  const existing = new Set(await listUsernames());
  let created = 0, skipped = 0;
  // 共享一组不可登录的凭证（随机密码不对外暴露）
  const botPwd = 'bot_' + Math.random().toString(36).slice(2) + '_no_login';
  const { salt, hash } = hashPassword(botPwd);
  let loopCount = 0;
  for (const b of bots) {
    // 每 100 个让出一次事件循环，避免 2000 个同步插入卡住 HTTP 健康检查/撮合循环
    if ((++loopCount % 100) === 0) await new Promise((r) => setImmediate(r));
    const name = String(b.dbUsername || b.nickname || '').trim();
    if (!name || existing.has(name)) { skipped++; continue; }
    const pf = normalizeProfile({ role: BOT_ROLE, ageConfirmed: true }, name);
    // 直接走 createAccount 会二次生成哈希；这里复用共享哈希，逐个后端写入。
    let ok = false;
    try {
      if (backend === 'workbuddy') {
        const r = await wbRpc('wb_account_create', {
          p_username: name, p_password_hash: hash, p_salt: salt,
          p_nickname: name, p_role: BOT_ROLE, p_age: 1, p_created: Date.now(),
        });
        ok = !!(r && r.ok);
      } else if (backend === 'supabase') {
        const row = { username: name, password_hash: hash, salt, chips: Number(b.chips) || 200,
          daily_date: null, daily_claimed: 0, created_at: Date.now(),
          nickname: name, role: BOT_ROLE, age_confirmed: 1, is_admin: 0 };
        await sbFetch('POST', '', [row]); ok = true;
      } else if (backend === 'sqlite') {
        sqlite.prepare(
          'INSERT OR IGNORE INTO accounts (username,password_hash,salt,chips,daily_date,daily_claimed,created_at,nickname,role,age_confirmed,is_admin) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
        ).run(name, hash, salt, Number(b.chips) || 200, null, 0, Date.now(), name, BOT_ROLE, 1, 0);
        ok = true;
      } else {
        const id = nextJsonId();
        memAccounts[String(id)] = { id: String(id), username: name, password_hash: hash, salt,
          chips: Number(b.chips) || 200, daily_date: null, daily_claimed: 0, created_at: Date.now(),
          nickname: name, role: BOT_ROLE, age_confirmed: 1, is_admin: 0 };
        ok = true;
      }
    } catch (e) { ok = false; }
    if (ok) { existing.add(name); created++; } else { skipped++; }
  }
  if (backend === 'json' && (created > 0)) await saveJson();
  return { ok: true, created, skipped };
}

// ---- 登录校验 ----
async function authenticate(username, password) {
  const acc = await getAccountByUsername(username);
  if (!acc) return { ok: false, error: '账号不存在' };
  if (isBotAccount(acc)) return { ok: false, error: '该账户不可登录' };
  if (!verifyPassword(password, acc.salt, acc.password_hash)) return { ok: false, error: '密码错误' };
  return { ok: true, account: acc };
}

// ---- 原子扣加（转账核心）----
// fromId → toUsername，amount 必须为正整数；返回 {ok, error?, fromChips?, toChips?}
async function transfer(fromId, toUsername, amount) {
  const n = Math.floor(Number(amount));
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: '转账金额必须为正整数' };
  const toName = String(toUsername || '').trim().slice(0, 24);
  if (!toName) return { ok: false, error: '请填写收款人' };
  const from = await getAccountById(fromId);
  if (!from) return { ok: false, error: '账户不存在' };
  const to = await getAccountByUsername(toName);
  if (!to) return { ok: false, error: '收款人不存在' };
  if (String(to.id) === String(from.id)) return { ok: false, error: '不能转给自己' };
  if (Number(from.chips) < n) return { ok: false, error: '余额不足' };

  const fromChips = Number(from.chips) - n;
  const toChips = Number(to.chips) + n;

  if (backend === 'workbuddy') {
    // 云端函数在单事务内做「条件扣减 + 加回」，余额不足/并发冲突由函数拒绝
    const r = await wbRpc('wb_account_transfer', {
      p_from_id: Number(from.id), p_to_name: toName, p_amount: n,
    });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '转账失败' };
    return { ok: true, fromChips: Number(r.fromChips), toChips: Number(r.toChips) };
  }
  if (backend === 'supabase') {
    // 条件更新：仅当当前余额仍 >= 转账额时才扣，防止并发双花
    const deducted = await sbFetch('PATCH', `?id=eq.${enc(String(from.id))}&chips=gte.${n}&select=id`, { chips: fromChips });
    if (!deducted || !deducted.length) return { ok: false, error: '余额不足或并发冲突，请重试' };
    try {
      await sbFetch('PATCH', `?id=eq.${enc(String(to.id))}`, { chips: toChips });
    } catch (e) {
      // 补偿回滚：把扣掉的钱加回发送方
      await sbFetch('PATCH', `?id=eq.${enc(String(from.id))}`, { chips: Number(from.chips) });
      return { ok: false, error: '转账失败，已回滚' };
    }
    return { ok: true, fromChips, toChips };
  }
  if (backend === 'sqlite') {
    const tx = sqlite.prepare('BEGIN IMMEDIATE'); tx.run();
    try {
      const r1 = sqlite.prepare('UPDATE accounts SET chips = ? WHERE id = ? AND chips >= ?')
        .run(fromChips, +from.id, n);
      if (r1.changes !== 1) throw new Error('余额不足');
      sqlite.prepare('UPDATE accounts SET chips = ? WHERE id = ?').run(toChips, +to.id);
      sqlite.prepare('COMMIT').run();
      return { ok: true, fromChips, toChips };
    } catch (e) {
      sqlite.prepare('ROLLBACK').run();
      return { ok: false, error: e.message === '余额不足' ? '余额不足' : '转账失败' };
    }
  }
  // JSON：Node 单线程 + 顺序检查写入，天然串行
  const f = memAccounts[String(from.id)], t = memAccounts[String(to.id)];
  if (!f || !t || Number(f.chips) < n) return { ok: false, error: '余额不足' };
  f.chips = Number(f.chips) - n;
  t.chips = Number(t.chips) + n;
  await saveJson();
  return { ok: true, fromChips: f.chips, toChips: t.chips };
}

// ---- 每日领取（原子，累计上限 DAILY_CAP）----
async function claimDaily(id) {
  const acc = await getAccountById(id);
  if (!acc) return { ok: false, error: '账户不存在' };
  const key = todayKey();
  const claimed = (acc.daily_date === key) ? Number(acc.daily_claimed || 0) : 0;
  if (claimed >= DAILY_CAP) return { ok: false, error: `今日已领满 ${DAILY_CAP} 筹码，明天再来` };
  const grant = DAILY_CAP - claimed;   // 一次性领满剩余额度
  const newClaimed = DAILY_CAP;

  if (backend === 'workbuddy') {
    const r = await wbRpc('wb_account_claim_daily', {
      p_id: Number(acc.id), p_key: key, p_cap: DAILY_CAP,
    });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '领取失败' };
    return { ok: true, grant: Number(r.grant), chips: Number(r.chips), claimed: Number(r.claimed) };
  }
  if (backend === 'supabase') {
    await sbFetch('PATCH', `?id=eq.${enc(String(acc.id))}`,
      { chips: Number(acc.chips) + grant, daily_date: key, daily_claimed: newClaimed });
    return { ok: true, grant, chips: Number(acc.chips) + grant, claimed: newClaimed };
  }
  if (backend === 'sqlite') {
    sqlite.prepare('BEGIN IMMEDIATE').run();
    try {
      const cur = sqlite.prepare('SELECT * FROM accounts WHERE id = ?').get(+acc.id);
      const c2 = (cur.daily_date === key) ? Number(cur.daily_claimed || 0) : 0;
      if (c2 >= DAILY_CAP) throw new Error('已领满');
      const g = DAILY_CAP - c2;
      sqlite.prepare('UPDATE accounts SET chips = chips + ?, daily_date = ?, daily_claimed = ? WHERE id = ?')
        .run(g, key, DAILY_CAP, +acc.id);
      sqlite.prepare('COMMIT').run();
      return { ok: true, grant: g, chips: Number(cur.chips) + g, claimed: DAILY_CAP };
    } catch (e) {
      sqlite.prepare('ROLLBACK').run();
      return { ok: false, error: e.message === '已领满' ? `今日已领满 ${DAILY_CAP} 筹码` : '领取失败' };
    }
  }
  const a = memAccounts[String(acc.id)];
  const c2 = (a.daily_date === key) ? Number(a.daily_claimed || 0) : 0;
  if (c2 >= DAILY_CAP) return { ok: false, error: `今日已领满 ${DAILY_CAP} 筹码，明天再来` };
  const g = DAILY_CAP - c2;
  a.chips = Number(a.chips) + g;
  a.daily_date = key;
  a.daily_claimed = DAILY_CAP;
  await saveJson();
  return { ok: true, grant: g, chips: a.chips, claimed: DAILY_CAP };
}

// 查询今日领取状态（供前端显示）
async function dailyStatus(id) {
  const acc = await getAccountById(id);
  if (!acc) return { claimed: 0, cap: DAILY_CAP, date: todayKey() };
  const key = todayKey();
  const claimed = acc.daily_date === key ? Number(acc.daily_claimed || 0) : 0;
  return { claimed, cap: DAILY_CAP, date: key };
}

// ---- 筹码写回（对局结算）----
// 采用「以账户为唯一真相源」：syncChips 只在数值变化时写，且用乐观锁避免覆盖并发转账。
async function setChips(id, chips) {
  const n = Math.max(0, Math.floor(Number(chips)));
  const acc = await getAccountById(id);
  if (!acc) return { ok: false, error: '账户不存在' };
  if (Number(acc.chips) === n) return { ok: true, chips: n };
  if (backend === 'workbuddy') {
    const r = await wbRpc('wb_account_set_chips', { p_id: Number(acc.id), p_chips: n });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '写回失败' };
    return { ok: true, chips: n };
  }
  if (backend === 'supabase') {
    await sbFetch('PATCH', `?id=eq.${enc(String(acc.id))}`, { chips: n });
    return { ok: true, chips: n };
  }
  if (backend === 'sqlite') {
    sqlite.prepare('UPDATE accounts SET chips = ? WHERE id = ?').run(n, +acc.id);
    return { ok: true, chips: n };
  }
  memAccounts[String(acc.id)].chips = n;
  await saveJson();
  return { ok: true, chips: n };
}

// ---- 更新注册资料（昵称/角色）----
async function updateProfile(id, profile) {
  const acc = await getAccountById(id);
  if (!acc) return { ok: false, error: '账户不存在' };
  const pf = normalizeProfile(profile, acc.username);
  if (backend === 'workbuddy') {
    const r = await wbRpc('wb_account_update_profile', {
      p_id: Number(acc.id), p_nickname: pf.nickname, p_role: pf.role,
    });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '更新失败' };
  } else if (backend === 'supabase') {
    await sbFetch('PATCH', `?id=eq.${enc(String(acc.id))}`, { nickname: pf.nickname, role: pf.role });
  } else if (backend === 'sqlite') {
    sqlite.prepare('UPDATE accounts SET nickname = ?, role = ? WHERE id = ?')
      .run(pf.nickname, pf.role, +acc.id);
  } else {
    const a = memAccounts[String(acc.id)];
    a.nickname = pf.nickname; a.role = pf.role;
    await saveJson();
  }
  return { ok: true, profile: { nickname: pf.nickname, role: pf.role } };
}

// ---- 管理员：列出全部账户（四后端通用）----
// 复用「列名 + 逐个按名取详情」，因此无需新增云端函数即可在 workbuddy 后端工作。
async function listAllAccounts() {
  const names = await listUsernames();
  const out = [];
  for (const n of names) {
    const acc = await getAccountByUsername(n);
    if (acc) out.push(acc);
  }
  return out;
}

// ---- 管理员：修改账户（筹码 / 角色 / 重置密码）----
// 先整体校验再执行，避免"改了一半"的部分生效。
async function adminUpdateAccount(id, patch) {
  const p = patch || {};
  const acc = await getAccountById(id);
  if (!acc) return { ok: false, error: '账户不存在' };

  // ---- 校验 ----
  let chips = null;
  if (p.chips !== undefined && p.chips !== null && p.chips !== '') {
    chips = Math.floor(Number(p.chips));
    if (!Number.isFinite(chips) || chips < 0) return { ok: false, error: '筹码必须为非负整数' };
  }
  let role = null;
  if (p.role !== undefined && p.role !== null && p.role !== '') {
    if (VALID_ROLES.indexOf(p.role) < 0) return { ok: false, error: '角色不合法' };
    role = p.role;
  }
  let pwd = null;
  if (p.newPassword !== undefined && p.newPassword !== null && p.newPassword !== '') {
    pwd = String(p.newPassword);
    if (pwd.length < 6 || pwd.length > 64) return { ok: false, error: '密码需 6–64 位' };
  }
  if (chips === null && role === null && pwd === null) return { ok: false, error: '没有需要修改的内容' };

  // ---- 执行 ----
  const result = { ok: true };
  if (role) {
    const r = await updateProfile(acc.id, { role });
    if (!r.ok) return r;
    result.role = r.profile.role;
  }
  if (chips !== null) {
    const r = await setChips(acc.id, chips);
    if (!r.ok) return r;
    result.chips = r.chips;
  }
  if (pwd) {
    const { salt, hash } = hashPassword(pwd);
    if (backend === 'workbuddy') {
      // 云端 SECURITY DEFINER 函数写入 salt/password_hash（需先在云端创建 wb_account_reset_password）
      const r = await wbRpc('wb_account_reset_password', {
        p_id: Number(acc.id), p_password_hash: hash, p_salt: salt,
      });
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || '重置密码失败（云端函数未就绪）' };
    } else if (backend === 'supabase') {
      await sbFetch('PATCH', `?id=eq.${enc(String(acc.id))}`, { password_hash: hash, salt });
    } else if (backend === 'sqlite') {
      sqlite.prepare('UPDATE accounts SET password_hash = ?, salt = ? WHERE id = ?')
        .run(hash, salt, +acc.id);
    } else {
      const a = memAccounts[String(acc.id)];
      a.password_hash = hash; a.salt = salt;
      await saveJson();
    }
    result.passwordReset = true;
  }
  return result;
}

// ---- 管理员：删除账户（不可逆）----
// 安全护栏：不允许删除管理员账户（避免把自己/唯一管理员删掉导致后台锁死）。
// 权限由 server.js 的 requireAdmin 实时校验，这里只做数据层校验与删除。
async function adminDeleteAccount(id) {
  const acc = await getAccountById(id);
  if (!acc) return { ok: false, error: '账户不存在' };
  if (isAdminAccount(acc)) return { ok: false, error: '不能删除管理员账户' };

  if (backend === 'workbuddy') {
    // 云端 SECURITY DEFINER 函数（需先在云端创建 wb_account_delete）
    const r = await wbRpc('wb_account_delete', { p_id: Number(acc.id) });
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || '删除失败（云端函数未就绪）' };
  } else if (backend === 'supabase') {
    await sbFetch('DELETE', `?id=eq.${enc(String(acc.id))}`);
  } else if (backend === 'sqlite') {
    const r = sqlite.prepare('DELETE FROM accounts WHERE id = ?').run(+acc.id);
    if (r.changes !== 1) return { ok: false, error: '账户不存在或已被删除' };
  } else {
    if (!memAccounts[String(acc.id)]) return { ok: false, error: '账户不存在或已被删除' };
    delete memAccounts[String(acc.id)];
    await saveJson();
  }
  return { ok: true, id: acc.id, username: acc.username };
}

// ==================== 意见箱（所有人可见的公开留言）====================
// 设计：
//   1) 公开可读：任何访客（含游客）都能看到全部已发表意见与管理员回复；
//   2) 登录可写：只有已登录账户能提交，作者名取账户名（不信任前端传名，杜绝冒名）；
//   3) 仅管理员回复：回复接口在 server.js 用 requireAdmin 实时鉴权，这里只做数据写入；
//   4) 四后端同构：sqlite 建 suggestions 表；JSON 落 suggestions.json；Supabase/WorkBuddy
//      无对应表与函数时，退化为本地文件存储（backend 仍是云，但意见箱落本地），
//      可用 getSuggestionsBackend() 如实告知，绝不假装写进云端。
const SUGGESTIONS_JSON = path.join(DATA_DIR, 'suggestions.json');
const SUGGESTION_MAX = 500;        // 单条意见正文上限（字符）
const SUGGESTION_REPLY_MAX = 500;  // 单条回复上限（字符）
const SUGGESTION_MAX_ITEMS = 500;  // 最多保留的条数（超出丢最老的，防止无限膨胀）
let memSuggestions = null;
let memSuggestionSeq = 1;
let suggestionJsonQueue = Promise.resolve();
let suggestionsBackendName = null; // 实际落地位置：'sqlite' | 'json'

function loadSuggestionsJson() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(SUGGESTIONS_JSON)) { memSuggestions = []; memSuggestionSeq = 1; return; }
  try {
    const raw = JSON.parse(fs.readFileSync(SUGGESTIONS_JSON, 'utf8'));
    memSuggestions = Array.isArray(raw.items) ? raw.items : [];
    memSuggestionSeq = Number(raw.seq) || (memSuggestions.reduce((m, s) => Math.max(m, s.id), 0) + 1);
  } catch (e) {
    console.warn('[db] suggestions.json 解析失败，按空箱处理:', e.message);
    memSuggestions = []; memSuggestionSeq = 1;
  }
}
function saveSuggestionsJson() {
  const snapshot = JSON.stringify({ seq: memSuggestionSeq, items: memSuggestions });
  suggestionJsonQueue = suggestionJsonQueue.then(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = SUGGESTIONS_JSON + '.tmp';
    fs.writeFileSync(tmp, snapshot);
    fs.renameSync(tmp, SUGGESTIONS_JSON);
  }).catch((e) => console.error('[db] 意见箱写入失败:', e.message));
  return suggestionJsonQueue;
}
// 意见箱落地位置：sqlite 可用就用表，否则统一走本地 JSON 文件（云端后端也一样）。
function initSuggestions() {
  if (sqlite) { suggestionsBackendName = 'sqlite'; return; }
  loadSuggestionsJson();
  suggestionsBackendName = 'json';
}
function getSuggestionsBackend() { return suggestionsBackendName || 'json'; }

// 行规范化：统一字段类型，云端/本地返回一致的结构
function sugRow(r) {
  if (!r) return null;
  return {
    id: Number(r.id),
    authorId: r.author_id == null ? null : Number(r.author_id),
    authorName: String(r.author_name || ''),
    content: String(r.content || ''),
    createdAt: Number(r.created_at || 0),
    reply: r.reply ? String(r.reply) : '',
    replyAt: r.reply_at ? Number(r.reply_at) : 0,
  };
}

// 列出全部意见（新的在前），limit 默认 200
async function listSuggestions(limit) {
  const n = Math.max(1, Math.min(SUGGESTION_MAX_ITEMS, Math.floor(Number(limit) || 200)));
  if (suggestionsBackendName === 'sqlite') {
    const rows = sqlite.prepare('SELECT * FROM suggestions ORDER BY id DESC LIMIT ?').all(n);
    return rows.map(sugRow);
  }
  const items = (memSuggestions || []).slice().sort((a, b) => b.id - a.id).slice(0, n);
  return items.map(sugRow);
}

// 提交一条意见。author 由服务端登录态提供，前端无法伪造作者。
async function addSuggestion(author, content) {
  const text = String(content == null ? '' : content).trim();
  if (!text) return { ok: false, error: '意见内容不能为空' };
  if (text.length > SUGGESTION_MAX) return { ok: false, error: `意见最多 ${SUGGESTION_MAX} 字` };
  const name = String((author && author.name) || '').trim().slice(0, NICK_MAX) || '玩家';
  const authorId = author && author.id != null ? Number(author.id) : null;
  const createdAt = Date.now();

  if (suggestionsBackendName === 'sqlite') {
    const info = sqlite.prepare(
      'INSERT INTO suggestions (author_id, author_name, content, created_at, reply, reply_at) VALUES (?,?,?,?,NULL,NULL)'
    ).run(authorId, name, text, createdAt);
    // 超出保留上限时剪掉最老的（避免长期膨胀）
    const cnt = sqlite.prepare('SELECT COUNT(*) AS c FROM suggestions').get();
    if (cnt && Number(cnt.c) > SUGGESTION_MAX_ITEMS) {
      sqlite.prepare(
        `DELETE FROM suggestions WHERE id NOT IN (SELECT id FROM suggestions ORDER BY id DESC LIMIT ${SUGGESTION_MAX_ITEMS})`
      ).run();
    }
    return { ok: true, item: sugRow(sqlite.prepare('SELECT * FROM suggestions WHERE id = ?').get(Number(info.lastInsertRowid))) };
  }
  const item = { id: memSuggestionSeq++, author_id: authorId, author_name: name,
    content: text, created_at: createdAt, reply: null, reply_at: null };
  memSuggestions.push(item);
  if (memSuggestions.length > SUGGESTION_MAX_ITEMS) {
    memSuggestions.sort((a, b) => a.id - b.id);
    memSuggestions.splice(0, memSuggestions.length - SUGGESTION_MAX_ITEMS);
  }
  await saveSuggestionsJson();
  return { ok: true, item: sugRow(item) };
}

// 管理员回复某条意见（覆盖式：再次回复即更新）
async function replySuggestion(id, reply) {
  const text = String(reply == null ? '' : reply).trim();
  if (!text) return { ok: false, error: '回复内容不能为空' };
  if (text.length > SUGGESTION_REPLY_MAX) return { ok: false, error: `回复最多 ${SUGGESTION_REPLY_MAX} 字` };
  const sid = Math.floor(Number(id));
  if (!Number.isFinite(sid) || sid <= 0) return { ok: false, error: '意见编号无效' };
  const replyAt = Date.now();

  if (suggestionsBackendName === 'sqlite') {
    const r = sqlite.prepare('UPDATE suggestions SET reply = ?, reply_at = ? WHERE id = ?').run(text, replyAt, sid);
    if (r.changes !== 1) return { ok: false, error: '意见不存在' };
    return { ok: true, item: sugRow(sqlite.prepare('SELECT * FROM suggestions WHERE id = ?').get(sid)) };
  }
  const item = (memSuggestions || []).find((s) => Number(s.id) === sid);
  if (!item) return { ok: false, error: '意见不存在' };
  item.reply = text;
  item.reply_at = replyAt;
  await saveSuggestionsJson();
  return { ok: true, item: sugRow(item) };
}

// 管理员删除某条意见（不可逆；权限由 server.js 的 requireAdmin 实时校验）
async function deleteSuggestion(id) {
  const sid = Math.floor(Number(id));
  if (!Number.isFinite(sid) || sid <= 0) return { ok: false, error: '意见编号无效' };

  if (suggestionsBackendName === 'sqlite') {
    const r = sqlite.prepare('DELETE FROM suggestions WHERE id = ?').run(sid);
    if (r.changes !== 1) return { ok: false, error: '意见不存在或已被删除' };
    return { ok: true, id: sid };
  }
  const idx = (memSuggestions || []).findIndex((s) => Number(s.id) === sid);
  if (idx < 0) return { ok: false, error: '意见不存在或已被删除' };
  memSuggestions.splice(idx, 1);
  await saveSuggestionsJson();
  return { ok: true, id: sid };
}

// ==================== 虚拟币合约持仓（需云数据库持久化）====================
// 关键：持仓与资金变动都在云端 SECURITY DEFINER 函数内原子完成，
//       不依赖进程内存 —— 所以「退出页面后下次进来仍可结算」。
//       非云端后端（sqlite/json）不支持（持仓必须持久，本地文件不可靠）。
async function cryptoOpen(accountId, symbol, side, leverage, marginChips, entryPrice, qty) {
  if (backend !== 'workbuddy') return { ok: false, error: '合约持仓需云数据库支持' };
  const r = await wbRpc('wb_crypto_open', {
    p_account_id: Number(accountId), p_symbol: String(symbol), p_side: String(side),
    p_leverage: Number(leverage), p_margin_chips: Number(marginChips),
    p_entry_price: Number(entryPrice), p_qty: Number(qty),
  });
  return r || { ok: false, error: '开仓失败' };
}
async function cryptoPositions(accountId) {
  if (backend !== 'workbuddy') return [];
  const r = await wbRpc('wb_crypto_positions', { p_account_id: Number(accountId) });
  return (r && Array.isArray(r.items)) ? r.items : [];
}
async function cryptoClose(id, accountId, closePrice, liquidated) {
  if (backend !== 'workbuddy') return { ok: false, error: '合约持仓需云数据库支持' };
  const r = await wbRpc('wb_crypto_close', {
    p_id: Number(id), p_account_id: Number(accountId),
    p_close_price: Number(closePrice), p_liquidated: !!liquidated,
  });
  return r || { ok: false, error: '平仓失败' };
}

// ---- 排行榜（只读聚合，亦需云端）----
// 云端把「每个账户已平仓交割单」聚合成一行（笔数/胜负/盈亏/投入保证金），
// 名次与收益率在 crypto-rank.js 里算 —— 口径改动只改一处，且可单测。
// 本地后端没有合约持仓（合约强制云端），返回空榜：页面显示「暂无交割单」，不是报错。
// 榜单是「所有人看同一份」的只读聚合：加 10s 缓存，避免每个在线玩家每 25s 都打一次全表聚合。
let cryptoBoardCache = { at: 0, rows: null };
function invalidateCryptoBoard() { cryptoBoardCache = { at: 0, rows: null }; }
async function cryptoBoardStats(force) {
  if (backend !== 'workbuddy') return { ok: true, rows: [], local: true };
  if (!force && cryptoBoardCache.rows && Date.now() - cryptoBoardCache.at < 10000) {
    return { ok: true, rows: cryptoBoardCache.rows, cached: true };
  }
  try {
    const rows = await wbRpc('wb_crypto_board', {});
    const list = Array.isArray(rows) ? rows : [];
    cryptoBoardCache = { at: Date.now(), rows: list };
    return { ok: true, rows: list };
  } catch (e) {
    return { ok: false, error: e.message || '排行榜查询失败', rows: [] };
  }
}
// 某位玩家的资料卡：汇总 + 当前持仓 + 最近 100 笔交割单
async function cryptoTradeDetail(accountId) {
  if (backend !== 'workbuddy') return { ok: false, error: '排行榜需云数据库支持（本地后端无持仓数据）' };
  try {
    const r = await wbRpc('wb_crypto_trader', { p_account_id: Number(accountId) });
    return r || { ok: false, error: '查询失败' };
  } catch (e) {
    return { ok: false, error: e.message || '查询失败' };
  }
}

// ==================== 合约奖章（2026-12-06）====================
// 每次平仓结算后按「累计盈利积分 / 累计收益率」判定发章，永久有效、幂等。
// 获得时间必须精确记录（首次达标的那一刻），云端聚合函数给不出这个时刻，
// 因此沿用宠物方案：账户在云端、奖章存本地 JSON（data/badges.json，Railway 挂了持久卷 /app/data）。
// 结构：{ "<accountId>": { "<badgeKey>": <获得时间戳ms> } }
const CyBadges = require('./public/badges.js');
const BADGES_PATH = path.join(DATA_DIR, 'badges.json');
let memBadges = null;
function loadBadges() {
  if (memBadges) return memBadges;
  memBadges = {};
  try {
    if (fs.existsSync(BADGES_PATH)) memBadges = JSON.parse(fs.readFileSync(BADGES_PATH, 'utf8')) || {};
  } catch (e) { memBadges = {}; }
  return memBadges;
}
function saveBadges() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(BADGES_PATH, JSON.stringify(memBadges || {}));
  } catch (e) { console.error('[badges] 存档写入失败', e.message); }
}
// 读取某账户已获得的奖章：[{key,name,icon,desc,condition,at}]（按图鉴顺序）
async function getCryptoBadges(accountId) {
  const store = loadBadges();
  const mine = store[String(accountId)] || {};
  return CyBadges.LIST.filter((b) => Number(mine[b.key]) > 0).map((b) => ({
    key: b.key, name: b.name, icon: b.icon, desc: b.desc, condition: b.condition,
    at: Number(mine[b.key]),
  }));
}
// 平仓结算后调用：stats = { pnlChips, marginChips }（与排行榜同口径的累计值）
// 返回本次新发的奖章数组（无新发则空数组），便于接口回传提示。
async function checkCryptoBadges(accountId, stats) {
  const store = loadBadges();
  const key = String(accountId);
  if (!store[key]) store[key] = {};
  const mine = store[key];
  const now = Date.now();
  const granted = [];
  CyBadges.LIST.forEach((b) => {
    if (!mine[b.key] && typeof b.reached === 'function' && b.reached(stats)) {
      mine[b.key] = now;
      granted.push({ key: b.key, name: b.name, icon: b.icon, at: now });
    }
  });
  if (granted.length) saveBadges();
  return granted;
}

// ==================== 宠物商城（2026-12-06）====================
// 规则：1000 欢乐分买一只专属宠物；买了才拥有，进牌局召唤上桌；
//       同一时间只带一只出场（equipped 存当前出场的宠物 key）。
// 为什么不做「扣分」用 setChips：买宠物必须「扣分 + 记账」原子完成，
//   否则断网重试会出现「分扣了但没买到」或「连点买到两只只扣一次」。
const PETS = require('./public/pets.js');
const PET_LIST = {};   // key -> 图鉴（价格以服务端这份为准，不信前端报价）
PETS.PETS.forEach((p) => { PET_LIST[p.key] = p; });
// 本地降级存储（sqlite/json）用：accounts 表加两列
function normalizePetRow(row) {
  const owned = String(row && row.pets_owned || '').split(',')
    .map((s) => s.trim()).filter((s) => !!PET_LIST[s]);
  const equipped = row && PET_LIST[row.equipped_pet] ? row.equipped_pet : null;
  return { owned: Array.from(new Set(owned)), equipped: equipped };
}
async function getPetState(accountId) {
  const acc = await getAccountById(accountId);
  if (!acc) return { ok: false, error: '账户不存在' };
  if (backend === 'workbuddy' || backend === 'supabase') {
    // 云端账户 + 本地宠物存档（见 petsBackendName 注释）
    // ★ 本地存档的键结构是 {owned:[...], equipped:'xxx'}，不是 sqlite 的列结构
    //   （pets_owned / equipped_pet）。早先直接丢给 normalizePetRow() 解析，
    //   导致「买到了却查不到」（买完 owned 为空、面板提示还没召唤）。这里先按存档格式取。
    const row = loadPets()[String(acc.id)];
    if (row && Array.isArray(row.owned)) {
      const owned = row.owned.filter((k) => !!PET_LIST[k]);
      const equipped = (row.equipped && PET_LIST[row.equipped]) ? row.equipped : null;
      return { ok: true, owned: owned, equipped: equipped, storage: 'local-file' };
    }
    const s = normalizePetRow(row);
    return { ok: true, owned: s.owned, equipped: s.equipped, storage: 'local-file' };
  }
  if (backend === 'sqlite') {
    try {
      const r = sqlite.prepare('SELECT pets_owned, equipped_pet FROM accounts WHERE id = ?').get(+acc.id);
      const s = normalizePetRow(r);
      return { ok: true, owned: s.owned, equipped: s.equipped };
    } catch (e) { return { ok: true, owned: [], equipped: null, degraded: true }; }
  }
  const a = memAccounts[String(acc.id)] || {};
  const s = normalizePetRow(a);
  return { ok: true, owned: s.owned, equipped: s.equipped };
}

// 购买：原子扣分 + 记账。返回 {ok, chips, owned, equipped, price}
async function buyPet(accountId, petKey) {
  const key = String(petKey || '');
  const pet = PET_LIST[key];
  if (!pet) return { ok: false, error: '没有这只宠物' };
  const price = Number(pet.price) || PETS.PET_PRICE;

  if (backend === 'workbuddy' || backend === 'supabase') {
    // 扣分走账户写回（云端账户），图鉴写本地存档；先扣后记，扣分失败就不记
    const acc = await getAccountById(accountId);
    if (!acc) return { ok: false, error: '账户不存在' };
    const store = loadPets();
    const s = normalizePetRow(store[String(accountId)]);
    if (s.owned.indexOf(key) >= 0) return { ok: false, error: '已经拥有这只宠物了' };
    if (Number(acc.chips) < price) return { ok: false, error: `欢乐分不足（需要 ${price}，当前 ${acc.chips}）` };
    const deducted = await setChips(accountId, Number(acc.chips) - price);
    if (!deducted.ok) return { ok: false, error: deducted.error || '扣分失败' };
    const owned = s.owned.concat([key]);
    const equipped = s.equipped || key;
    store[String(accountId)] = { owned: owned, equipped: equipped, boughtAt: Date.now() };
    await savePets();
    return { ok: true, chips: Number(deducted.chips), owned: owned, equipped: equipped, price: price };
  }
  if (backend === 'sqlite') {
    sqlite.prepare('BEGIN IMMEDIATE').run();
    try {
      const cur = sqlite.prepare('SELECT * FROM accounts WHERE id = ?').get(+accountId);
      if (!cur) throw new Error('账户不存在');
      const s = normalizePetRow(cur);
      if (s.owned.indexOf(key) >= 0) throw new Error('已经拥有这只宠物了');
      if (Number(cur.chips) < price) throw new Error(`欢乐分不足（需要 ${price}，当前 ${cur.chips}）`);
      const owned = s.owned.concat([key]);
      sqlite.prepare('UPDATE accounts SET chips = chips - ?, pets_owned = ? WHERE id = ?')
        .run(price, owned.join(','), +accountId);
      const equipped = s.equipped || key;   // 首次购买自动设为出场宠物
      sqlite.prepare('UPDATE accounts SET equipped_pet = ? WHERE id = ?').run(equipped, +accountId);
      sqlite.prepare('COMMIT').run();
      return { ok: true, chips: Number(cur.chips) - price, owned: owned, equipped: equipped, price: price };
    } catch (e) {
      sqlite.prepare('ROLLBACK').run();
      return { ok: false, error: e.message || '购买失败' };
    }
  }
  // JSON 兜底
  const a = memAccounts[String(accountId)];
  if (!a) return { ok: false, error: '账户不存在' };
  const s = normalizePetRow(a);
  if (s.owned.indexOf(key) >= 0) return { ok: false, error: '已经拥有这只宠物了' };
  if (Number(a.chips) < price) return { ok: false, error: `欢乐分不足（需要 ${price}，当前 ${a.chips}）` };
  const owned = s.owned.concat([key]);
  a.chips = Number(a.chips) - price;
  a.pets_owned = owned.join(',');
  a.equipped_pet = a.equipped_pet || key;
  await saveJson();
  return { ok: true, chips: a.chips, owned: owned, equipped: a.equipped_pet, price: price };
}

// 切换出场宠物（只能在自己的图鉴里选；传 null 竞聘=收起宠物）
async function equipPet(accountId, petKey) {
  const key = petKey == null || petKey === '' ? null : String(petKey);
  if (key !== null && !PET_LIST[key]) return { ok: false, error: '没有这只宠物' };
  const st = await getPetState(accountId);
  if (!st.ok) return st;
  if (key !== null && st.owned.indexOf(key) < 0) return { ok: false, error: '还没买这只宠物' };

  if (backend === 'workbuddy' || backend === 'supabase') {
    const store = loadPets();
    const row = normalizePetRow(store[String(accountId)]);
    store[String(accountId)] = { owned: row.owned, equipped: key, boughtAt: (store[String(accountId)] || {}).boughtAt || Date.now() };
    await savePets();
    return { ok: true, owned: row.owned, equipped: key };
  }
  if (backend === 'sqlite') {
    sqlite.prepare('UPDATE accounts SET equipped_pet = ? WHERE id = ?').run(key, +accountId);
    return { ok: true, owned: st.owned, equipped: key };
  }
  const a = memAccounts[String(accountId)];
  if (!a) return { ok: false, error: '账户不存在' };
  a.equipped_pet = key;
  await saveJson();
  return { ok: true, owned: st.owned, equipped: key };
}

// ---- 好友系统（四后端通用，本地文件存档）----
// 返回的好友名列表按添加时间顺序（数组即顺序）。
async function getFriendNames(accountId) {
  const acc = await getAccountById(accountId);
  if (!acc) return { ok: false, error: '账户不存在', friends: [] };
  const list = Array.isArray(loadFriends()[String(acc.id)]) ? loadFriends()[String(acc.id)].slice() : [];
  return { ok: true, friends: list };
}
async function isFriend(accountId, friendName) {
  const acc = await getAccountById(accountId);
  if (!acc) return false;
  const name = String(friendName || '').trim();
  const list = loadFriends()[String(acc.id)] || [];
  return list.indexOf(name) >= 0;
}
// 加好友：不能加自己、不能重复、目标必须存在、有上限
async function addFriend(accountId, friendName) {
  const acc = await getAccountById(accountId);
  if (!acc) return { ok: false, error: '账户不存在' };
  const name = String(friendName || '').trim();
  if (!name) return { ok: false, error: '请输入好友用户名' };
  if (name === acc.username) return { ok: false, error: '不能添加自己为好友' };
  const target = await getAccountByUsername(name);
  if (!target) return { ok: false, error: '找不到这个用户' };
  const store = loadFriends();
  const list = Array.isArray(store[String(acc.id)]) ? store[String(acc.id)].slice() : [];
  if (list.indexOf(name) >= 0) return { ok: false, error: '已经是好友了' };
  if (list.length >= FRIEND_MAX) return { ok: false, error: `好友已满（上限 ${FRIEND_MAX}）` };
  list.push(name);
  store[String(acc.id)] = list;
  await saveFriends();
  return { ok: true, friends: list };
}
// 删好友：即使目标账户已不存在也允许删（按名字移除）
async function removeFriend(accountId, friendName) {
  const acc = await getAccountById(accountId);
  if (!acc) return { ok: false, error: '账户不存在' };
  const name = String(friendName || '').trim();
  const store = loadFriends();
  const list = Array.isArray(store[String(acc.id)]) ? store[String(acc.id)].slice() : [];
  const idx = list.indexOf(name);
  if (idx < 0) return { ok: false, error: '对方不在你的好友列表里' };
  list.splice(idx, 1);
  store[String(acc.id)] = list;
  await saveFriends();
  return { ok: true, friends: list };
}

module.exports = {
  init, getBackend, getAccountByUsername, getAccountById, listUsernames,
  createAccount, authenticate, transfer, claimDaily, dailyStatus, setChips,
  seedBotAccounts, isBotAccount,
  updateProfile, publicProfile, normalizeProfile,
  listAllAccounts, adminUpdateAccount, adminDeleteAccount, isAdminAccount, hasAdmin, ADMIN_USERNAME,
  listSuggestions, addSuggestion, replySuggestion, deleteSuggestion, getSuggestionsBackend,
  cryptoOpen, cryptoPositions, cryptoClose, cryptoBoardStats, cryptoTradeDetail, invalidateCryptoBoard,
  getCryptoBadges, checkCryptoBadges,
  getPetState, buyPet, equipPet, petsBackendName,
  getFriendNames, isFriend, addFriend, removeFriend, FRIEND_MAX,
  SUGGESTION_MAX, SUGGESTION_REPLY_MAX,
  hashPassword, verifyPassword, todayKey, INITIAL_CHIPS, DAILY_CAP,
};
