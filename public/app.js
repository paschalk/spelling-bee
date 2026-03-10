/* ── Connect to server ──────────────────────────────── */
const socket = io();

/* ── State ─────────────────────────────────────────── */
let roomCode = null;
let isHost = false;
let currentWord = null;
let gameMode = null;
let timerInterval = null;
let timerSecondsLeft = 0;

/* ── DOM references ────────────────────────────────── */
const $ = (id) => document.getElementById(id);

const screens = {
  landing: $('screen-landing'),
  waiting: $('screen-waiting'),
  lobby: $('screen-lobby'),
  countdown: $('screen-countdown'),
  game: $('screen-game'),
  gameover: $('screen-gameover'),
  disconnected: $('screen-disconnected'),
};

function showScreen(name) {
  Object.values(screens).forEach((s) => {
    s.classList.remove('active');
    s.classList.add('hidden');
  });
  screens[name].classList.remove('hidden');
  screens[name].classList.add('active');
}

/* ── Landing screen ────────────────────────────────── */
$('btn-create').addEventListener('click', () => {
  const name = $('player-name').value.trim();
  if (!name) {
    showError('Please enter your name.');
    return;
  }
  socket.emit('create-room', name);
});

$('btn-show-join').addEventListener('click', () => {
  $('join-section').classList.toggle('hidden');
});

$('btn-join').addEventListener('click', () => {
  const name = $('player-name').value.trim();
  const code = $('room-code-input').value.trim().toUpperCase();
  if (!name) { showError('Please enter your name.'); return; }
  if (!code || code.length !== 4) { showError('Enter a valid 4-character room code.'); return; }
  socket.emit('join-room', { code, playerName: name });
});

// Allow Enter key on room code input
$('room-code-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('btn-join').click();
});

function showError(msg) {
  const el = $('error-msg');
  el.textContent = msg;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 4000);
}

/* ── Socket events: Room flow ──────────────────────── */
socket.on('room-created', ({ code, playerName }) => {
  roomCode = code;
  isHost = true;
  $('room-code-display').textContent = code;
  showScreen('waiting');
});

socket.on('room-ready', ({ code, host, guest }) => {
  roomCode = code;
  $('lobby-host').textContent = host;
  $('lobby-guest').textContent = guest;

  if (isHost) {
    $('host-controls').classList.remove('hidden');
    $('guest-waiting').classList.add('hidden');
  } else {
    $('host-controls').classList.add('hidden');
    $('guest-waiting').classList.remove('hidden');
  }

  showScreen('lobby');
});

socket.on('error-msg', (msg) => {
  showError(msg);
});

socket.on('loading-words', () => {
  $('btn-start').disabled = true;
  $('btn-start').textContent = 'Loading words...';
});

/* ── Lobby: host config & start ────────────────────── */
$('select-difficulty').addEventListener('change', () => {
  if (!isHost) return;
  socket.emit('configure-game', {
    code: roomCode,
    difficulty: $('select-difficulty').value,
    mode: $('select-mode').value,
  });
});

$('select-mode').addEventListener('change', () => {
  if (!isHost) return;
  socket.emit('configure-game', {
    code: roomCode,
    difficulty: $('select-difficulty').value,
    mode: $('select-mode').value,
  });
});

$('btn-start').addEventListener('click', () => {
  socket.emit('configure-game', {
    code: roomCode,
    difficulty: $('select-difficulty').value,
    mode: $('select-mode').value,
  });
  socket.emit('start-game', roomCode);
});

socket.on('game-configured', ({ difficulty, mode }) => {
  $('select-difficulty').value = difficulty;
  $('select-mode').value = mode;
});

