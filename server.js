'use strict';

/**
 * QGame — локальный сервер игры «Своя игра».
 * Экраны:
 *   /board — публичное табло (второй монитор / проектор)
 *   /host  — кабинет ведущего
 *   /play  — клиент игрока (телефон)
 *
 * Пакеты вопросов лежат в games/<id>/:
 *   questions.json — вопросы
 *   media/         — картинки и аудио (.png, .mp3, .wav …)
 *
 * Поля вопроса: value, q, a, type ("cat" | "auction"), img, audio,
 *               a_img, a_audio — картинка/музыка к ответу: после того как вопрос
 *               сыгран, они показываются всем на табло (экран «раскрытия ответа»).
 *               time — время на ответ в секундах (по умолчанию 30), для музыкальных
 *               вопросов ставьте длительность песни.
 * Медиа указывается просто именем файла ("flag.png") — подставится media/ пакета.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

// ---------- аргументы / порт ----------
function arg(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
}
const PORT = Number(process.env.PORT || arg('--port') || 3000);
// Это LAN-игра: сервер обязан слушать все интерфейсы, иначе телефоны не подключатся.
// Аргумент --host (например, localhost от превью) намеренно игнорируем.
const HOST = '0.0.0.0';

const ROOT = __dirname;
const UPLOADS = path.join(ROOT, 'uploads');
const GAMES_DIR = path.join(ROOT, 'games');
if (!fs.existsSync(UPLOADS)) fs.mkdirSync(UPLOADS, { recursive: true });
if (!fs.existsSync(GAMES_DIR)) fs.mkdirSync(GAMES_DIR, { recursive: true });

// ---------- пакеты вопросов ----------
function listPacks() {
  return fs.readdirSync(GAMES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(GAMES_DIR, d.name, 'questions.json')))
    .map((d) => {
      let title = d.name;
      try {
        title = JSON.parse(fs.readFileSync(path.join(GAMES_DIR, d.name, 'questions.json'), 'utf8')).title || d.name;
      } catch { /* повреждённый json — покажем id */ }
      return { id: d.name, title };
    });
}

function mediaUrl(packId, file) {
  if (!file) return null;
  if (file.startsWith('/')) return file; // абсолютный путь — как есть (обратная совместимость)
  return `/packs/${packId}/media/${file.replace(/^media\//, '')}`;
}

function loadPack(packId) {
  const file = path.join(GAMES_DIR, packId, 'questions.json');
  const pack = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    title: pack.title || packId,
    categories: pack.categories.map((c) => ({
      name: c.name,
      questions: c.questions.map((q) => ({
        value: q.value, q: q.q, a: q.a,
        type: q.type || null,
        img: mediaUrl(packId, q.img),
        audio: mediaUrl(packId, q.audio),
        a_img: mediaUrl(packId, q.a_img),
        a_audio: mediaUrl(packId, q.a_audio),
        time: Number(q.time) > 0 ? Math.round(Number(q.time)) : null,
        used: false,
      })),
    })),
  };
}

// ---------- состояние игры ----------
const BUZZ_SECONDS = 30;
const packs = listPacks();

const state = {
  screen: 'lobby', // lobby | board | cat-pick | auction | question | answer | reveal
  packId: packs.length ? packs[0].id : null,
  pack: packs.length ? loadPack(packs[0].id) : { title: 'Нет пакетов', categories: [] },
  players: new Map(),    // id -> { id, name, avatar, score, connected }
  current: null,         // { cat, idx, value, q, a, type, img, audio, a_img, a_audio, time, recipient, bid }
  wrong: new Set(),
  auctionBids: new Map(),// playerId -> ставка (порядок = порядок поступления)
  buzzOpen: false,
  buzzed: null,
  buzzDeadline: null,    // timestamp окончания приёма ответов (null = пауза)
  buzzRemaining: null,   // остаток времени (мс) на момент нажатия
  timer: null,
};

