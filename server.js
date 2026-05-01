const http = require('http')
const fs = require('fs')
const path = require('path')
const os = require('os')
const { WebSocketServer } = require('ws')

// ===== 配置 =====
const PORT = process.env.PORT || 3456
const HOST = process.env.HOST || '0.0.0.0'
const HEARTBEAT_MS = 30000
const ROOM_TIMEOUT_MS = 10 * 60 * 1000 // 10分钟无活动自动清理

const GRID = { cols: 40, rows: 30 }
const TICK_MS = 100
const INITIAL_SNAKE_LEN = 5
const BASE_FOOD = 5
const FOOD_PER_PLAYER = 3
const COLORS = [
  '#00e676', '#ff1744', '#448aff', '#ffab00',
  '#e040fb', '#00e5ff', '#ff6e40', '#69f0ae',
]

// ===== MIME =====
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript',
  '.css':  'text/css',
  '.json': 'application/json',
  '.png':  'image/png',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
}

// ===== HTTP 服务 =====
const server = http.createServer((req, res) => {
  // 健康检查
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok', rooms: rooms.size, timestamp: Date.now() }))
    return
  }

  // 统计接口
  if (req.url === '/api/stats') {
    const stats = { rooms: [], totalPlayers: 0 }
    for (const room of rooms.values()) {
      stats.rooms.push({
        code: room.code,
        state: room.state,
        players: room.players.size,
      })
      stats.totalPlayers += room.players.size
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(stats))
    return
  }

  // 安全：防止目录遍历
  let filePath = req.url === '/' ? '/index.html' : req.url
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '')
  filePath = path.join(__dirname, filePath)

  const ext = path.extname(filePath)
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('Not Found')
    } else {
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      })
      res.end(data)
    }
  })
})

// ===== WebSocket =====
const wss = new WebSocketServer({ server })
const rooms = new Map()
const clients = new Map()

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code
  do { code = ''; for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)] }
  while (rooms.has(code))
  return code
}

function send(ws, data) {
  if (ws.readyState === 1) {
    try { ws.send(JSON.stringify(data)) } catch { /* 连接已断 */ }
  }
}

function broadcast(room, data) {
  for (const p of room.players.values()) {
    send(p.ws, data)
  }
}

// ===== Room 类 =====
class Room {
  constructor(code) {
    this.code = code
    this.players = new Map()
    this.snakes = []
    this.foods = []
    this.obstacles = []
    this.state = 'lobby'
    this.tickTimer = null
    this.createdAt = Date.now()
    this.lastActivity = Date.now()
  }

  addPlayer(ws, name, isHost) {
    const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
    const idx = this.players.size % COLORS.length
    const player = {
      ws, id,
      name: name || ('玩家' + (this.players.size + 1)),
      color: COLORS[idx],
      isHost,
    }
    this.players.set(id, player)
    this.lastActivity = Date.now()
    return player
  }

  removePlayer(id) {
    this.players.delete(id)
    this.lastActivity = Date.now()

    if (this.players.size === 0) {
      this.destroy()
      return
    }
    // 游戏中退出：蛇变障碍物
    if (this.state === 'playing') {
      const snake = this.snakes.find(s => s.id === id)
      if (snake && snake.alive) {
        snake.alive = false
        this.obstacles.push(...snake.segments.map(s => ({ x: s.x, y: s.y })))
      }
      this.checkGameEnd()
    }
    broadcast(this, { type: 'player_left', playerId: id, players: this.getPlayerList() })
  }

  getPlayerList() {
    return [...this.players.values()].map(p => ({ id: p.id, name: p.name, color: p.color }))
  }

