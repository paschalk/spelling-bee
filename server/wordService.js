const fallbackWords = require('./words.json');

// ── In-memory cache of API-fetched words ────────────────────────
const cache = {
  easy: [],
  medium: [],
  hard: [],
  lastFetched: 0,
};

const CACHE_TTL = 30 * 60 * 1000; // refresh every 30 minutes

// ── Datamuse query patterns for each difficulty ─────────────────
// sp = spelled like pattern, md = metadata (s=syllables, f=frequency)
const DATAMUSE_QUERIES = {
  easy: [
    'https://api.datamuse.com/words?sp=????&md=sf&max=80',     // 4-letter
    'https://api.datamuse.com/words?sp=?????&md=sf&max=80',    // 5-letter
  ],
  medium: [
    'https://api.datamuse.com/words?sp=??????&md=sf&max=80',   // 6-letter
    'https://api.datamuse.com/words?sp=???????&md=sf&max=80',  // 7-letter
    'https://api.datamuse.com/words?sp=????????&md=sf&max=60', // 8-letter
  ],
  hard: [
    'https://api.datamuse.com/words?sp=?????????&md=sf&max=60',   // 9-letter
    'https://api.datamuse.com/words?sp=??????????&md=sf&max=50',  // 10-letter
    'https://api.datamuse.com/words?sp=???????????&md=sf&max=40', // 11-letter
    'https://api.datamuse.com/words?sp=????????????&md=sf&max=30',// 12-letter
  ],
};

// Words to exclude (offensive, abbreviations, names, etc.)
const WORD_PATTERN = /^[a-z]+$/; // only pure lowercase alpha — no hyphens, spaces, symbols

// ── Fetch definition from Free Dictionary API ───────────────────
async function fetchDefinition(word) {
  try {
    const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const meaning = data[0]?.meanings?.[0];
    const definition = meaning?.definitions?.[0]?.definition;
    return definition || null;
  } catch {
    return null;
  }
}

// ── Fetch words from Datamuse for a difficulty tier ─────────────
async function fetchWordsForDifficulty(difficulty) {
  const urls = DATAMUSE_QUERIES[difficulty];
  const allWords = [];

  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();

      for (const entry of data) {
        // Filter: must be a clean alphabetic word
        if (!entry.word || !WORD_PATTERN.test(entry.word)) continue;
        // Skip very common/boring words for hard, or too obscure for easy
        const freq = entry.tags?.find((t) => t.startsWith('f:'));
        const freqVal = freq ? parseFloat(freq.substring(2)) : 0;

        if (difficulty === 'easy' && freqVal < 5) continue;      // easy words should be common
        if (difficulty === 'medium' && freqVal < 1) continue;     // medium can be less common
        if (difficulty === 'hard' && freqVal < 0.3) continue;     // hard still needs to be real words

        allWords.push({
          word: entry.word,
          hint: null, // will fetch definitions separately
          freq: freqVal,
        });
      }
    } catch {
      // If one URL fails, continue with the rest
    }
  }

  // Deduplicate and sort by frequency (most common first for easy, rarest first for hard)
  const seen = new Set();
  const unique = allWords.filter((w) => {
    if (seen.has(w.word)) return false;
    seen.add(w.word);
    return true;
  });

  if (difficulty === 'hard') {
    unique.sort((a, b) => a.freq - b.freq); // rarest first
  } else {
    unique.sort((a, b) => b.freq - a.freq); // most common first
  }

  // Take top words and fetch definitions for them
  const selected = unique.slice(0, 80);
  const enriched = [];

  // Fetch definitions in batches of 10 to avoid hammering the API
  for (let i = 0; i < selected.length; i += 10) {
    const batch = selected.slice(i, i + 10);
    const definitions = await Promise.all(
      batch.map((w) => fetchDefinition(w.word))
    );
    for (let j = 0; j < batch.length; j++) {
      enriched.push({
        word: batch[j].word,
        hint: definitions[j] || `Spell the word: ${batch[j].word.length} letters`,
      });
    }
  }

  return enriched;
}

// ── Main function: get words (from cache, API, or fallback) ─────
async function getWords(difficulty) {
  // Return from cache if fresh
  if (cache[difficulty].length > 0 && Date.now() - cache.lastFetched < CACHE_TTL) {
    return cache[difficulty];
  }

  console.log(`Fetching fresh ${difficulty} words from APIs...`);
  try {
    const words = await fetchWordsForDifficulty(difficulty);
    if (words.length >= 10) {
      cache[difficulty] = words;
      cache.lastFetched = Date.now();
      console.log(`Cached ${words.length} ${difficulty} words from API`);
      return words;
    }
    throw new Error('Too few words returned');
  } catch (err) {
    console.log(`API fetch failed for ${difficulty}, using fallback: ${err.message}`);
    return fallbackWords[difficulty] || [];
  }
}

// ── Pre-warm the cache on startup ───────────────────────────────
async function preloadWords() {
  console.log('Pre-loading word cache from APIs...');
  const results = await Promise.all([
    getWords('easy'),
    getWords('medium'),
    getWords('hard'),
  ]);
  console.log(
    `Word cache ready — easy: ${results[0].length}, medium: ${results[1].length}, hard: ${results[2].length}`
  );
}

module.exports = { getWords, preloadWords };
