'use strict';

/**
 * Deterministic symbol universe: the well-known tickers first so the demo can
 * talk about AAPL and NVDA, then enough generated three-letter tickers to reach
 * the 5,000 symbols the spec asks for.
 */

const FAMOUS = [
  { symbol: 'AAPL', price: 190.0 },
  { symbol: 'MSFT', price: 420.0 },
  { symbol: 'GOOGL', price: 175.0 },
  { symbol: 'AMZN', price: 185.0 },
  { symbol: 'TSLA', price: 250.0 },
  { symbol: 'NVDA', price: 130.0 },
  { symbol: 'META', price: 560.0 },
  { symbol: 'NFLX', price: 700.0 },
  { symbol: 'AMD', price: 160.0 },
  { symbol: 'INTC', price: 30.0 },
  { symbol: 'ORCL', price: 175.0 },
  { symbol: 'CRM', price: 330.0 },
  { symbol: 'ADBE', price: 500.0 },
  { symbol: 'PYPL', price: 80.0 },
  { symbol: 'UBER', price: 70.0 },
  { symbol: 'SHOP', price: 105.0 },
  { symbol: 'COIN', price: 250.0 },
  { symbol: 'PLTR', price: 65.0 },
  { symbol: 'SNOW', price: 160.0 },
  { symbol: 'SPOT', price: 380.0 },
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generatedSymbols(count, taken) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const out = [];
  for (let i = 0; i < letters.length && out.length < count; i += 1) {
    for (let j = 0; j < letters.length && out.length < count; j += 1) {
      for (let k = 0; k < letters.length && out.length < count; k += 1) {
        const symbol = letters[i] + letters[j] + letters[k];
        if (!taken.has(symbol)) out.push(symbol);
      }
    }
  }
  return out;
}

/**
 * @returns {{symbol: string, price: number, volatility: number}[]}
 */
function buildUniverse(count = 5000, seed = 20260101) {
  const random = mulberry32(seed);
  const taken = new Set(FAMOUS.map((entry) => entry.symbol));

  const universe = FAMOUS.map((entry) => ({
    symbol: entry.symbol,
    price: entry.price,
    // the famous names move a little more so a live demo triggers quickly
    volatility: 0.0004 + random() * 0.0006,
  }));

  for (const symbol of generatedSymbols(Math.max(0, count - universe.length), taken)) {
    universe.push({
      symbol,
      price: Number((20 + random() * 480).toFixed(2)),
      volatility: 0.0001 + random() * 0.0012,
    });
  }

  return universe;
}

module.exports = { buildUniverse, FAMOUS };