function snapshot(forRole, forId) {
  const base = {
    screen: state.screen,
    title: state.pack.title,
    players: [...state.players.values()].map((p) => ({
      id: p.id, name: p.name, avatar: p.avatar, score: p.score, connected: p.connected,
    })),
    board: state.screen === 'lobby' ? null : state.pack.categories.map((c) => ({
      name: c.name,
      questions: c.questions.map((q) => forRole === 'host'
        ? { value: q.value, used: q.used, type: q.type } // ведущий видит 🐈/🔨 заранее
        : { value: q.value, used: q.used }),
    })),
    current: state.current
      ? {
          cat: state.current.cat, idx: state.current.idx,
          value: state.current.value, q: state.current.q,
          type: state.current.type, img: state.current.img, audio: state.current.audio,
          recipient: state.current.recipient, bid: state.current.bid,
        }
      : null,
    buzzOpen: state.buzzOpen,
    buzzed: state.buzzed,
    buzzDeadline: state.buzzDeadline,
    wrong: [...state.wrong],
  };
  // медиа и текст ответа показываются всем только на экране раскрытия (после судейства)
  if (state.screen === 'reveal' && state.current) {
    base.revealMedia = { img: state.current.a_img, audio: state.current.a_audio };
    base.revealText = state.current.a;
  }
  // ответ (текст, картинка, аудио), чужие ставки и список пакетов видны только ведущему
  if (forRole === 'host') {
    if (state.current) {
      base.answer = state.current.a;
      base.answerImg = state.current.a_img;
      base.answerAudio = state.current.a_audio;
    }
    if (state.screen === 'lobby') base.packs = listPacks();
    base.packId = state.packId;
    if (state.screen === 'auction') {
      base.auction = {
        bids: [...state.auctionBids.entries()].map(([id, amount]) => ({ id, amount })),
      };
    }
  }
  if (forRole === 'player' && state.screen === 'auction' && state.current) {
    const me = state.players.get(forId);
    // лимит ставки: от 0 до номинала + очки игрока (если они больше нуля)
    const maxBid = state.current.value + Math.max(0, me ? me.score : 0);
    base.auction = {
      myBid: state.auctionBids.get(forId) ?? null,
      nominal: state.current.value,
      min: 0,
      max: maxBid,
    };
  }
  return base;
}

function broadcast() {
  io.to('board').emit('state', snapshot('board'));
  io.to('host').emit('state', snapshot('host'));
  for (const [id, p] of state.players) {
    if (p.socketId) io.to(p.socketId).emit('state', { ...snapshot('player', id), me: id });
  }
}

function clearBuzzTimer() {
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  // заодно гасим таймер автопоказа ответа — все таймеры останавливаются вместе
  if (state.revealTimer) { clearTimeout(state.revealTimer); state.revealTimer = null; }
}

// запуск/возобновление приёма нажатий; без аргумента — время из вопроса
// (или стандартные BUZZ_SECONDS)
function armBuzz(durationMs) {
  clearBuzzTimer();
  const seconds = (state.current && state.current.time) ? state.current.time : BUZZ_SECONDS;
  const dur = durationMs != null ? durationMs : seconds * 1000;
  state.buzzOpen = true;
  state.buzzed = null;
  state.buzzDeadline = Date.now() + dur;
  state.timer = setTimeout(() => {
    state.buzzOpen = false;
    state.buzzDeadline = null;
    // время вышло, а нажать так никто и не успел (или нажал, но это другой сценарий):
    // вопрос закрываем — показываем ответ, очков никто не получает,
    // вопрос помечается сыгранным и пропадает с табло
    if (state.screen === 'question' && !state.buzzed && state.current) {
      const q = state.pack.categories[state.current.cat].questions[state.current.idx];
      io.to('host').emit('toast', `Время вышло — никто не нажал. Ответ: ${state.current.a}`);
      finishQuestion(q);
    } else {
      broadcast();
    }
  }, dur);
  broadcast();
}

