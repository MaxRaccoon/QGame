// Тест: таймер из вопроса (time) + экран раскрытия ответа (a_img/a_audio)
const { io } = require('socket.io-client');
const U = 'http://localhost:3000';
const wait = (ms) => new Promise(r => setTimeout(r, ms));

const host = io(U, { query: { role: 'host' } });
const board = io(U, { query: { role: 'board' } });
const p1 = io(U, { query: { role: 'player' } });
let hostState = null, boardState = null;
host.on('state', s => hostState = s);
board.on('state', s => boardState = s);

(async () => {
  await wait(300);
  host.emit('host:reset');
  await wait(300);
  p1.emit('player:join', { name: 'Алиса', avatar: '/api/avatar/1' }, () => {});
  await wait(300);
  host.emit('host:start');
  await wait(300);

  // --- вопрос с time: 45 (Музыка 300 = cat 3, idx 2) ---
  host.emit('host:pick', { cat: 3, idx: 2 });
  await wait(300);
  const secs = Math.round((hostState.buzzDeadline - Date.now()) / 1000);
  console.log('1. Таймер вопроса с time:45 →', secs, 'сек (ожидаем ~45):', Math.abs(secs - 45) <= 1);
  console.log('   Аудио вопроса:', hostState.current.audio);

  // --- вопрос без time (Кино 100) — должен быть 30 сек ---
  host.emit('host:back');
  await wait(200);
  host.emit('host:pick', { cat: 0, idx: 0 });
  await wait(300);
  const secs2 = Math.round((hostState.buzzDeadline - Date.now()) / 1000);
  console.log('2. Вопрос без time →', secs2, 'сек (ожидаем ~30):', Math.abs(secs2 - 30) <= 1);
  host.emit('host:back');
  await wait(200);

  // --- reveal: География 500 (a_img = flag.png) ---
  host.emit('host:pick', { cat: 2, idx: 4 });
  await wait(300);
  console.log('3. Картинка вопроса (цензура):', hostState.current.img);
  p1.emit('buzz');
  await wait(200);
  host.emit('host:judge', { correct: true });
  await wait(300);
  console.log('   После «Правильно» экран =', hostState.screen, '(ожидаем reveal)');
  console.log('   На табло медиа ответа:', boardState.revealMedia ? boardState.revealMedia.img : 'НЕТ');
  console.log('   На табло ответ скрыт (только ведущему):', boardState.answer === undefined);
  console.log('   Ведущему ответ с картинкой:', hostState.answerImg);
  host.emit('host:back'); // ведущий листает дальше
  await wait(200);
  console.log('   Вернулись к табло:', hostState.screen === 'board',
    '| ячейка закрыта:', hostState.board[2].questions[4].used);

  // --- a_audio (Музыка 100, strings.wav) тоже ведёт в reveal ---
  host.emit('host:pick', { cat: 3, idx: 0 });
  await wait(300);
  p1.emit('buzz');
  await wait(200);
  host.emit('host:judge', { correct: true });
  await wait(300);
  console.log('4. Вопрос с a_audio → reveal:', hostState.screen === 'reveal',
    '| аудио ответа на табло:', boardState.revealMedia ? boardState.revealMedia.audio : 'НЕТ');
  host.emit('host:back');
  await wait(200);

  // --- обычный вопрос без медиа ответа: ответ показывается 3 сек и сам уходит ---
  host.emit('host:pick', { cat: 0, idx: 1 });
  await wait(300);
  p1.emit('buzz');
  await wait(200);
  host.emit('host:judge', { correct: true });
  await wait(300);
  console.log('5. Без a_img/a_audio → reveal с текстом ответа:',
    hostState.screen === 'reveal', '| текст на табло:', boardState.revealText === '«Терминатор»');
  await wait(3300);
  console.log('   Через ~3 сек сам вернулся к табло:', hostState.screen === 'board');

  // --- ручная корректировка очков ведущим ---
  const before = hostState.players[0].score;
  host.emit('host:adjust-score', { playerId: hostState.players[0].id, delta: -100 });
  await wait(300);
  console.log('6. Корректировка очков ведущим (−100):', hostState.players[0].score === before - 100);

  host.emit('host:reset');
  await wait(200);
  process.exit(0);
})().catch(e => { console.error('ОШИБКА:', e); process.exit(1); });