/* ── Game started → countdown ──────────────────────── */
socket.on('game-started', ({ mode, difficulty, totalRounds, timerDuration }) => {
  gameMode = mode;
  showScreen('countdown');

  let count = 3;
  $('countdown-display').textContent = count;

  const countdownInterval = setInterval(() => {
    count--;
    if (count > 0) {
      $('countdown-display').textContent = count;
    } else {
      clearInterval(countdownInterval);
      $('countdown-display').textContent = 'GO!';
      setTimeout(() => showScreen('game'), 500);
    }
  }, 1000);

  // Start timer display for timed mode
  if (mode === 'timed' && timerDuration) {
    timerSecondsLeft = timerDuration;
    $('game-timer').classList.remove('hidden');
    $('game-timer').textContent = formatTime(timerSecondsLeft);

    // Start after countdown finishes
    setTimeout(() => {
      timerInterval = setInterval(() => {
        timerSecondsLeft--;
        $('game-timer').textContent = formatTime(timerSecondsLeft);
        if (timerSecondsLeft <= 0) clearInterval(timerInterval);
      }, 1000);
    }, 3500);
  }
});

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/* ── New word ──────────────────────────────────────── */
socket.on('new-word', ({ wordIndex, totalWords, word, scores }) => {
  currentWord = word;

  // Update scores
  $('game-host-name').textContent = scores.host.name;
  $('game-host-score').textContent = scores.host.score;
  $('game-guest-name').textContent = scores.guest.name;
  $('game-guest-score').textContent = scores.guest.score;

  // Update round counter
  if (totalWords) {
    $('round-counter').textContent = `Word ${wordIndex} of ${totalWords}`;
  } else {
    $('round-counter').textContent = `Word ${wordIndex}`;
  }

  // Reset input state
  $('answer-input').value = '';
  $('answer-input').disabled = false;
  $('btn-submit').disabled = false;
  $('answer-status').classList.add('hidden');
  $('hint-text').classList.add('hidden');
  $('btn-hint').disabled = false;
  $('round-result-overlay').classList.add('hidden');

  // Focus input
  $('answer-input').focus();

  // Auto-play speech
  speakWord(word);
});

/* ── Text-to-Speech ────────────────────────────────── */
let femaleVoice = null;

function loadVoices() {
  const voices = window.speechSynthesis.getVoices();
  // Prefer a female English voice
  femaleVoice =
    voices.find((v) => v.lang.startsWith('en') && /female|zira|hazel|susan|samantha|karen|moira|fiona/i.test(v.name)) ||
    voices.find((v) => v.lang.startsWith('en') && /woman|girl/i.test(v.name)) ||
    voices.find((v) => v.lang.startsWith('en-') && v.name.includes('Microsoft') && !/mark|david|george|james/i.test(v.name)) ||
    voices.find((v) => v.lang.startsWith('en')) ||
    null;
  if (femaleVoice) console.log('TTS voice:', femaleVoice.name);
}

if ('speechSynthesis' in window) {
  window.speechSynthesis.onvoiceschanged = loadVoices;
  loadVoices(); // some browsers load synchronously
}

function speakWord(word) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(word);
  utterance.rate = 0.85;
  utterance.pitch = 1.1;
  utterance.lang = 'en-US';
  if (femaleVoice) utterance.voice = femaleVoice;
  window.speechSynthesis.speak(utterance);
}

$('btn-listen').addEventListener('click', () => {
  if (currentWord) speakWord(currentWord);
});

/* ── Submit answer ─────────────────────────────────── */
$('btn-submit').addEventListener('click', submitAnswer);
$('answer-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') submitAnswer();
});

function submitAnswer() {
  const answer = $('answer-input').value.trim();
  if (!answer) return;

  socket.emit('submit-answer', { code: roomCode, answer });
  $('answer-input').disabled = true;
  $('btn-submit').disabled = true;
  $('answer-status').textContent = 'Answer submitted! Waiting for opponent...';
  $('answer-status').classList.remove('hidden');
}

socket.on('answer-received', () => {
  $('answer-status').textContent = 'Answer submitted! Waiting for opponent...';
  $('answer-status').classList.remove('hidden');
});

/* ── Hint ──────────────────────────────────────────── */
$('btn-hint').addEventListener('click', () => {
  socket.emit('use-hint', roomCode);
  $('btn-hint').disabled = true;
});

