// 意见箱前端逻辑：所有人可浏览，登录账户可发表，管理员可回复。
// 独立于 account.js（只依赖 window.Account 判断登录/管理员），避免两个模块互相改动。
// 权限说明：前端只负责「显示/隐藏」回复框与「提交后刷新」；
//          真正的写入权限由服务端 /api/suggestions* 实时鉴权，前端无法越权。
(function () {
  const $ = (id) => document.getElementById(id);
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);

  let items = [];          // 当前列表
  let canReply = false;    // 服务端判定：当前用户是否可回复
  let maxLen = 500;
  let replyMaxLen = 500;
  let loaded = false;
  let loading = false;

  function token() { return (window.Account && window.Account.getToken && window.Account.getToken()) || ''; }
  function isLogged() { return !!(window.Account && window.Account.isLogged && window.Account.isLogged()); }
  function show(id) { const e = $(id); if (e) e.classList.remove('hidden'); }
  function hide(id) { const e = $(id); if (e) e.classList.add('hidden'); }
  function msg(id, text, bad) {
    const e = $(id);
    if (e) { e.textContent = text || ''; e.style.color = bad ? '#ff9a8a' : '#8fd6a0'; }
  }

  async function api(path, opts) {
    const t = token();
    const url = path + (path.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(t);
    const r = await fetch(url, Object.assign({ headers: { 'Content-Type': 'application/json' } }, opts || {}));
    return await r.json();
  }

  // 时间显示：今天只显示时分，其它显示月-日 时:分
  function fmtTime(ts) {
    const n = Number(ts);
    if (!n) return '';
    const d = new Date(n);
    const now = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
    return `${d.getMonth() + 1}-${d.getDate()} ${hm}`;
  }

  function render() {
    const box = $('suggestionList');
    if (!box) return;
    if (!items.length) {
      box.innerHTML = '<div class="suggestion-empty">还没有人发表意见，来做第一个吧 🙌</div>';
      if ($('suggestionTotal')) $('suggestionTotal').textContent = '共 0 条意见';
      return;
    }
    const replied = items.filter((it) => it.reply).length;
    if ($('suggestionTotal')) {
      $('suggestionTotal').textContent = `共 ${items.length} 条意见 · 已回复 ${replied} 条`;
    }
    box.innerHTML = items.map((it) => {
      const replyBlock = it.reply
        ? `<div class="suggestion-reply">
             <div class="suggestion-reply-head"><span class="suggestion-badge">管理员回复</span>
               <span class="suggestion-time">${esc(fmtTime(it.replyAt))}</span></div>
             <div class="suggestion-reply-body">${esc(it.reply)}</div>
           </div>`
        : (it.pendingReply ? '' : '<div class="suggestion-noreply">管理员暂未回复</div>');
      // 管理员：每条都提供回复框。已回复时上方已有绿色回复块，这里留空不预填，
      // 避免同一段文字上下重复两遍；输入后即为「更新回复」，覆盖式生效。
      const replyForm = canReply
        ? `<div class="suggestion-reply-form">
             <textarea class="suggestion-reply-input" rows="2" maxlength="${replyMaxLen}"
               placeholder="${it.reply ? '修改回复内容（提交后覆盖原回复，所有人可见）' : '回复这条意见（提交后所有人可见）'}"></textarea>
             <div class="suggestion-reply-bar">
               <button type="button" class="account-btn suggestion-reply-send" data-id="${Number(it.id)}">
                 ${it.reply ? '更新回复' : '回复'}
               </button>
               <button type="button" class="account-btn suggestion-delete-btn" data-id="${Number(it.id)}">删除</button>
               <span class="suggestion-reply-msg msg"></span>
             </div>
           </div>`
        : '';
      return `<article class="suggestion-item" data-id="${Number(it.id)}">
        <header class="suggestion-item-head">
          <span class="suggestion-author">${esc(it.authorName || '玩家')}</span>
          <span class="suggestion-time">${esc(fmtTime(it.createdAt))}</span>
        </header>
        <div class="suggestion-body">${esc(it.content)}</div>
        ${replyBlock}
        ${replyForm}
      </article>`;
    }).join('');

    // 绑定回复按钮
    box.querySelectorAll('.suggestion-reply-send').forEach((btn) => {
      btn.onclick = () => sendReply(btn);
    });
    // 绑定管理员删除按钮（不可逆，必须二次确认）
    box.querySelectorAll('.suggestion-delete-btn').forEach((btn) => {
      btn.onclick = () => deleteItem(btn);
    });
  }

  async function load() {
    if (loading) return;
    loading = true;
    if (!loaded && $('suggestionTotal')) $('suggestionTotal').textContent = '加载中…';
    try {
      const r = await api('/api/suggestions', { method: 'GET' });
      if (r.ok) {
        items = (r.items || []).map((it) => Object.assign({}, it));
        canReply = !!r.canReply;
        maxLen = Number(r.maxLen) || 500;
        replyMaxLen = Number(r.replyMaxLen) || 500;
        loaded = true;
        render();
      } else {
        if ($('suggestionTotal')) $('suggestionTotal').textContent = r.error || '加载失败';
      }
    } catch (e) {
      if ($('suggestionTotal')) $('suggestionTotal').textContent = '网络错误，请点刷新重试';
    }
    loading = false;
  }

  // 登录状态变化时刷新：发表区显示与否、管理员回复框显示与否
  function syncPermission() {
    const logged = isLogged();
    if (logged) { show('suggestionComposer'); hide('suggestionGuestHint'); }
    else { hide('suggestionComposer'); show('suggestionGuestHint'); }
    if (loaded) load();   // 重新拉一次，拿到最新的 canReply
  }

  function open() {
    show('suggestionMask');
    syncPermission();
    load();
  }

  async function submit() {
    const ta = $('suggestionInput');
    const text = ta ? ta.value.trim() : '';
    if (!isLogged()) { msg('suggestionMsg', '请先登录后再发表意见', true); return; }
    if (!text) { msg('suggestionMsg', '意见内容不能为空', true); return; }
    if (text.length < 2) { msg('suggestionMsg', '意见至少写 2 个字', true); return; }
    const btn = $('suggestionSubmit');
    if (btn) btn.disabled = true;
    msg('suggestionMsg', '提交中…');
    try {
      const r = await api('/api/suggestions', { method: 'POST', body: JSON.stringify({ content: text }) });
      if (r.ok) {
        if (ta) ta.value = '';
        if ($('suggestionCount')) $('suggestionCount').textContent = `0 / ${maxLen}`;
        msg('suggestionMsg', '已发表，感谢你的反馈！');
        await load();
      } else {
        msg('suggestionMsg', r.error || '发表失败', true);
      }
    } catch (e) {
      msg('suggestionMsg', '网络错误，请重试', true);
    }
    if (btn) btn.disabled = false;
  }

  async function sendReply(btn) {
    const art = btn.closest('.suggestion-item');
    if (!art) return;
    const id = Number(btn.getAttribute('data-id')) || Number(art.getAttribute('data-id'));
    const ta = art.querySelector('.suggestion-reply-input');
    const text = ta ? ta.value.trim() : '';
    const m = art.querySelector('.suggestion-reply-msg');
    if (!text) { if (m) { m.textContent = '回复内容不能为空'; m.style.color = '#ff9a8a'; } return; }
    btn.disabled = true;
    if (m) { m.textContent = '提交中…'; m.style.color = '#8fd6a0'; }
    try {
      const r = await api('/api/suggestions/reply', { method: 'POST', body: JSON.stringify({ id, reply: text }) });
      if (r.ok) {
        if (m) { m.textContent = '已回复'; m.style.color = '#8fd6a0'; }
        await load();
      } else if (m) { m.textContent = r.error || '回复失败'; m.style.color = '#ff9a8a'; }
    } catch (e) {
      if (m) { m.textContent = '网络错误，请重试'; m.style.color = '#ff9a8a'; }
    }
    btn.disabled = false;
  }

  // 管理员删除意见：不可逆操作，先二次确认，再走服务端鉴权接口
  async function deleteItem(btn) {
    const art = btn.closest('.suggestion-item');
    if (!art) return;
    const id = Number(btn.getAttribute('data-id')) || Number(art.getAttribute('data-id'));
    const author = art.querySelector('.suggestion-author');
    const who = author ? author.textContent : '这条意见';
    if (!window.confirm(`确定删除 ${who} 的这条意见吗？删除后无法恢复。`)) return;
    const m = art.querySelector('.suggestion-reply-msg');
    btn.disabled = true;
    if (m) { m.textContent = '删除中…'; m.style.color = '#8fd6a0'; }
    try {
      const r = await api('/api/suggestions/delete', { method: 'POST', body: JSON.stringify({ id }) });
      if (r.ok) {
        await load();
      } else if (m) { m.textContent = r.error || '删除失败'; m.style.color = '#ff9a8a'; }
    } catch (e) {
      if (m) { m.textContent = '网络错误，请重试'; m.style.color = '#ff9a8a'; }
    }
    btn.disabled = false;
  }

  function init() {
    const mask = $('suggestionMask');
    if (!mask) return;
    if ($('suggestionBtn')) $('suggestionBtn').onclick = open;
    if ($('suggestionBtnGuest')) $('suggestionBtnGuest').onclick = open;
    if ($('suggestionClose')) $('suggestionClose').onclick = () => hide('suggestionMask');
    if ($('suggestionRefresh')) $('suggestionRefresh').onclick = () => load();
    if ($('suggestionSubmit')) $('suggestionSubmit').onclick = submit;
    const ta = $('suggestionInput');
    if (ta) {
      ta.addEventListener('input', () => {
        const n = ta.value.length;
        const c = $('suggestionCount');
        if (c) {
          c.textContent = `${n} / ${maxLen}`;
          c.style.color = n > maxLen ? '#ff9a8a' : '';
        }
      });
      ta.addEventListener('keydown', (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') submit();
      });
    }
    // 点遮罩空白处关闭
    mask.addEventListener('click', (ev) => { if (ev.target === mask) hide('suggestionMask'); });
    // 登录/退出后同步一次权限（account.js 不感知本模块，用轮询式轻量同步：仅在打开时处理）
    window.addEventListener('storage', () => { if (!$('suggestionMask').classList.contains('hidden')) syncPermission(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.Suggestion = { open: open, reload: load, syncPermission: syncPermission };
})();
