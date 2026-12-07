-- 虚拟币合约 · 高手排行榜（2026-12-06）
-- 在 WorkBuddy 云数据库（应用 wbapp_GeMjpKEAkeJ0SuWZKCMWoB）执行一次即可。
-- 两个函数都是 SECURITY DEFINER + 只读：浏览器侧拿不到 crypto_positions / game_accounts 的直连权限，
-- 只能通过函数拿到「聚合后的榜单」和「单个玩家的资料卡」。
--
-- 口径：
--   · 只统计 status IN ('closed','liquidated') 的交割单，未平仓浮盈亏不进榜；
--   · 收益率 = 累计已实现盈亏 ÷ 累计投入保证金（在 crypto-rank.js 里算，便于单测）；
--   · 昵称为空时回退用户名；不返回 username，避免泄露登录名。

-- 1) 榜单原始数据：每个账户一行（笔数 / 胜场 / 盈亏 / 投入保证金 / 最近平仓时间）
CREATE OR REPLACE FUNCTION public.wb_crypto_board()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(jsonb_agg(x ORDER BY x."accountId"), '[]'::jsonb)
  FROM (
    SELECT p.account_id AS "accountId",
           count(*)::int AS "trades",
           count(*) FILTER (WHERE p.pnl_chips > 0)::int AS "wins",
           COALESCE(sum(p.pnl_chips), 0)::int AS "pnlChips",
           COALESCE(sum(p.margin_chips), 0)::int AS "marginChips",
           max(p.closed_at) AS "lastAt",
           COALESCE(NULLIF(btrim(a.nickname), ''), a.username) AS "nickname"
    FROM crypto_positions p
    JOIN game_accounts a ON a.id = p.account_id
    WHERE p.status IN ('closed', 'liquidated')
    GROUP BY p.account_id, a.nickname, a.username
  ) x;
$function$;

-- 2) 单个玩家资料卡：汇总 + 当前持仓 + 最近 100 笔交割单
CREATE OR REPLACE FUNCTION public.wb_crypto_trader(p_account_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_name text; v_stats jsonb; v_pos jsonb; v_trades jsonb;
BEGIN
  SELECT COALESCE(NULLIF(btrim(nickname), ''), username) INTO v_name FROM game_accounts WHERE id = p_account_id;
  IF v_name IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', '用户不存在'); END IF;

  SELECT jsonb_build_object(
    'trades', count(*) FILTER (WHERE status IN ('closed','liquidated'))::int,
    'wins', count(*) FILTER (WHERE status IN ('closed','liquidated') AND pnl_chips > 0)::int,
    'pnlChips', COALESCE(sum(pnl_chips) FILTER (WHERE status IN ('closed','liquidated')), 0)::int,
    'marginChips', COALESCE(sum(margin_chips) FILTER (WHERE status IN ('closed','liquidated')), 0)::int,
    'openCount', count(*) FILTER (WHERE status = 'open')::int,
    'lastAt', max(closed_at)
  ) INTO v_stats
  FROM crypto_positions WHERE account_id = p_account_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'symbol', symbol, 'side', side, 'leverage', leverage,
      'marginChips', margin_chips, 'entryPrice', entry_price, 'qty', qty, 'openedAt', opened_at
    ) ORDER BY opened_at DESC), '[]'::jsonb) INTO v_pos
  FROM crypto_positions WHERE account_id = p_account_id AND status = 'open';

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', id, 'symbol', symbol, 'side', side, 'leverage', leverage,
      'marginChips', margin_chips, 'entryPrice', entry_price, 'qty', qty,
      'closePrice', close_price, 'pnlChips', pnl_chips, 'refundChips', refund_chips,
      'closedAt', closed_at, 'liquidated', (status = 'liquidated')
    ) ORDER BY closed_at DESC), '[]'::jsonb) INTO v_trades
  FROM (SELECT * FROM crypto_positions
        WHERE account_id = p_account_id AND status IN ('closed','liquidated')
        ORDER BY closed_at DESC LIMIT 100) t;

  RETURN jsonb_build_object('ok', true,
    'trader', jsonb_build_object('accountId', p_account_id, 'nickname', v_name) || v_stats,
    'positions', v_pos, 'trades', v_trades);
END $function$;