  startGame() {
    this.state = 'counting'
    this.foods = []
    this.obstacles = []
    this.snakes = []
    this.lastActivity = Date.now()

    const starts = this.getStartPositions(this.players.size)
    let i = 0
    for (const player of this.players.values()) {
      const pos = starts[i++]
      const dir = this.getInitialDirection(pos)
      const segments = []
      for (let j = 0; j < INITIAL_SNAKE_LEN; j++) {
        segments.push({ x: pos.x - j * dir.x, y: pos.y - j * dir.y })
      }
      this.snakes.push({
        id: player.id,
        name: player.name,
        color: player.color,
        segments,
        direction: dir,
        nextDirection: dir,
        alive: true,
        score: 0,
      })
    }

    const foodCount = Math.max(BASE_FOOD, BASE_FOOD + this.players.size * FOOD_PER_PLAYER)
    for (let f = 0; f < foodCount; f++) this.spawnFood()

    broadcast(this, { type: 'game_started', snakes: this.getSnakeData(), grid: GRID })
    this.state = 'playing'

    clearInterval(this.tickTimer)
    this.tickTimer = setInterval(() => this.tick(), TICK_MS)
  }

  getStartPositions(count) {
    const margin = 3
    const zones = [
      { x: margin, y: margin },
      { x: GRID.cols - margin - INITIAL_SNAKE_LEN, y: margin },
      { x: margin, y: GRID.rows - margin },
      { x: GRID.cols - margin - INITIAL_SNAKE_LEN, y: GRID.rows - margin },
      { x: Math.floor(GRID.cols / 3), y: margin },
      { x: Math.floor(GRID.cols * 2 / 3), y: GRID.rows - margin },
      { x: margin, y: Math.floor(GRID.rows / 2) },
      { x: GRID.cols - margin - INITIAL_SNAKE_LEN, y: Math.floor(GRID.rows / 2) },
    ]
    return Array.from({ length: count }, (_, i) =>
      zones[i % zones.length] || {
        x: margin + Math.floor(Math.random() * (GRID.cols - margin * 2)),
        y: margin + Math.floor(Math.random() * (GRID.rows - margin * 2)),
      }
    )
  }

  getInitialDirection(pos) {
    return pos.x < GRID.cols / 2 ? { x: 1, y: 0 } : { x: -1, y: 0 }
  }

  spawnFood() {
    const occupied = new Set()
    for (const s of this.snakes) {
      for (const seg of s.segments) occupied.add(seg.x + ',' + seg.y)
    }
    for (const f of this.foods) occupied.add(f.x + ',' + f.y)
    for (const o of this.obstacles) occupied.add(o.x + ',' + o.y)

    for (let a = 0; a < 200; a++) {
      const fx = Math.floor(Math.random() * GRID.cols)
      const fy = Math.floor(Math.random() * GRID.rows)
      if (!occupied.has(fx + ',' + fy)) {
        this.foods.push({ x: fx, y: fy })
        return
      }
    }
  }

