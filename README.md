# 立体四子棋 · 网页联机版

棋盘有两种规格。默认是 4×4 底面、10 层高，四连即胜。也可以选 3×3 底面、10 层高，三连即胜。棋子从上往下落，横、竖、前后、平面斜线和立体对角线都计入胜负。联机房间使用创建时选定的规格。
支持**同屏对战**和**联机对战**：一方创建房间，把链接发给朋友（微信里可以直接点开），对方点开就进了同一局。

```
cube-four/
├── server.js          # 服务器：提供网页 + WebSocket 联机（服务器当裁判，防作弊）
├── public/
│   ├── index.html     # 整个游戏页面（3D 棋盘、界面、联机客户端）
│   └── three.min.js   # 3D 库（放在本地，不依赖外网 CDN，国内打开更快）
├── package.json
└── Dockerfile         # 可选：用 Docker 部署
```

只需要 Node.js 18 及以上版本。唯一的依赖是 `ws`。

---

## 1. 在自己电脑上试玩

```bash
npm install
```

```bash
npm start
```

浏览器打开 http://localhost:3000 。同一个 Wi-Fi 下的手机可以打开 `http://你电脑的局域网IP:3000` 一起玩。

---

## 2. 部署到公网

### 方案一：国内服务器（主要在微信里玩，推荐）

微信里打开的网页，域名最好**已备案**并且用 **HTTPS**，否则可能被拦截或提示“非官方网页”。

1. **买服务器**：腾讯云「轻量应用服务器」最便宜的配置就够，系统选 Ubuntu。
2. **买域名并备案**：在腾讯云买域名，然后做 ICP 备案（一般 1～3 周）。备案通过前可以先用 IP 测试。
3. **申请 HTTPS 证书**：腾讯云「SSL 证书」有免费证书，下载 Nginx 格式。
4. **上传代码并启动**（在服务器上执行）：

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs nginx
```

```bash
cd cube-four && npm install --omit=dev
```

```bash
sudo npm install -g pm2 && pm2 start server.js --name cube-four && pm2 save && pm2 startup
```

5. **配置 Nginx**（把 `game.example.com` 换成你的域名、证书路径换成你的），保存为 `/etc/nginx/conf.d/cube-four.conf`：

```nginx
server {
    listen 443 ssl;
    server_name game.example.com;
    ssl_certificate     /etc/nginx/ssl/game.example.com_bundle.crt;
    ssl_certificate_key /etc/nginx/ssl/game.example.com.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;     # WebSocket 必需
        proxy_set_header Connection "upgrade";      # WebSocket 必需
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
    }
}
server {
    listen 80;
    server_name game.example.com;
    return 301 https://$host$request_uri;
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

6. 在腾讯云控制台的防火墙里放行 80 和 443 端口。然后打开 `https://你的域名` 就能玩了。

### 方案二：海外免费托管（朋友在海外，或先快速试一下）

以 [Render](https://render.com) 为例：

1. 把这个文件夹传到你的 GitHub 仓库。
2. Render → New → Web Service → 选这个仓库。
3. Runtime 选 Node，Build Command 填 `npm install`，Start Command 填 `npm start`。
4. 部署完成后会得到一个 `https://xxx.onrender.com` 地址。

注意：免费实例闲置一段时间会休眠，第一次打开要等几十秒；国内访问可能较慢。Railway、Fly.io 等支持 Node 和 WebSocket 的平台也可以，步骤类似。

### 用 Docker 部署（任选）

```bash
docker build -t cube-four . && docker run -d -p 3000:3000 --restart always cube-four
```

---

## 3. 怎么玩

- **同屏**：两人用同一台设备轮流下。
- **联机**：点「联机」→ 填昵称 →「创建房间」→ 点「复制」把链接发给朋友（或在微信里直接用右上角「…」分享当前页面）。朋友点开链接自动加入。也可以让对方在「联机」里输入 4 位房间号。
- 第三个人进入已满的房间只能观战。
- 刷新页面或断网重连后，会自动回到原来的座位（座位按浏览器记住）。

---

## 4. 需要知道的限制

- **房间存在内存里**：服务器重启后房间和比分会清空；无人连接且 24 小时没动静的房间会自动清理。人多了想长期保存，可以改为存到 Redis 或数据库。
- **玩家身份**是浏览器里随机生成的 ID，没有登录。换浏览器或清除缓存就是“新玩家”。
- 一台服务器同时最多 5000 个房间（`server.js` 里的 `MAX_ROOMS` 可改）。

## 5. 以后想做成微信小游戏

这个网页版不能直接上传成微信小游戏：小游戏里没有网页的 DOM，界面要全部画在 Canvas 上，联机可以改用微信云开发。
可以复用的是：`server.js` 里的判胜逻辑、`index.html` 里的 3D 棋盘代码（Three.js 配合小游戏适配器可用）。