function backToBoard() {
  clearBuzzTimer();
  state.current = null;
  state.wrong.clear();
  state.auctionBids.clear();
  state.buzzOpen = false;
  state.buzzed = null;
  state.buzzDeadline = null;
  state.buzzRemaining = null;
  state.screen = 'board';
  broadcast();
}

// вопрос сыгран: показываем ответ на табло всем.
// Без медиа — 3 секунды и возврат к табло автоматически;
// с медиа (a_img/a_audio) — ведущий листает сам, мелодия может звучать дольше.
function finishQuestion(q) {
  q.used = true;
  clearBuzzTimer();
  state.wrong.clear();
  state.auctionBids.clear();
  state.buzzOpen = false;
  state.buzzed = null;
  state.buzzDeadline = null;
  state.buzzRemaining = null;
  state.screen = 'reveal';
  if (!(state.current && (state.current.a_img || state.current.a_audio))) {
    state.revealTimer = setTimeout(backToBoard, 3000);
  }
  broadcast();
}

// ---------- HTTP ----------
const app = express();
app.use(express.json({ limit: '60mb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/uploads', express.static(UPLOADS));
// медиа пакетов: /packs/<id>/media/<file>; сами questions.json (с ответами!) не отдаём
app.use('/packs', (req, res, next) => {
  if (req.path.endsWith('.json')) return res.status(404).end();
  next();
}, express.static(GAMES_DIR));

app.get('/', (req, res) => res.redirect('/board'));
app.get('/board', (req, res) => res.sendFile(path.join(ROOT, 'public', 'board.html')));
app.get('/host', (req, res) => res.sendFile(path.join(ROOT, 'public', 'host.html')));
app.get('/play', (req, res) => res.sendFile(path.join(ROOT, 'public', 'play.html')));

// пул аватаров по умолчанию — генерируем SVG на лету
const AVATAR_POOL = [
  ['🦊', '#e8a33d'], ['🐼', '#8e9eab'], ['🐸', '#6abf69'], ['🦁', '#d98e4a'],
  ['🐨', '#9aa5b1'], ['🐷', '#e39ec1'], ['🐙', '#b06ab3'], ['🦄', '#a18cd1'],
  ['🐝', '#f0c440'], ['🦖', '#4fae62'], ['🐳', '#4a90d9'], ['🦉', '#8d6e63'],
];
app.get('/api/avatar/:i', (req, res) => {
  const i = Math.abs(parseInt(req.params.i, 10) || 0) % AVATAR_POOL.length;
  const [emoji, bg] = AVATAR_POOL[i];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">
    <rect width="128" height="128" rx="24" fill="${bg}"/>
    <text x="64" y="86" font-size="64" text-anchor="middle">${emoji}</text>
  </svg>`;
  res.type('image/svg+xml').send(svg);
});

// загрузка своего аватара (dataURL -> файл)
app.post('/api/avatar', (req, res) => {
  const data = String(req.body.image || '');
  const m = data.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/);
  if (!m) return res.status(400).json({ error: 'bad image' });
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const name = `a_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS, name), Buffer.from(m[2], 'base64'));
  res.json({ url: `/uploads/${name}` });
});

// инфо для подключения игроков: LAN URL + QR
function lanAddress() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}
app.get('/api/join', async (req, res) => {
  const url = `http://${lanAddress()}:${PORT}/play`;
  const qr = await QRCode.toDataURL(url, { width: 320, margin: 1 });
  res.json({ url, qr });
});

// ---------- редактор пакетов ----------
function safeId(id) {
  id = String(id || '');
  return /^[a-z0-9][a-z0-9\-_]{0,39}$/i.test(id) ? id : null;
}

app.get('/editor', (req, res) => res.sendFile(path.join(ROOT, 'public', 'editor.html')));

app.get('/api/packs', (req, res) => res.json(listPacks()));

