// Тест: таймер вопроса истёк, никто не нажал — вопрос закрывается,
// ответ показывается, очки не меняются, вопрос помечается сыгранным.
const fs = require('fs');
const path = require('path');

// временный пакет с коротким таймером (2 сек)
const dir = path.join(__dirname, 'games', '_test_timeout');
fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
fs.writeFileSync(path.join(dir, 'questions.json'), JSON.stringify({
  title: 'Тест таймаута',
  categories: [{
    name: 'Кат1',
    questions: [
      { value: 100, q: 'Вопрос на время', a: 'Ответ на вопрос', time: 2 },
      { value: 200, q: 'Второй вопрос', a: 'Второй ответ' },
    ],
  }],
}));

const { io } = require('socket.io-client');
const U = 'http://localhost:3100';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const host = io(U, { query: { role: 'host' } });
const board = io(U, { query: { role: 'board' } });
const p1 = io(U, { query: { role: 'player' } });
let hostState = null, boardState = null, hostToasts = [];
host.on('state', (s) => (hostState = s));
board.on('state', (s) => (boardState = s));
host.on('toast', (t) => hostToasts.push(t));

(async () => {
  await wait(400);
  host.emit('host:reset');
  await wait(300);
  p1.emit('player:join', { name: 'Алиса', avatar: '/api/avatar/1' }, () => {});
  await wait(300);
  host.emit('host:select-pack', { id: '_test_timeout' });
  await wait(300);
  host.emit('host:start');
  await wait(300);
  const scoreBefore = hostState.players[0].score;

  host.emit('host:pick', { cat: 0, idx: 0 });
  await wait(400);
  console.log('1. Вопрос открыт, экран =', hostState.screen,
    '| приём нажатий открыт:', hostState.buzzOpen);

  // никто не жмёт — ждём истечения 2-секундного таймера + запас
  await wait(2600);
  console.log('2. После таймаута экран =', hostState.screen, '(ожидаем reveal)');
  console.log('   Ответ показан на табло:', boardState.revealText === 'Ответ на вопрос',
    '|', JSON.stringify(boardState.revealText));
  console.log('   Очки игрока не изменились:', hostState.players[0].score === scoreBefore);
  console.log('   Тост ведущему:', JSON.stringify(hostToasts[hostToasts.length - 1]));

  // reveal без медиа — через ~3 сек возврат к табло, вопрос сыгран
  await wait(3400);
  console.log('3. Вернулись к табло:', hostState.screen === 'board');
  console.log('   Вопрос помечен used:', hostState.board[0].questions[0].used);
  console.log('   Другие вопросы не тронуты:', !hostState.board[0].questions[1].used);

  // регрессия: обычный сценарий с нажатием всё ещё работает
  host.emit('host:pick', { cat: 0, idx: 1 });
  await wait(400);
  p1.emit('buzz');
  await wait(300);
  console.log('4. После нажатия экран =', hostState.screen, '(ожидаем answer)');
  host.emit('host:judge', { correct: true });
  await wait(400);
  console.log('   Правильно → reveal:', hostState.screen === 'reveal',
    '| очки +200:', hostState.players[0].score === scoreBefore + 200);
  host.emit('host:back');

  host.emit('host:reset');
  await wait(200);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.error('ОШИБКА:', e); process.exit(1); });
