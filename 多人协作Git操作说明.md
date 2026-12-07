# 炸金花项目 · 多人协作 Git 操作说明

## 一、当前状态（已配好）

- 远程仓库：`git@gitee.com:yueyongpeng/zhajinhua.git`（Gitee 私有库）
- 本地仓库：`C:\Users\Administrator\WorkBuddy\2026-11-10-21-53-49`
- 分支：`master`，已 tracking `origin/master`
- 远端与本地同步于提交 `683ce7e`，工作区干净
- 本机 SSH 公钥已加入 Gitee（指纹 `SHA256:+5oIUb1gm3qx1NFNvejoZfjQ02wSWeflQ5i8Qg7AqR0`）

> 背景：此前线上不一致的根因是「两个本地目录绑同一个 appId + git 无 remote」。发布是快照覆盖，谁最后从哪个目录发布，线上就是那份。现已收口为单一发布源（G 盘旧目录的 `.genie` 已改名停用），并建共享仓库解决同步问题。

## 二、每日标准流程（两人都要遵守）

铁律：**改之前先 pull，改完立刻 commit + push，发布前确保本地与远端一致。**

```bash
# 1. 开工前同步最新
git pull

# 2. 改代码...

# 3. 提交（说明写清楚改了什么）
git add .
git commit -m "简短说明：改了什么"

# 4. 推送到共享仓库
git push
```

如果第 1 步或第 4 步报冲突（conflict / rejected），**不要强推**，先按第四节处理。

## 三、新成员加入（另一台电脑，第一次）

1. 生成自己的 SSH 密钥：
   ```bash
   ssh-keygen -t ed25519 -C "你的邮箱"
   ```
   一路回车即可。生成后执行 `cat ~/.ssh/id_ed25519.pub` 查看公钥。

2. 把公钥整行发给仓库管理员（`yueyongpeng`），由管理员加到 Gitee 账号的 SSH 公钥里（设置 → SSH 公钥）。每人一把，不要共用。

3. 测试连通（Linux/Git Bash）：
   ```bash
   ssh -T git@gitee.com
   ```
   看到 `Hi yueyongpeng ... successfully authenticated` 即通（显示的是仓库所有者，正常）。

4. 克隆仓库：
   ```bash
   git clone git@gitee.com:yueyongpeng/zhajinhua.git
   cd zhajinhua
   ```

5. 配置提交身份（如果本机还没配）：
   ```bash
   git config user.name "你的名字"
   git config user.email "你的邮箱"
   ```

6. 之后每次按第二节的流程操作。

## 四、冲突处理（push 被拒绝 / pull 有 conflict）

```bash
# 先拉取远端，让 git 尝试自动合并
git pull --rebase

# 如果有文件冲突，打开冲突文件，手动改好（删除 <<<<<<< ======= >>>>>>> 标记）
# 然后：
git add .
git rebase --continue

# 最后推送
git push
```

**禁止** `git push -f` 强推——会覆盖对方的提交。遇到实在处理不了的冲突，先把报错截图发给对方，一起改。

## 五、发布与线上一致性

- 发布只允许从**当前工作区**这一个目录发起，G 盘旧目录的 `.genie` 已改名停用，不要再恢复。
- 发布前确认：`git status` 显示 `working tree clean`，且 `git log -1` 与远端一致。
- 发布后用户端首次打开需 `Ctrl + F5` 强刷，避免浏览器缓存旧资源。

## 六、常用排查命令

```bash
git remote -v          # 查看远端地址
git status -sb         # 查看分支同步状态
git log --oneline -5   # 查看最近提交
git pull               # 拉取并合并远端
git push               # 推送本地提交
```
