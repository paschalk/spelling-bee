const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { createRoom, getRoom, removeRoom, findRoomByPlayer } = require('./game');
const { preloadWords } = require('./wordService');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, '..', 'public')));

const ROUND_TIMEOUT = 20000; // 20 seconds per word

// ─── Socket.IO event handling ───────────────────────────────────

io.on('connection', (socket) => {
  console.log(`Player connected: ${socket.id}`);

  // ── Create a room ──
  socket.on('create-room', (playerName) => {
    if (!playerName || typeof playerName !== 'string') return;
    const name = playerName.trim().substring(0, 20);
    if (!name) return;

    const room = createRoom(socket.id, name);
    socket.join(room.code);
    socket.emit('room-created', { code: room.code, playerName: name });
    console.log(`Room ${room.code} created by ${name}`);
  });

  // ── Join a room ──
  socket.on('join-room', ({ code, playerName }) => {
    if (!code || !playerName || typeof code !== 'string' || typeof playerName !== 'string') return;
    const cleanCode = code.trim().toUpperCase().substring(0, 4);
    const name = playerName.trim().substring(0, 20);
    if (!cleanCode || !name) return;

    const room = getRoom(cleanCode);
    if (!room) {
      socket.emit('error-msg', 'Room not found. Check the code and try again.');
      return;
    }
    if (room.state !== 'waiting') {
      socket.emit('error-msg', 'Room is full or game already in progress.');
      return;
    }

    const added = room.addGuest(socket.id, name);
    if (!added) {
      socket.emit('error-msg', 'Room is already full.');
      return;
    }

    socket.join(room.code);
    io.to(room.code).emit('room-ready', {
      code: room.code,
      host: room.host.name,
      guest: room.guest.name,
    });
    console.log(`${name} joined room ${room.code}`);
  });

  // ── Configure game settings (host only) ──
  socket.on('configure-game', ({ code, difficulty, mode }) => {
    const room = getRoom(code);
    if (!room || room.host.id !== socket.id) return;
    if (!['easy', 'medium', 'hard'].includes(difficulty)) return;
    if (!['fixed', 'timed'].includes(mode)) return;

    room.configure(difficulty, mode);
    io.to(room.code).emit('game-configured', { difficulty, mode });
  });

  // ── Start game (host only) ──
  socket.on('start-game', async (code) => {
    const room = getRoom(code);
    if (!room || room.host.id !== socket.id) return;
    if (room.state !== 'lobby') return;

    io.to(room.code).emit('loading-words');
    const started = await room.startGame();
    if (!started) {
      socket.emit('error-msg', 'Failed to start game. Could not load words.');
      return;
    }

    io.to(room.code).emit('game-started', {
      mode: room.mode,
      difficulty: room.difficulty,
      totalRounds: room.mode === 'fixed' ? room.words.length : null,
      timerDuration: room.mode === 'timed' ? room.timerDuration : null,
    });

    // Send first word after short countdown
    setTimeout(() => {
      sendNextWord(room);
    }, 3000);

    // Start game timer for timed mode
    if (room.mode === 'timed') {
      room.gameTimer = setTimeout(() => {
        endTimedGame(room);
      }, (room.timerDuration + 3) * 1000); // +3 for countdown
    }
  });

  // ── Submit answer ──
  socket.on('submit-answer', ({ code, answer }) => {
    const room = getRoom(code);
    if (!room || room.state !== 'playing') return;
    if (typeof answer !== 'string') return;

    const cleanAnswer = answer.trim().substring(0, 50);
    const result = room.submitAnswer(socket.id, cleanAnswer);

    if (result === 'waiting') {
      // Tell this player their answer was received
      socket.emit('answer-received');
      return;
    }

    if (result && typeof result === 'object') {
      clearTimeout(room.roundTimer);

      // Send round result to both players
      io.to(room.code).emit('round-result', result);

      if (result.gameOver) {
        const summary = room.getGameSummary();
        io.to(room.code).emit('game-over', summary);
      } else {
        // Next word after brief pause
        setTimeout(() => {
          sendNextWord(room);
        }, 3000);
      }
    }
  });

  // ── Use hint (costs 5 points) ──
  socket.on('use-hint', (code) => {
    const room = getRoom(code);
    if (!room || room.state !== 'playing') return;

    const player = room.getPlayer(socket.id);
    if (!player) return;

    const word = room.getCurrentWord();
    if (!word) return;

    player.score = Math.max(0, player.score - 5);
    socket.emit('hint-result', {
      hint: word.hint,
      newScore: player.score,
    });
  });

  // ── Play again ──
  socket.on('play-again', (code) => {
    const room = getRoom(code);
    if (!room) return;

    room.resetForRematch();
    io.to(room.code).emit('room-ready', {
      code: room.code,
      host: room.host.name,
      guest: room.guest.name,
    });
  });

  // ── Disconnect ──
  socket.on('disconnect', () => {
    const room = findRoomByPlayer(socket.id);
    if (!room) return;

    const player = room.getPlayer(socket.id);
    const playerName = player ? player.name : 'A player';

    clearTimeout(room.roundTimer);
    clearTimeout(room.gameTimer);

    io.to(room.code).emit('player-disconnected', {
      name: playerName,
      message: `${playerName} has disconnected. The game has ended.`,
    });

    removeRoom(room.code);
    console.log(`${playerName} disconnected. Room ${room.code} removed.`);
  });
});

// ─── Helper functions ───────────────────────────────────────────

function sendNextWord(room) {
  if (room.state !== 'playing') return;

  const word = room.getCurrentWord();
  if (!word) {
    // No more words — end game
    room.state = 'gameOver';
    const summary = room.getGameSummary();
    io.to(room.code).emit('game-over', summary);
    return;
  }

  room.wordSentAt = Date.now();

  io.to(room.code).emit('new-word', {
    wordIndex: room.currentWordIndex + 1,
    totalWords: room.mode === 'fixed' ? room.words.length : null,
    word: word.word, // the client needs this for TTS
    scores: {
      host: { name: room.host.name, score: room.host.score },
      guest: { name: room.guest.name, score: room.guest.score },
    },
  });

  // Set a timeout for this round
  room.roundTimer = setTimeout(() => {
    if (room.state !== 'playing') return;
    const result = room.forceEvaluateRound();
    if (result) {
      io.to(room.code).emit('round-result', result);
      if (result.gameOver) {
        const summary = room.getGameSummary();
        io.to(room.code).emit('game-over', summary);
      } else {
        setTimeout(() => sendNextWord(room), 3000);
      }
    }
  }, ROUND_TIMEOUT);
}

function endTimedGame(room) {
  if (room.state !== 'playing') return;
  clearTimeout(room.roundTimer);

  // Evaluate any pending round
  if (room.answers[room.host.id] || room.answers[room.guest.id]) {
    room.forceEvaluateRound();
  }

  const summary = room.endGame();
  io.to(room.code).emit('game-over', summary);
}

// ─── Start server ───────────────────────────────────────────────

const PORT = process.env.PORT || 3000;

// Pre-load word cache then start server
preloadWords().then(() => {
  server.listen(PORT, () => {
    console.log(`Spelling Bee server running on http://localhost:${PORT}`);
  });
}).catch((err) => {
  console.error('Failed to preload words, starting with fallback:', err.message);
  server.listen(PORT, () => {
    console.log(`Spelling Bee server running on http://localhost:${PORT}`);
  });
});