app.get('/api/packs/:id', (req, res) => {
  const id = safeId(req.params.id);
  if (!id) return res.status(400).json({ error: 'bad id' });
  const f = path.join(GAMES_DIR, id, 'questions.json');
  if (!fs.existsSync(f)) return res.status(404).json({ error: 'not found' });
  try {
    res.json(JSON.parse(fs.readFileSync(f, 'utf8')));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// сохранить пакет (создаёт папку, если её нет)
app.post('/api/packs/:id', (req, res) => {
  const id = safeId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Имя папки: латиница, цифры, - и _' });
  const pack = req.body;
  if (!pack || !Array.isArray(pack.categories)) return res.status(400).json({ error: 'bad pack' });
  const clean = {
    title: String(pack.title || id).slice(0, 80),
    categories: pack.categories.map((c) => ({
      name: String(c.name || 'Категория').slice(0, 60),
      questions: (Array.isArray(c.questions) ? c.questions : []).map((q) => {
        const o = {
          value: Math.max(0, Math.round(Number(q.value) || 0)),
          q: String(q.q || ''),
          a: String(q.a || ''),
        };
        if (q.type === 'cat' || q.type === 'auction') o.type = q.type;
        if (q.img) o.img = String(q.img);
        if (q.audio) o.audio = String(q.audio);
        if (q.a_img) o.a_img = String(q.a_img);
        if (q.a_audio) o.a_audio = String(q.a_audio);
        const t = Math.round(Number(q.time));
        if (t > 0 && t <= 600) o.time = t;
        return o;
      }),
    })).filter((c) => c.questions.length > 0),
  };
  if (clean.categories.length === 0) return res.status(400).json({ error: 'Нужна хотя бы одна категория с вопросами' });
  const dir = path.join(GAMES_DIR, id);
  fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'questions.json'), JSON.stringify(clean, null, 2));
  res.json({ ok: true });
});

// загрузка медиафайла в media пакета (base64)
app.post('/api/packs/:id/media', (req, res) => {
  const id = safeId(req.params.id);
  if (!id) return res.status(400).json({ error: 'bad id' });
  const name = String(req.body.name || 'file').replace(/[^\w.\-а-яё]/gi, '_').slice(-60);
  const m = String(req.body.data || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return res.status(400).json({ error: 'bad data' });
  const dir = path.join(GAMES_DIR, id, 'media');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), Buffer.from(m[2], 'base64'));
  res.json({ file: name });
});

const server = http.createServer(app);
const io = new Server(server);

// страховочная рассылка состояния: если у клиента что-то «зависло»,
// максимум через 5 секунд придёт свежее состояние
setInterval(() => {
  if (state.players.size > 0 || state.screen !== 'lobby') broadcast();
}, 5000);