  tick() {
    if (this.state !== 'playing') return

    // 应用缓冲方向
    for (const snake of this.snakes) {
      if (!snake.alive) continue
      const nd = snake.nextDirection
      if (!(nd.x === -snake.direction.x && nd.y === -snake.direction.y)) {
        snake.direction = nd
      }
    }

    // 移动所有蛇
    for (const snake of this.snakes) {
      if (!snake.alive) continue
      const head = snake.segments[0]
      snake.segments.unshift({ x: head.x + snake.direction.x, y: head.y + snake.direction.y })
    }

    // 碰撞检测
    for (const snake of this.snakes) {
      if (!snake.alive) continue
      const head = snake.segments[0]

      // 撞墙
      if (head.x < 0 || head.x >= GRID.cols || head.y < 0 || head.y >= GRID.rows) {
        snake.alive = false
        this.onSnakeDie(snake)
        continue
      }

      // 撞障碍物
      if (this.obstacles.some(o => o.x === head.x && o.y === head.y)) {
        snake.alive = false
        this.onSnakeDie(snake)
        continue
      }

      // 撞其他蛇
      let dead = false
      for (const other of this.snakes) {
        if (other.id === snake.id) continue
        const startIdx = other.alive ? 0 : 0
        for (let i = startIdx; i < other.segments.length; i++) {
          if (other.segments[i].x === head.x && other.segments[i].y === head.y) {
            dead = true
            break
          }
        }
        if (dead) break
      }

      // 撞自己（跳过头部）
      if (!dead) {
        for (let i = 1; i < snake.segments.length; i++) {
          if (snake.segments[i].x === head.x && snake.segments[i].y === head.y) {
            dead = true
            break
          }
        }
      }

      if (dead) {
        snake.alive = false
        this.onSnakeDie(snake)
        continue
      }

      // 吃食物
      let ate = false
      for (let i = this.foods.length - 1; i >= 0; i--) {
        if (this.foods[i].x === head.x && this.foods[i].y === head.y) {
          snake.score += 10
          this.foods.splice(i, 1)
          ate = true
          break
        }
      }
      if (!ate) {
        snake.segments.pop()
      } else {
        this.spawnFood()
      }
    }

    // 补充食物
    const foodCount = Math.max(BASE_FOOD, BASE_FOOD + this.players.size * FOOD_PER_PLAYER)
    if (this.foods.length < foodCount) this.spawnFood()

    // 广播状态
    broadcast(this, {
      type: 'game_state',
      snakes: this.getSnakeData(),
      foods: this.foods,
      obstacles: this.obstacles,
    })

    this.checkGameEnd()
  }

  onSnakeDie(snake) {
    this.obstacles.push(...snake.segments.map(s => ({ x: s.x, y: s.y })))
  }

  checkGameEnd() {
    const alive = this.snakes.filter(s => s.alive)
    if (alive.length <= 1 && this.state === 'playing') {
      this.state = 'ended'
      clearInterval(this.tickTimer)
      this.lastActivity = Date.now()
      const results = this.snakes
        .map(s => ({ id: s.id, name: s.name, color: s.color, score: s.score, alive: s.alive }))
        .sort((a, b) => b.score - a.score)
      broadcast(this, { type: 'game_over', results })
    }
  }

  getSnakeData() {
    return this.snakes.map(s => ({
      id: s.id,
      name: s.name,
      color: s.color,
      segments: s.segments,
      direction: s.direction,
      alive: s.alive,
      score: s.score,
    }))
  }

  handleInput(playerId, direction) {
    const snake = this.snakes.find(s => s.id === playerId)
    if (!snake || !snake.alive) return
    const dirs = { up: { x: 0, y: -1 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } }
    const nd = dirs[direction]
    if (nd) {
      snake.nextDirection = nd
      this.lastActivity = Date.now()
    }
  }

  isStale() {
    return Date.now() - this.lastActivity > ROOM_TIMEOUT_MS
  }

  destroy() {
    clearInterval(this.tickTimer)
    rooms.delete(this.code)
    console.log(`Room ${this.code} destroyed`)
  }
}

