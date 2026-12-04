// Тест: переподключение игрока (rejoin), сохранение аватара, сброс
const { io } = require('socket.io-client');
const U = 'http://localhost:3000';
const wait = (ms) => new Promise(r => setTimeout(r, ms));

const host = io(U, { query: { role: 'host' } });
let hostState = null;
host.on('state', s => hostState = s);

(async () => {
  await wait(300);
  host.emit('host:reset');
  await wait(300);

  // 1. Игрок выбирает аватар из пула — сервер должен сохранить именно его
  const p1 = io(U, { query: { role: 'player' } });
  const joinRes = await new Promise(res => p1.emit('player:join', { name: 'Алиса', avatar: '/api/avatar/5' }, res));
  console.log('1. Аватар сохранён как выбранный:', joinRes.avatar === '/api/avatar/5', `(${joinRes.avatar})`);
  const aliceId = joinRes.id;

  // 2. Игра началась, у Алисы есть очки
  host.emit('host:start');
  await wait(300);
  host.emit('host:pick', { cat: 0, idx: 0 });
  await wait(300);
  p1.emit('buzz');
  await wait(200);
  host.emit('host:judge', { correct: true });
  await wait(300);
  console.log('2. Алиса заработала 100:', hostState.players.find(p => p.id === aliceId).score === 100);
  host.emit('host:back'); // пропускаем показ ответа
  await wait(200);

  // 3. Обрыв связи и возврат: новый сокет, тот же id
  p1.disconnect();
  await wait(400);
  console.log('3. После обрыва — offline:', hostState.players.find(p => p.id === aliceId).connected === false);
  const p1b = io(U, { query: { role: 'player' } });
  await wait(200);
  const rejoinRes = await new Promise(res => p1b.emit('player:rejoin', { id: aliceId }, res));
  await wait(300);
  const alice = hostState.players.find(p => p.id === aliceId);
  console.log('   Возврат успешен:', rejoinRes.ok === true,
    '| имя/аватар прежние:', rejoinRes.name === 'Алиса' && rejoinRes.avatar === '/api/avatar/5',
    '| очки на месте:', alice.score === 100,
    '| снова online:', alice.connected === true,
    '| дублей нет:', hostState.players.length === 1);

  // 4. После возврата игрок может играть (buzz работает по постоянному id)
  host.emit('host:pick', { cat: 0, idx: 1 });
  await wait(300);
  p1b.emit('buzz');
  await wait(300);
  console.log('4. Buzz после переподключения:', hostState.buzzed === aliceId && hostState.screen === 'answer');
  host.emit('host:judge', { correct: true });
  await wait(300);

  // 5. Чужой/невалидный id не пускает
  const pX = io(U, { query: { role: 'player' } });
  await wait(200);
  const bad = await new Promise(res => pX.emit('player:rejoin', { id: 'несуществующий' }, res));
  console.log('5. Невалидный id отклонён:', bad.ok === false);

  // 6. Сброс игры → game:reset приходит игроку
  let gotReset = false;
  p1b.on('game:reset', () => { gotReset = true; });
  host.emit('host:reset');
  await wait(400);
  console.log('6. Игрок получил game:reset:', gotReset, '| игроков на сервере:', hostState.players.length);

  process.exit(0);
})().catch(e => { console.error('ОШИБКА:', e); process.exit(1); });