// ---------- Socket.IO ----------
io.on('connection', (socket) => {
  const role = ['host', 'board', 'player'].includes(socket.handshake.query.role)
    ? socket.handshake.query.role : 'board';

  if (role === 'host' || role === 'board') {
    socket.join(role);
    socket.emit('state', snapshot(role));
  }

  // --- игрок ---
  if (role === 'player') {
    socket.on('player:join', ({ name, avatar } = {}, ack) => {
      const id = crypto.randomUUID(); // постоянный id, переживает переподключения
      // принимаем выбранный игроком аватар (свой или из пула), иначе — случайный
      const av = String(avatar || '');
      const finalAvatar = (/^\/uploads\/[\w.\-]+$/.test(av) || /^\/api\/avatar\/\d+$/.test(av))
        ? av
        : `/api/avatar/${Math.floor(Math.random() * AVATAR_POOL.length)}`;
      state.players.set(id, {
        id,
        name: String(name || 'Игрок').slice(0, 24),
        avatar: finalAvatar,
        score: 0,
        connected: true,
        socketId: socket.id,
      });
      socket.data.playerId = id;
      if (typeof ack === 'function') ack({ ok: true, id, name: String(name || 'Игрок').slice(0, 24), avatar: finalAvatar });
      broadcast();
    });

    // возвращение в игру после обновления страницы или обрыва связи
    socket.on('player:rejoin', ({ id } = {}, ack) => {
      const p = state.players.get(String(id || ''));
      if (!p) { if (typeof ack === 'function') ack({ ok: false }); return; }
      p.socketId = socket.id;
      p.connected = true;
      socket.data.playerId = p.id;
      if (typeof ack === 'function') ack({ ok: true, id: p.id, name: p.name, avatar: p.avatar });
      socket.emit('state', { ...snapshot('player', p.id), me: p.id });
      broadcast();
    });

    socket.on('buzz', () => {
      const pid = socket.data.playerId;
      const me = pid && state.players.get(pid);
      if (!me) return;
      if (state.screen !== 'question' || !state.buzzOpen) return;
      if (state.wrong.has(pid)) return;
      // кот/аукцион: жать может только назначенный игрок
      if (state.current && state.current.recipient && state.current.recipient !== pid) return;
      // пауза: запоминаем остаток времени, пока игрок отвечает
      state.buzzRemaining = Math.max(0, (state.buzzDeadline || Date.now()) - Date.now());
      clearBuzzTimer();
      state.buzzOpen = false;
      state.buzzDeadline = null;
      state.buzzed = pid;
      state.screen = 'answer';
      broadcast();
    });

    // ставка на аукционе
    socket.on('bid', ({ amount } = {}) => {
      if (state.screen !== 'auction' || !state.current) return;
      const pid = socket.data.playerId;
      const me = pid && state.players.get(pid);
      if (!me) return;
      let a = Math.round(Number(amount));
      if (!Number.isFinite(a)) return;
      // лимит: от 0 до номинала + очки игрока (если они больше нуля)
      const maxBid = state.current.value + Math.max(0, me.score);
      a = Math.max(0, Math.min(maxBid, a));
      state.auctionBids.set(pid, a); // повторная ставка перезаписывает
      broadcast();
    });

    socket.on('disconnect', () => {
      const pid = socket.data.playerId;
      const me = pid && state.players.get(pid);
      // помечаем offline, только если это всё ещё актуальное соединение игрока
      if (me && me.socketId === socket.id) { me.connected = false; me.socketId = null; broadcast(); }
    });

    socket.emit('state', { ...snapshot('player', null), me: null });
  }

  // --- команды ведущего ---
  if (role === 'host') {
    socket.on('host:select-pack', ({ id } = {}) => {
      if (state.screen !== 'lobby') return;
      if (!listPacks().some((p) => p.id === id)) return;
      try {
        state.packId = id;
        state.pack = loadPack(id);
        broadcast();
      } catch (e) {
        io.to('host').emit('toast', `Не удалось загрузить пакет: ${e.message}`);
      }
    });

    socket.on('host:start', () => {
      try {
        state.pack = loadPack(state.packId); // перечитать вопросы на случай правок
      } catch (e) {
        io.to('host').emit('toast', `Ошибка в questions.json: ${e.message}`);
        return;
      }
      state.screen = 'board';
      state.current = null;
      state.wrong.clear();
      state.buzzRemaining = null;
      state.auctionBids.clear();
      for (const p of state.players.values()) p.score = 0;
      broadcast();
    });

    socket.on('host:pick', ({ cat, idx } = {}) => {
      if (state.screen !== 'board') return;
      const c = state.pack.categories[cat];
      const q = c && c.questions[idx];
      if (!q || q.used) return;
      state.current = {
        cat, idx, value: q.value, q: q.q, a: q.a,
        type: q.type, img: q.img, audio: q.audio,
        a_img: q.a_img, a_audio: q.a_audio,
        time: q.time,
        recipient: null, bid: null,
      };
      state.wrong.clear();
      state.buzzRemaining = null;
      if (q.type === 'cat') {
        state.screen = 'cat-pick';
        broadcast();
      } else if (q.type === 'auction') {
        state.screen = 'auction';
        state.auctionBids.clear();
        broadcast();
      } else {
        state.screen = 'question';
        armBuzz();
      }
    });

    // кот в мешке: ведущий выбирает, кому передать вопрос
    socket.on('host:cat-give', ({ playerId } = {}) => {
      if (state.screen !== 'cat-pick' || !state.current) return;
      if (!state.players.has(playerId)) return;
      state.current.recipient = playerId;
      state.screen = 'question';
      armBuzz();
    });

    // аукцион: открыть вопрос тому, кто поставил больше всех
    socket.on('host:auction-open', () => {
      if (state.screen !== 'auction' || !state.current) return;
      if (state.auctionBids.size === 0) return;
      let winner = null, top = -1;
      for (const [id, amount] of state.auctionBids) { // при равенстве — кто раньше
        if (amount > top) { top = amount; winner = id; }
      }
      state.current.recipient = winner;
      state.current.bid = top;
      state.screen = 'question';
      armBuzz();
    });

    socket.on('host:judge', ({ correct } = {}) => {
      if (state.screen !== 'answer' || !state.buzzed || !state.current) return;
      const p = state.players.get(state.buzzed);
      const amount = state.current.bid || state.current.value; // на аукционе играем на ставку
      if (p) p.score += correct ? amount : -amount;
      const q = state.pack.categories[state.current.cat].questions[state.current.idx];
      if (correct) {
        finishQuestion(q);
      } else if (state.current.recipient) {
        // кот/аукцион: второго шанса нет, вопрос уходит
        io.to('host').emit('toast', `Неверно. Ответ: ${state.current.a}`);
        finishQuestion(q);
      } else {
        state.wrong.add(state.buzzed);
        state.buzzed = null;
        const left = [...state.players.values()].filter(
          (pl) => pl.connected && !state.wrong.has(pl.id)
        );
        if (left.length > 0) {
          state.screen = 'question';
          // таймер продолжается с того места, где остановился
          const rem = state.buzzRemaining;
          state.buzzRemaining = null;
          armBuzz(rem != null && rem > 0 ? rem : undefined);
        } else {
          io.to('host').emit('toast', `Все ошиблись. Ответ: ${state.current.a}`);
          finishQuestion(q);
        }
      }
    });

    // ручная корректировка очков игрока (±100 и т.п.)
    socket.on('host:adjust-score', ({ playerId, delta } = {}) => {
      const p = state.players.get(String(playerId));
      if (!p) return;
      const d = Math.round(Number(delta));
      if (!Number.isFinite(d) || d === 0) return;
      p.score += d;
      broadcast();
    });

    // повторно проиграть аудио на табло (вопрос или раскрытие ответа)
    socket.on('host:play-media', () => {
      if (!state.current) return;
      if (state.screen === 'reveal' && state.current.a_audio) io.to('board').emit('play-audio');
      else if (state.current.audio) io.to('board').emit('play-audio');
    });

    socket.on('host:reopen', () => {
      if (state.screen === 'question') armBuzz();
    });

    socket.on('host:back', () => {
      if (state.screen === 'question' || state.screen === 'answer'
        || state.screen === 'cat-pick' || state.screen === 'auction'
        || state.screen === 'reveal') backToBoard();
    });

    socket.on('host:reset', () => {
      clearBuzzTimer();
      state.screen = 'lobby';
      state.current = null;
      state.wrong.clear();
      state.auctionBids.clear();
      state.buzzOpen = false;
      state.buzzed = null;
      state.buzzDeadline = null;
      state.buzzRemaining = null;
      state.players.clear();
      io.emit('game:reset'); // игроки выходят в форму входа
      broadcast();
    });
  }
});

server.listen(PORT, HOST, () => {
  const ip = lanAddress();
  console.log('');
  console.log('  QGame запущен!');
  console.log(`  Пакетов вопросов:   ${packs.length} (${packs.map((p) => p.id).join(', ') || 'нет'})`);
  console.log(`  Табло (проектор):   http://localhost:${PORT}/board`);
  console.log(`  Ведущий:            http://localhost:${PORT}/host`);
  console.log(`  Игроки (по WiFi):   http://${ip}:${PORT}/play`);
  console.log('');
});
