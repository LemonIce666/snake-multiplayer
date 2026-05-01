# 🐍 贪吃蛇联机对战

一个基于 WebSocket 的多人在线贪吃蛇游戏。一人创建房间，好友通过房间号加入，所有人同屏对战，直到最后一条蛇存活。

## 玩法

```
首页 → 创建/加入房间 → 大厅等待 → 房主开始 → 实时对战 → 排行榜 → 再来一局
```

- **创建房间**：获得 4 位房间号，分享给好友
- **加入房间**：输入房间号即可加入
- 每人都有一条蛇，**方向键 / WASD** 控制方向，**手机端全屏滑动**操控
- 吃到食物 +10 分，撞墙、撞自己、撞别人都会阵亡
- 阵亡蛇身变为障碍物留在场上
- 全灭后弹出排行榜，房主可重新开局

## 特性

- 最多 **8 人**同时对战
- 服务端权威游戏逻辑，防作弊
- WebSocket 实时通信，100ms 刷新一次
- Canvas 自适应窗口大小（桌面 + 移动端）
- 断线自动清理 + 心跳保活
- 10 分钟无活动自动回收房间
- 优雅退出（SIGTERM 信号处理）

## 技术栈

| 层 | 技术 |
|---|---|
| 服务端 | Node.js + ws (WebSocket) |
| 客户端 | 原生 HTML/CSS/JS + Canvas |
| 部署 | Docker / Nginx 反向代理 / PM2 |
| HTTPS | Let's Encrypt (certbot) |

## 快速启动

```bash
# 安装依赖
npm install

# 启动服务（监听 3456 端口）
npm start
```

浏览器打开 `http://localhost:3456`。

## 部署到服务器

### 方式一：Docker + Cloudflare（推荐）

```bash
# 1. 在 Cloudflare 将域名指向服务器，开启代理（橙色云朵）
# 2. Cloudflare SSL/TLS → Full
# 3. 服务器上：
docker compose up -d
```

### 方式二：直接部署 + Nginx + Let's Encrypt

```bash
# 1. 上传代码到服务器 /opt/snake-multiplayer/
rsync -avz --exclude node_modules ./ root@你的IP:/opt/snake-multiplayer/

# 2. SSH 到服务器
ssh root@你的IP
cd /opt/snake-multiplayer
npm install --omit=dev

# 3. 配置 Nginx
cp snake-game.nginx.conf /etc/nginx/sites-available/snake-game
ln -s /etc/nginx/sites-available/snake-game /etc/nginx/sites-enabled/
# 注意：把配置中的域名改成你自己的
nginx -t && systemctl reload nginx

# 4. 申请 HTTPS 证书
certbot --nginx -d 你的域名.com

# 5. 用 PM2 启动
npm install -g pm2
pm2 start server.js --name snake-game
pm2 save && pm2 startup
```

### 方式三：Docker Compose + Nginx + Certbot

```bash
# 修改 docker-compose.ssl.yml 和 nginx.conf 中的域名
docker compose -f docker-compose.ssl.yml run --rm certbot \
  certonly --webroot -w /var/www/certbot -d 你的域名.com
docker compose -f docker-compose.ssl.yml up -d
```

## 项目结构

```
snake-multiplayer/
├── server.js                 # 游戏服务端（WebSocket + HTTP）
├── index.html                # 客户端单页面（首页/大厅/游戏/排行榜）
├── package.json
├── Dockerfile                # Docker 镜像
├── docker-compose.yml        # Docker 部署（配合 Cloudflare）
├── docker-compose.ssl.yml    # Docker 部署（Nginx + Certbot）
├── nginx.conf                # Nginx 配置模板（WebSocket 反代）
└── snake-game.nginx.conf     # 带 SSL 的 Nginx 配置模板
```

## 游戏配置

可在 `server.js` 顶部修改：

| 参数 | 默认值 | 说明 |
|---|---|---|
| `PORT` | 3456 | 服务端口 |
| `GRID.cols/rows` | 40/30 | 网格大小 |
| `TICK_MS` | 100 | 游戏帧间隔（毫秒） |
| `INITIAL_SNAKE_LEN` | 5 | 初始蛇身长度 |
| `ROOM_TIMEOUT_MS` | 10分钟 | 房间无活动自动清理 |

## 通信协议

客户端与服务端通过 WebSocket JSON 消息通信。

| 消息 | 方向 | 说明 |
|---|---|---|
| `create_room` | C→S | 创建房间 |
| `join_room` | C→S | 加入房间（附带 code） |
| `start_game` | C→S | 房主开始游戏 |
| `input` | C→S | 方向输入（up/down/left/right） |
| `restart` | C→S | 房主重新开局 |
| `room_created` | S→C | 房间创建成功（附带 code） |
| `player_joined` | S→C | 新玩家加入广播 |
| `game_started` | S→C | 游戏开始（附带初始蛇数据） |
| `game_state` | S→C | 每帧广播（蛇、食物、障碍物） |
| `game_over` | S→C | 游戏结束 + 排行榜 |

## License

MIT
