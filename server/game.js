const { getWords } = require('./wordService');

class GameRoom {
  constructor(hostId, hostName) {
    this.code = GameRoom.generateCode();
    this.host = { id: hostId, name: hostName, score: 0 };
    this.guest = null;
    this.state = 'waiting'; // waiting | lobby | countdown | playing | gameOver
    this.difficulty = 'medium';
    this.mode = 'fixed'; // fixed | timed
    this.roundCount = 10;
    this.timerDuration = 60; // seconds for timed mode
    this.words = [];
    this.currentWordIndex = 0;
    this.answers = {}; // { playerId: { answer, timestamp } }
    this.wordSentAt = 0; // timestamp when current word was sent
    this.roundTimer = null;
    this.gameTimer = null;
    this.roundResults = []; // history of each round
  }

  static generateCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no confusing chars
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
  }

  addGuest(guestId, guestName) {
    if (this.guest) return false;
    this.guest = { id: guestId, name: guestName, score: 0 };
    this.state = 'lobby';
    return true;
  }

  getPlayer(playerId) {
    if (this.host.id === playerId) return this.host;
    if (this.guest && this.guest.id === playerId) return this.guest;
    return null;
  }

  getOpponent(playerId) {
    if (this.host.id === playerId) return this.guest;
    if (this.guest && this.guest.id === playerId) return this.host;
    return null;
  }

  configure(difficulty, mode) {
    this.difficulty = difficulty;
    this.mode = mode;
  }

  async startGame() {
    const pool = await getWords(this.difficulty);
    if (!pool || pool.length === 0) return false;

    // Shuffle and pick words
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    const count = this.mode === 'fixed' ? this.roundCount : pool.length;
    this.words = shuffled.slice(0, Math.min(count, shuffled.length));
    this.currentWordIndex = 0;
    this.answers = {};
    this.roundResults = [];
    this.host.score = 0;
    this.guest.score = 0;
    this.state = 'playing';
    return true;
  }

  getCurrentWord() {
    if (this.currentWordIndex >= this.words.length) return null;
    return this.words[this.currentWordIndex];
  }

  submitAnswer(playerId, answer) {
    if (this.state !== 'playing') return null;
    if (this.answers[playerId]) return null; // already answered

    this.answers[playerId] = {
      answer: answer.trim(),
      timestamp: Date.now(),
    };

    // Check if both players have answered
    const bothAnswered =
      this.answers[this.host.id] && this.answers[this.guest.id];
    return bothAnswered ? this.evaluateRound() : 'waiting';
  }

  evaluateRound() {
    const word = this.getCurrentWord();
    if (!word) return null;

    const hostAnswer = this.answers[this.host.id];
    const guestAnswer = this.answers[this.guest.id];

    const hostCorrect =
      hostAnswer && hostAnswer.answer.toLowerCase() === word.word.toLowerCase();
    const guestCorrect =
      guestAnswer &&
      guestAnswer.answer.toLowerCase() === word.word.toLowerCase();

    // Calculate response times (seconds)
    const hostTime = hostAnswer ? Math.round((hostAnswer.timestamp - this.wordSentAt) / 100) / 10 : null;
    const guestTime = guestAnswer ? Math.round((guestAnswer.timestamp - this.wordSentAt) / 100) / 10 : null;

    // Base points for correct answer: 10
    if (hostCorrect) this.host.score += 10;
    if (guestCorrect) this.guest.score += 10;

    // Speed bonus (only for correct answers):
    // Under 5s = +5, under 10s = +3, under 15s = +1
    const speedBonus = (time) => {
      if (time === null) return 0;
      if (time < 5) return 5;
      if (time < 10) return 3;
      if (time < 15) return 1;
      return 0;
    };

    let hostSpeedBonus = 0;
    let guestSpeedBonus = 0;
    if (hostCorrect) {
      hostSpeedBonus = speedBonus(hostTime);
      this.host.score += hostSpeedBonus;
    }
    if (guestCorrect) {
      guestSpeedBonus = speedBonus(guestTime);
      this.guest.score += guestSpeedBonus;
    }

    // First-to-answer bonus: +2 if both correct but you were faster
    if (hostCorrect && guestCorrect) {
      if (hostAnswer.timestamp < guestAnswer.timestamp) {
        this.host.score += 2;
        hostSpeedBonus += 2;
      } else if (guestAnswer.timestamp < hostAnswer.timestamp) {
        this.guest.score += 2;
        guestSpeedBonus += 2;
      }
    }

    const result = {
      word: word.word,
      hint: word.hint,
      host: {
        name: this.host.name,
        answer: hostAnswer ? hostAnswer.answer : '',
        correct: hostCorrect,
        time: hostTime,
        speedBonus: hostSpeedBonus,
      },
      guest: {
        name: this.guest.name,
        answer: guestAnswer ? guestAnswer.answer : '',
        correct: guestCorrect,
        time: guestTime,
        speedBonus: guestSpeedBonus,
      },
      scores: {
        host: this.host.score,
        guest: this.guest.score,
      },
    };

    this.roundResults.push(result);
    this.answers = {};
    this.currentWordIndex++;

    // Check if game is over (for fixed mode)
    if (
      this.mode === 'fixed' &&
      this.currentWordIndex >= this.words.length
    ) {
      this.state = 'gameOver';
      result.gameOver = true;
    }

    return result;
  }

  forceEvaluateRound() {
    // Fill in missing answers as empty strings
    if (!this.answers[this.host.id]) {
      this.answers[this.host.id] = { answer: '', timestamp: Date.now() };
    }
    if (!this.answers[this.guest.id]) {
      this.answers[this.guest.id] = { answer: '', timestamp: Date.now() };
    }
    return this.evaluateRound();
  }

  endGame() {
    this.state = 'gameOver';
    clearTimeout(this.roundTimer);
    clearTimeout(this.gameTimer);
    return this.getGameSummary();
  }

  getGameSummary() {
    let winner = null;
    if (this.host.score > this.guest.score) winner = this.host.name;
    else if (this.guest.score > this.host.score) winner = this.guest.name;

    return {
      winner,
      host: { name: this.host.name, score: this.host.score },
      guest: { name: this.guest.name, score: this.guest.score },
      rounds: this.roundResults,
      totalRounds: this.roundResults.length,
    };
  }

  resetForRematch() {
    this.state = 'lobby';
    this.words = [];
    this.currentWordIndex = 0;
    this.answers = {};
    this.roundResults = [];
    this.host.score = 0;
    if (this.guest) this.guest.score = 0;
    clearTimeout(this.roundTimer);
    clearTimeout(this.gameTimer);
  }
}

// Room manager
const rooms = new Map();

function createRoom(hostId, hostName) {
  const room = new GameRoom(hostId, hostName);
  // Avoid code collision
  while (rooms.has(room.code)) {
    room.code = GameRoom.generateCode();
  }
  rooms.set(room.code, room);
  return room;
}

function getRoom(code) {
  return rooms.get(code.toUpperCase()) || null;
}

function removeRoom(code) {
  rooms.delete(code);
}

function findRoomByPlayer(playerId) {
  for (const room of rooms.values()) {
    if (
      room.host.id === playerId ||
      (room.guest && room.guest.id === playerId)
    ) {
      return room;
    }
  }
  return null;
}

module.exports = {
  createRoom,
  getRoom,
  removeRoom,
  findRoomByPlayer,
};
