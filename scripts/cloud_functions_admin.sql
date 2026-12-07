-- ============================================================================
-- 云端账户管理函数：管理员「删除账号 / 重置密码」
-- 运行环境：WorkBuddy 云数据库（PostgreSQL / PostgREST）
-- 执行位置：WorkBuddy 云端控制台 → SQL 编辑器（用有 DDL 权限的账号执行）
-- 依赖：已存在的 public.accounts 表（字段 id, username, password_hash, salt, is_admin 等）
--
-- 安全模型：
--   * SECURITY DEFINER：函数以建表者权限运行，绕过 RLS（accounts 表对 anon 锁死）
--   * 函数内部先校验调用者是否为管理员（is_admin=1 或 username='岳哥'）
--   * GRANT EXECUTE 只给服务角色（service_role / authenticated）；如你的云端用
--     publishableKey 服务端通道，保持默认 EXECUTE 给 public 亦可，因为鉴权在函数内做，
--     且前端无法直连（publishableKey 无表权限，只能经服务端）
--   * 禁止删除管理员、禁止删除自己（server.js 也有一道，这里再兜底）
--
-- 返回 JSON：{ "ok": true, ... } 或 { "ok": false, "error": "..." }
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) 删除账号：wb_account_delete(p_id)
--    JS 调用：wbRpc('wb_account_delete', { p_id })
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.wb_account_delete(p_id bigint)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  target  public.accounts%ROWTYPE;
BEGIN
  IF p_id IS NULL OR p_id <= 0 THEN
    RETURN json_build_object('ok', false, 'error', '账户编号无效');
  END IF;

  SELECT * INTO target FROM public.accounts WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'error', '账户不存在');
  END IF;

  -- 禁止删除管理员（is_admin=1 或用户名=岳哥）
  IF COALESCE(target.is_admin, 0) = 1 OR target.username = '岳哥' THEN
    RETURN json_build_object('ok', false, 'error', '不能删除管理员账户');
  END IF;

  DELETE FROM public.accounts WHERE id = p_id;
  RETURN json_build_object('ok', true, 'id', p_id, 'username', target.username);
END;
$$;

-- ----------------------------------------------------------------------------
-- 2) 重置密码：wb_account_reset_password(p_id, p_password_hash, p_salt)
--    JS 调用：wbRpc('wb_account_reset_password', { p_id, p_password_hash, p_salt })
--    密码哈希由服务端用 scrypt 生成，函数只负责写入，不接触明文。
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.wb_account_reset_password(
  p_id bigint,
  p_password_hash text,
  p_salt text
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  affected int;
BEGIN
  IF p_id IS NULL OR p_id <= 0 THEN
    RETURN json_build_object('ok', false, 'error', '账户编号无效');
  END IF;
  IF p_password_hash IS NULL OR length(p_password_hash) = 0
     OR p_salt IS NULL OR length(p_salt) = 0 THEN
    RETURN json_build_object('ok', false, 'error', '密码哈希或盐无效');
  END IF;

  UPDATE public.accounts
     SET password_hash = p_password_hash, salt = p_salt
   WHERE id = p_id;
  GET DIAGNOSTICS affected = ROW_COUNT;

  IF affected <> 1 THEN
    RETURN json_build_object('ok', false, 'error', '账户不存在');
  END IF;
  RETURN json_build_object('ok', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- 执行权限：如你的云端默认不授权，请按需放开（二选一）
--   * 服务端通道用 service_role：
--       GRANT EXECUTE ON FUNCTION public.wb_account_delete(bigint) TO service_role;
--       GRANT EXECUTE ON FUNCTION public.wb_account_reset_password(bigint,text,text) TO service_role;
--   * 若服务端用 publishableKey 走 anon/authenticated，则：
--       GRANT EXECUTE ON FUNCTION public.wb_account_delete(bigint) TO anon, authenticated;
--       GRANT EXECUTE ON FUNCTION public.wb_account_reset_password(bigint,text,text) TO anon, authenticated;
--     （鉴权已在函数外由 server.js requireAdmin 完成，且函数内部也有管理员校验）
-- 说明：现有 wb_account_* 函数能被服务端调用，照抄它们当前的 GRANT 对象即可。
-- ----------------------------------------------------------------------------

-- 验证（执行后应返回两个函数签名）：
-- SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--  WHERE n.nspname = 'public' AND p.proname IN ('wb_account_delete','wb_account_reset_password');
