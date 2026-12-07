# 部署到免费云平台（让外省朋友也能玩）

本项目是标准 Node.js + WebSocket 服务，已配置好 `package.json`（含 `start` 脚本与 `engines`）、`render.yaml`，
**直接上传到任意支持 Node 的云平台即可运行，代码无需改动**。前端会自动用 `wss://` 连接当前域名。

> 服务器已兼容云平台：使用 `process.env.PORT`、监听所有网卡、WebSocket 随页面协议自动切换。

---

## 方式一：Render（最省事，推荐）

1. 打开 https://render.com ，用 GitHub 注册/登录免费账号。
2. 把本项目推到你的 GitHub 仓库（见下方「推送本项目到 GitHub」）。
3. Render 控制台 → **New** → **Web Service** → 选择你的 GitHub 仓库。
4. 因为根目录有 `render.yaml`，Render 会自动识别：免费 plan、构建 `npm install`、启动 `npm start`、健康检查 `/`。
   - 若手动填：Runtime=`Node`，Build Command=`npm install`，Start Command=`npm start`，Instance Type=`Free`。
5. 点 **Create Web Service**，等几分钟部署完成，得到地址如
   `https://zha-jin-hua-xxxx.onrender.com`。
6. **把这个 https 链接发给外省朋友**，他们打开即可创建/加入房间。

⚠️ Render 免费版空闲约 15 分钟后会休眠，首次访问需等约 30 秒冷启动，提醒朋友先点一下页面。

---

## 方式二：Railway（免费额度）

1. 打开 https://railway.app ，用 GitHub 登录。
2. **New Project** → **Deploy from GitHub repo** → 选择本仓库。
3. Railway 自动检测 Node，构建/启动命令同上；生成域名后即可访问（默认支持 WebSocket）。

---

## 方式三：Fly.io（免费，需装命令行）

1. 安装 `flyctl` 并 `fly auth signup`（免费额度足够）。
2. 在项目目录执行 `fly launch`（会生成 `fly.toml`），再 `fly deploy`。
3. 得到 `https://<app>.fly.dev` 地址。

---

## 推送本项目到 GitHub

本机已 `git init` 并提交。你只需：

```bash
# 在 GitHub 网页新建一个空仓库（如 zha-jin-hua），拿到仓库 URL
git remote add origin https://github.com/<你的用户名>/zha-jin-hua.git
git branch -M main
git push -u origin main
```

若本地没有 Git 凭据，可用 **GitHub Desktop** 把整个文件夹拖进去提交，或用 GitHub 网页「Upload files」上传（注意 `node_modules/` 会被 `.gitignore` 自动忽略，不用传）。

---

## 验证部署成功

部署完成后，用浏览器打开平台给你的 https 地址：
- 能看到「炸金花」大厅页面即成功；
- 创建房间拿到房号，发给朋友，对方能加入并开局即联机成功。