// ===== WebSocket 消息处理 =====
wss.on('connection', (ws, req) => {
  const clientIP = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress
  console.log(`Client connected (${clientIP})`)

  // 心跳
  ws.isAlive = true
  ws.on('pong', () => { ws.isAlive = true })

  ws.on('message', (raw) => {
    let msg
    try { msg = JSON.parse(raw.toString()) } catch { return }

    switch (msg.type) {
      case 'create_room': {
        const code = genCode()
        const room = new Room(code)
        rooms.set(code, room)
        const player = room.addPlayer(ws, msg.name, true)
        clients.set(ws, { ws, roomCode: code, playerId: player.id })
        send(ws, { type: 'room_created', code, playerId: player.id, players: room.getPlayerList() })
        console.log(`Room ${code} created by ${player.name}`)
        break
      }

      case 'join_room': {
        const code = msg.code?.toUpperCase()
        const room = rooms.get(code)
        if (!room) {
          send(ws, { type: 'error', message: '房间不存在或已关闭' })
          return
        }
        if (room.state === 'playing' || room.state === 'counting') {
          send(ws, { type: 'error', message: '游戏已开始，无法加入' })
          return
        }
        if (room.players.size >= 8) {
          send(ws, { type: 'error', message: '房间已满（最多8人）' })
          return
        }
        const player = room.addPlayer(ws, msg.name, false)
        clients.set(ws, { ws, roomCode: code, playerId: player.id })
        send(ws, { type: 'room_joined', code, playerId: player.id, players: room.getPlayerList() })
        broadcast(room, { type: 'player_joined', players: room.getPlayerList() })
        console.log(`${player.name} joined room ${code}`)
        break
      }

      case 'start_game': {
        const info = clients.get(ws)
        if (!info) return
        const room = rooms.get(info.roomCode)
        if (!room) return
        const player = room.players.get(info.playerId)
        if (!player || !player.isHost) {
          send(ws, { type: 'error', message: '只有房主可以开始游戏' })
          return
        }
        if (room.players.size < 1) {
          send(ws, { type: 'error', message: '至少需要1名玩家' })
          return
        }
        if (room.state !== 'lobby') {
          send(ws, { type: 'error', message: '游戏已在进行中' })
          return
        }
        room.startGame()
        console.log(`Game started in room ${info.roomCode}`)
        break
      }

      case 'input': {
        const info = clients.get(ws)
        if (!info) return
        const room = rooms.get(info.roomCode)
        if (!room) return
        room.handleInput(info.playerId, msg.direction)
        break
      }

      case 'restart': {
        const info = clients.get(ws)
        if (!info) return
        const room = rooms.get(info.roomCode)
        if (!room) return
        const player = room.players.get(info.playerId)
        if (!player || !player.isHost) return
        room.startGame()
        console.log(`Game restarted in room ${info.roomCode}`)
        break
      }
    }
  })

  ws.on('close', () => {
    const info = clients.get(ws)
    if (info) {
      const room = rooms.get(info.roomCode)
      if (room) room.removePlayer(info.playerId)
      clients.delete(ws)
    }
    console.log('Client disconnected')
  })

  ws.on('error', () => {
    // 静默处理
  })
})

// ===== 心跳检测 =====
const heartbeat = setInterval(() => {
  for (const [ws, info] of clients) {
    if (ws.isAlive === false) {
      ws.terminate()
      const room = rooms.get(info.roomCode)
      if (room) room.removePlayer(info.playerId)
      clients.delete(ws)
      continue
    }
    ws.isAlive = false
    try { ws.ping() } catch { ws.terminate() }
  }

  // 清理过期房间
  for (const [code, room] of rooms) {
    if (room.isStale()) {
      console.log(`Cleaning stale room ${code}`)
      room.destroy()
    }
  }
}, HEARTBEAT_MS)

// ===== 优雅退出 =====
function shutdown(signal) {
  console.log(`\n${signal} received, shutting down...`)
  clearInterval(heartbeat)

  // 通知所有客户端
  for (const [ws] of clients) {
    try { ws.close(1001, 'Server shutting down') } catch {}
  }

  // 关闭 WebSocket 服务器
  wss.close(() => {
    server.close(() => {
      console.log('Server closed')
      process.exit(0)
    })
  })

  // 强制退出
  setTimeout(() => {
    console.error('Force exit after timeout')
    process.exit(1)
  }, 5000)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

// ===== 启动 =====
server.listen(PORT, HOST, () => {
  const ifaces = os.networkInterfaces()
  const ips = []
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) ips.push(iface.address)
    }
  }
  const localIP = ips[0] || 'localhost'
  console.log(`
  ╔══════════════════════════════════════════╗
  ║       🐍 贪吃蛇联机版 Server            ║
  ║   地址: http://localhost:${PORT}         ║
  ║   局域网: http://${localIP}:${PORT}      ║
  ║   健康检查: /health                      ║
  ╚══════════════════════════════════════════╝
  `)
})
