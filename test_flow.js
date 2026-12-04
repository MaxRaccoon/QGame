// Сквозной тест игровой логики: ведущий + 2 игрока
const { io } = require('socket.io-client');
const U = 'http://localhost:3000';
const wait = (ms) => new Promise(r => setTimeout(r, ms));

const host = io(U, { query: { role: 'host' } });
const board = io(U, { query: { role: 'board' } });
const p1 = io(U, { query: { role: 'player' } });
const p2 = io(U, { query: { role: 'player' } });

let hostState = null, p1State = null, p2State = null;
host.on('state', s => hostState = s);
p1.on('state', s => p1State = s);
p2.on('state', s => p2State = s);
host.on('toast', m => console.log('  [toast ведущему]', m));

(async () => {
  await wait(300);
  host.emit('host:reset'); // на случай мусора от прошлых прогонов
  await wait(300);
  p1.emit('player:join', { name: 'Алиса', avatar: '/api/avatar/1' }, () => {});
  p2.emit('player:join', { name: 'Борис', avatar: '/api/avatar/2' }, () => {});
  await wait(300);
  console.log('1. Лобби, игроков:', hostState.players.length);

  host.emit('host:start');
  await wait(300);
  console.log('2. Экран после старта:', hostState.screen);
  console.log('   Ведущий видит типы ячеек:', hostState.board[0].questions[2].type === 'cat' && hostState.board[1].questions[3].type === 'auction');

  // --- обычный вопрос с паузой таймера ---
  host.emit('host:pick', { cat: 0, idx: 1 }); // Кино за 200
  await wait(300);
  await wait(3000);
  p2.emit('buzz');
  p1.emit('buzz');
  await wait(300);
  const who = hostState.players.find(p => p.id === hostState.buzzed);
  console.log('3. Обычный вопрос. Первым нажал:', who.name, '| таймер на паузе:', hostState.buzzDeadline === null);
  host.emit('host:judge', { correct: false });
  await wait(300);
  const remSec = Math.round((hostState.buzzDeadline - Date.now()) / 1000);
  console.log('   «Неверно»: штраф -200:', hostState.players.find(p => p.id === who.id).score === -200,
    '| таймер продолжился, остаток:', remSec, 'сек');
  p1.emit('buzz'); // жмёт второй игрок
  await wait(200);
  host.emit('host:judge', { correct: true });
  await wait(300);
  console.log('   Правильно: счёт', hostState.players.map(p => `${p.name}=${p.score}`).join(', '));
  console.log('   После верного ответа — экран reveal:', hostState.screen === 'reveal');
  host.emit('host:back'); // ведущий пропускает показ ответа
  await wait(200);

  // --- кот в мешке (Кино 300 = cat 0, idx 2) ---
  host.emit('host:pick', { cat: 0, idx: 2 });
  await wait(300);
  console.log('4. Кот в мешке: экран =', hostState.screen, '| тип =', hostState.current.type);
  const alisa = hostState.players.find(p => p.name === 'Алиса');
  const boris = hostState.players.find(p => p.name === 'Борис');
  host.emit('host:cat-give', { playerId: alisa.id });
  await wait(300);
  boris.id; // noop
  p2.emit('buzz'); // Борис НЕ должен суметь нажать
  await wait(200);
  console.log('   Чужой игрок нажать не может:', hostState.screen === 'question' && hostState.buzzed === null);
  p1.emit('buzz'); // Алиса может
  await wait(200);
  console.log('   Назначенный игрок нажал:', hostState.buzzed === alisa.id);
  host.emit('host:judge', { correct: false }); // кот: неверно -> вопрос уходит
  await wait(300);
  console.log('   Неверно на коте: ячейка закрыта:', hostState.board[0].questions[2].used,
    '| штраф Алисе:', alisa.id && hostState.players.find(p => p.name === 'Алиса').score === -100); // 200-300
  host.emit('host:back'); // пропускаем показ ответа
  await wait(200);

  // --- аукцион (Наука 400 = cat 1, idx 3) ---
  host.emit('host:pick', { cat: 1, idx: 3 });
  await wait(300);
  console.log('5. Аукцион: экран =', hostState.screen, '| лимиты игрока (0..400 при счёте ≤0):',
    p1State.auction && p1State.auction.min === 0 && p1State.auction.max === 400, '| чужих ставок не видно:', p1State.auction && p1State.auction.bids === undefined);
  p1.emit('bid', { amount: 600 });
  p2.emit('bid', { amount: 700 });
  // у обоих очки ≤ 0 (Алиса -100, Борис -200) → максимум = номинал 400
  await wait(300);
  console.log('   Ведущий видит ставки:', hostState.auction.bids.map(b => b.amount).join(', '),
    '(обе ужаты до номинала 400: очков нет)');
  host.emit('host:auction-open');
  await wait(300);
  console.log('   При равных ставках побеждает первый — Алиса (400):',
    hostState.current.recipient === alisa.id && hostState.current.bid === 400);
  p1.emit('buzz');
  await wait(200);
  host.emit('host:judge', { correct: true }); // +ставка, не +номинал
  await wait(300);
  console.log('   Правильно на аукционе: Алиса получила +400:',
    hostState.players.find(p => p.name === 'Алиса').score === 300); // -100+400
  console.log('   Ячейка закрыта:', hostState.board[1].questions[3].used);
  host.emit('host:back'); // пропускаем показ ответа
  await wait(200);

  // --- медиа-вопросы ---
  host.emit('host:pick', { cat: 2, idx: 4 }); // География 500 с картинкой
  await wait(300);
  console.log('6. Картинка: путь подставлен из media пакета:', hostState.current.img === '/packs/demo/media/flag_censored.png');
  host.emit('host:back');
  await wait(200);
  host.emit('host:pick', { cat: 3, idx: 2 }); // Музыка 300 с аудио
  await wait(300);
  console.log('   Аудио: путь подставлен:', hostState.current.audio === '/packs/demo/media/melody_censored.wav');
  host.emit('host:back');
  await wait(200);

  host.emit('host:reset');
  await wait(200);
  console.log('7. Сброс: экран =', hostState.screen);
  console.log('   Список пакетов у ведущего:', hostState.packs ? hostState.packs.map(p => p.id).join(',') : 'нет');
  host.emit('host:select-pack', { id: 'demo' });
  await wait(200);
  console.log('   Выбор пакета работает:', hostState.packId === 'demo');
  console.log('   Итоговый счёт был: Алиса 300 (200-300+400), Борис -200');

  process.exit(0);
})().catch(e => { console.error('ОШИБКА:', e); process.exit(1); });
