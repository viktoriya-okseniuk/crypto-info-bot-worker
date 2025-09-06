
import fetch from 'node-fetch';
import { ChartJSNodeCanvas } from 'chartjs-node-canvas';

const TOKEN = 'YOUR_TELEGRAM_BOT_TOKEN';
const TELEGRAM_API = `https://api.telegram.org/bot${TOKEN}`;
const chartCanvas = new ChartJSNodeCanvas({ width: 800, height: 400 });

// ========================== HELPERS ==========================

async function getTopCoins(env) {
  const cached = await env.CACHE.get('topCoins', { type: 'json' });
  const now = Date.now();
  if (cached && now - cached.lastUpdate < 30 * 60 * 1000) return cached.coins;

  const res = await fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=50&page=1');
  const data = await res.json();
  const coins = data.map(c => ({ id: c.id, symbol: c.symbol, name: c.name }));
  await env.CACHE.put('topCoins', JSON.stringify({ lastUpdate: now, coins }));
  return coins;
}

async function getAllCoins(env) {
  const cached = await env.CACHE.get('allCoins', { type: 'json' });
  const now = Date.now();
  if (cached && now - cached.lastUpdate < 6 * 60 * 60 * 1000) return cached.coins;

  const res = await fetch('https://api.coingecko.com/api/v3/coins/list');
  const data = await res.json();
  await env.CACHE.put('allCoins', JSON.stringify({ lastUpdate: now, coins: data }));
  return data;
}

async function getUserCoins(env, chatId) {
  const data = await env.USER_DATA.get(chatId, { type: 'json' });
  return data || [];
}

async function setUserCoins(env, chatId, coins) {
  await env.USER_DATA.put(chatId, JSON.stringify(coins));
}

async function getCryptoPrices(selectedCurrencies) {
  if (!selectedCurrencies.length) return '⚠️ Ти ще не обрав жодної валюти.';
  const ids = selectedCurrencies.join(',');
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`);
    const data = await res.json();
    let prices = '';
    for (const coin of selectedCurrencies) {
      if (!data[coin]?.usd) continue;
      prices += `💰 ${coin.toUpperCase()}: ${data[coin].usd}$ (${data[coin].usd_24h_change?.toFixed(2)}% за 24г)\n`;
    }
    return prices || '❌ Не вдалося отримати курс';
  } catch (e) {
    return '❌ Помилка при отриманні курсу';
  }
}

async function getChartBuffer(coinId, days) {
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/coins/${coinId}/market_chart?vs_currency=usd&days=${days}`);
    const data = await res.json();
    if (!data.prices) return null;

    const labels = data.prices.map(p => new Date(p[0]).toLocaleDateString());
    const prices = data.prices.map(p => p[1]);

    const config = {
      type: 'line',
      data: { labels, datasets: [{ label: `${coinId.toUpperCase()} (USD)`, data: prices, borderColor: 'blue', fill: false }] },
      options: { responsive: false, plugins: { legend: { display: true } }, scales: { x: { ticks: { maxTicksLimit: 10 } }, y: { beginAtZero: false } } }
    };
    return await chartCanvas.renderToBuffer(config);
  } catch {
    return null;
  }
}

// ========================== TELEGRAM API ==========================
async function sendMessage(chatId, text, extra = {}) {
  await fetch(`${TELEGRAM_API}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, text, ...extra }) });
}

async function sendPhoto(chatId, buffer, caption) {
  const base64 = buffer.toString('base64');
  await fetch(`${TELEGRAM_API}/sendPhoto`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, photo: `data:image/png;base64,${base64}`, caption }) });
}

// ========================== INLINE KEYBOARD HELPERS ==========================
function getCoinsKeyboard(coins, selected = [], page = 0, perPage = 10) {
  const start = page * perPage, end = start + perPage;
  const keyboard = coins.slice(start, end).map(c => [{ text: (selected.includes(c.id) ? '✅ ' : '') + `${c.symbol.toUpperCase()} (${c.name})`, callback_data: `coin_${c.id}` }]);
  const nav = [];
  if (page > 0) nav.push({ text: '⬅️ Назад', callback_data: `page_${page - 1}` });
  if (end < coins.length) nav.push({ text: '➡️ Вперед', callback_data: `page_${page + 1}` });
  if (nav.length) keyboard.push(nav);
  keyboard.push([{ text: '🔎 Пошук', callback_data: 'search' }]);
  return keyboard;
}

// ========================== WORKER FETCH ==========================
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== `/bot${TOKEN}` || request.method !== 'POST') return new Response('Crypto Bot Worker is running');

    const update = await request.json();
    const chatId = update.message?.chat?.id;
    const text = update.message?.text?.trim();
    const callback = update.callback_query;

    if (!chatId && !callback) return new Response('ok');

    // --- CALLBACK QUERY HANDLING ---
    if (callback) {
      const cbData = callback.data;
      if (cbData.startsWith('coin_')) {
        const coinId = cbData.split('_')[1];
        const coins = await getUserCoins(env, chatId);
        if (!coins.includes(coinId)) coins.push(coinId);
        else coins.splice(coins.indexOf(coinId), 1);
        await setUserCoins(env, chatId, coins);
        return sendMessage(chatId, `Вибрані: ${coins.join(', ')}`);
      }
      if (cbData.startsWith('page_')) return sendMessage(chatId, 'Навігація по сторінках (ще треба додати повну логіку)');
      if (cbData === 'search') return sendMessage(chatId, 'Введіть назву монети');
      if (cbData.startsWith('chooseChart_')) return sendMessage(chatId, 'Виберіть період для графіка (7,30,365)');
      if (cbData.startsWith('chart_')) return sendMessage(chatId, 'Побудова графіка...');
    }

    // --- TEXT MESSAGE HANDLING ---
    if (text === '/start') return sendMessage(chatId, 'Привіт! Обери дію.');
    if (text === 'Отримати курс зараз') {
      const coins = await getUserCoins(env, chatId);
      const prices = await getCryptoPrices(coins);
      return sendMessage(chatId, prices);
    }
    if (text === 'Вибрати валюти') {
      const coins = await getTopCoins(env);
      const selected = await getUserCoins(env, chatId);
      const keyboard = getCoinsKeyboard(coins, selected);
      return sendMessage(chatId, 'ТОП-50 валют:', { reply_markup: { inline_keyboard: keyboard } });
    }
    if (text === '📊 Графік') return sendMessage(chatId, 'Оберіть валюту для графіка: (ще треба додати клавіатуру)');

    return new Response('ok');
  }
};
