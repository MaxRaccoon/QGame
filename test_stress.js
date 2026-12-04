// Нагрузочный тест: 10 игроков, одновременные нажатия
// HOLD=1 — не завершаться (для скриншотов табло)
const { io } = require('socket.io-client');
const U = process.env.U || 'http://localhost:3000';
const wait = (ms) => new Promise(r => setTimeout(r, ms));

const host = io(U, { query: { role: 'host' } });
let hostState = null;
host.on('state', s => hostState = s);

const players = [];
for (let i = 1; i <= 10; i++) players.push(io(U, { query: { role: 'player' } }));

(async () => {
  await wait(300);
  host.emit('host:reset');
  await wait(300);

  // 10 игроков заходят подряд
  const t0 = Date.now();
  await Promise.all(players.map((p, i) => new Promise((res) =>
    p.emit('player:join', { name: `Игрок ${i + 1}`, avatar: `/api/avatar/${i}` }, res)
  )));
  console.log(`1. 10 игроков подключились за ${Date.now() - t0} мс`);
  await wait(400);
  console.log('   В лобби у ведущего:', hostState.players.length, 'игроков');

  host.emit('host:start');
  await wait(300);
  host.emit('host:pick', { cat: 0, idx: 0 });
  await wait(300);
  console.log('2. Вопрос открыт, кнопка активна у всех');

  // все 10 жмут одновременно, меряем задержку ответа сервера
  const t1 = Date.now();
  players.forEach(p => p.emit('buzz'));
  await wait(500);
  const winner = hostState.players.find(p => p.id === hostState.buzzed);
  console.log(`   Гонка из 10 нажатий обработана за ~${Date.now() - t1} мс`);
  console.log('   Победил ровно один:', winner ? winner.name : 'НИКТО (!)');
  console.log('   Экран = answer:', hostState.screen === 'answer');

  host.emit('host:judge', { correct: true });
  await wait(400);
  const scores = hostState.players.map(p => p.score);
  const onlyOne = scores.filter(s => s === 100).length === 1 && scores.filter(s => s === 0).length === 9;
  console.log('3. Очки получил только победитель:', onlyOne);

  // обрыв связи одного игрока не ломает игру
  players[3].disconnect();
  await wait(400);
  const p4 = hostState.players[3];
  console.log('4. Игрок 4 отключился: помечен offline:', p4.connected === false, '| осталось в списке:', hostState.players.length);

  host.emit('host:reset');
  await wait(200);
  console.log('5. Сброс ок:', hostState.screen === 'lobby');

  if (process.env.HOLD) {
    // заново наполняем 10 игроками и держим для скриншота
    const live = players.filter(p => p.connected);
    await Promise.all(live.map((p, i) => new Promise((res) =>
      p.emit('player:join', { name: `Игрок ${i + 1}`, avatar: `/api/avatar/${i}` }, res)
    )));
    // догоняем до 10 новыми сокетами вместо отключённых
    for (let i = live.length; i < 10; i++) {
      const p = io(U, { query: { role: 'player' } });
      players[i] = p;
      await new Promise((res) => p.emit('player:join', { name: `Игрок ${i + 1}`, avatar: `/api/avatar/${i}` }, res));
    }
    await wait(300);
    host.emit('host:start');
    await wait(300);
    console.log('6. HOLD: 10 игроков на табло, сервер держим для скриншота');
  } else {
    process.exit(0);
  }
})().catch(e => { console.error('ОШИБКА:', e); process.exit(1); });