socket.on('hint-result', ({ hint, newScore }) => {
  $('hint-text').textContent = `💡 ${hint}`;
  $('hint-text').classList.remove('hidden');

  // Update own score display
  if (isHost) {
    $('game-host-score').textContent = newScore;
  } else {
    $('game-guest-score').textContent = newScore;
  }
});

/* ── Round result ──────────────────────────────────── */
socket.on('round-result', (result) => {
  $('result-word').textContent = result.word;

  // Host result
  const hostEl = $('result-host');
  hostEl.className = `result-player ${result.host.correct ? 'correct' : 'incorrect'}`;
  hostEl.innerHTML = `
    <div class="rp-name">${escapeHtml(result.host.name)}</div>
    <div class="rp-answer">${result.host.answer ? escapeHtml(result.host.answer) : '(no answer)'}</div>
    <div class="rp-time">${result.host.time !== null ? result.host.time + 's' : '—'}${result.host.speedBonus ? ' <span class="bonus">+' + result.host.speedBonus + '</span>' : ''}</div>
  `;

  // Guest result
  const guestEl = $('result-guest');
  guestEl.className = `result-player ${result.guest.correct ? 'correct' : 'incorrect'}`;
  guestEl.innerHTML = `
    <div class="rp-name">${escapeHtml(result.guest.name)}</div>
    <div class="rp-answer">${result.guest.answer ? escapeHtml(result.guest.answer) : '(no answer)'}</div>
    <div class="rp-time">${result.guest.time !== null ? result.guest.time + 's' : '—'}${result.guest.speedBonus ? ' <span class="bonus">+' + result.guest.speedBonus + '</span>' : ''}</div>
  `;

  // Update scores
  $('game-host-score').textContent = result.scores.host;
  $('game-guest-score').textContent = result.scores.guest;

  $('round-result-overlay').classList.remove('hidden');
});

/* ── Game over ─────────────────────────────────────── */
socket.on('game-over', (summary) => {
  clearInterval(timerInterval);

  // Winner text
  if (summary.winner) {
    $('winner-text').textContent = `🏆 ${summary.winner} Wins!`;
  } else {
    $('winner-text').textContent = "It's a Tie!";
  }

  // Final scores
  $('final-host-name').textContent = summary.host.name;
  $('final-host-score').textContent = summary.host.score;
  $('final-guest-name').textContent = summary.guest.name;
  $('final-guest-score').textContent = summary.guest.score;

  // Round history
  const list = $('rounds-list');
  list.innerHTML = '';
  summary.rounds.forEach((r, i) => {
    const row = document.createElement('div');
    row.className = 'round-row';
    row.innerHTML = `
      <span class="rr-word">${i + 1}. ${escapeHtml(r.word)}</span>
      <span class="rr-result ${r.host.correct ? 'rr-correct' : 'rr-incorrect'}">${r.host.correct ? '✓' : '✗'} ${r.host.time !== null ? r.host.time + 's' : '—'}</span>
      <span class="rr-result ${r.guest.correct ? 'rr-correct' : 'rr-incorrect'}">${r.guest.correct ? '✓' : '✗'} ${r.guest.time !== null ? r.guest.time + 's' : '—'}</span>
    `;
    list.appendChild(row);
  });

  // Small delay to let the last round result overlay show first
  setTimeout(() => showScreen('gameover'), 1500);
});

/* ── Play again ────────────────────────────────────── */
$('btn-play-again').addEventListener('click', () => {
  socket.emit('play-again', roomCode);
});

/* ── Disconnection ─────────────────────────────────── */
socket.on('player-disconnected', ({ message }) => {
  clearInterval(timerInterval);
  $('disconnect-msg').textContent = message;
  showScreen('disconnected');
});

/* ── Utility ───────────────────────────────────────── */
function escapeHtml(text) {
  const div = document.createElement('div');
  div.appendChild(document.createTextNode(text));
  return div.innerHTML;
}
