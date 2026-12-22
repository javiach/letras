const $ = id => document.getElementById(id);
const YT_SEARCH = 'https://www.googleapis.com/youtube/v3/search';
const LRCLIB = 'https://lrclib.net/api/search';
const MYMEMORY = 'https://api.mymemory.translated.net/get';

let player = null, ytReady = null, syncTimer = null;
let curLines = [], rowEls = [], curVideo = null, openId = 0;

const status = t => { $('status').textContent = t; };

// ---------- Ajustes: clave de YouTube guardada solo en este dispositivo ----------
$('ytKey').value = localStorage.getItem('ytKey') || '';
if (!$('ytKey').value) $('ajustes').open = true;
$('saveKey').onclick = () => {
  localStorage.setItem('ytKey', $('ytKey').value.trim());
  $('ajustes').open = false;
  status('Clave guardada');
};

// ---------- Búsqueda difusa (para ordenar las letras encontradas) ----------
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9ñ\s]/g, ' ').replace(/\s+/g, ' ').trim();

function lev(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
const similar = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length, 1);

function score(query, item) {
  const qTokens = norm(query).split(' ').filter(w => w.length >= 2);
  if (!qTokens.length) return 0;
  const text = norm(item.artistName + ' ' + item.trackName + ' ' + (item.albumName || ''));
  const tTokens = text.split(' ').filter(Boolean);
  let total = 0;
  for (const q of qTokens) {
    let best = text.includes(q) ? 1 : 0;
    for (const t of tTokens) best = Math.max(best, similar(q, t));
    total += best;
  }
  return total / qTokens.length;
}

// ---------- Búsqueda de vídeos (YouTube Data API) ----------
async function search() {
  const q = $('q').value.trim();
  const key = localStorage.getItem('ytKey');
  if (!q) return;
  if (!key) { status('Pega primero la clave de YouTube en Ajustes'); $('ajustes').open = true; return; }
  status('Buscando vídeos...');
  $('videos').innerHTML = '';
  $('viewer').hidden = true;
  try {
    const params = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: '12', q, key });
    const j = await (await fetch(YT_SEARCH + '?' + params)).json();
    if (j.error) throw new Error(j.error.message);
    const items = j.items || [];
    status(items.length ? 'Elige un vídeo' : 'Sin resultados');
    items.forEach(it => {
      const card = document.createElement('div');
      card.className = 'card';
      const img = document.createElement('img');
      img.src = (it.snippet.thumbnails.medium || it.snippet.thumbnails.default).url;
      img.alt = '';
      const info = document.createElement('div');
      info.className = 'info';
      info.textContent = it.snippet.title;
      const channel = document.createElement('small');
      channel.textContent = it.snippet.channelTitle;
      info.append(document.createElement('br'), channel);
      card.append(img, info);
      card.onclick = () => openVideo(it.id.videoId, it.snippet.title);
      $('videos').append(card);
    });
  } catch (e) {
    status('Error de búsqueda: ' + e.message);
  }
}
$('buscar').onclick = search;
$('q').onkeydown = e => { if (e.key === 'Enter') search(); };

// ---------- Vídeo + letra ----------
// Quita lo que sobra del título de YouTube: "(Official Video)", "[Lyrics]", "HD"...
function cleanTitle(t) {
  return t
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .replace(/\b(official|video|lyrics?|letra|audio|hd|4k|remaster(ed)?|visualizer|music video)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}

function parseLrc(lrc) {
  const out = [];
  for (const raw of lrc.split('\n')) {
    const m = raw.match(/^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/);
    if (!m) continue;
    const text = m[3].trim();
    if (text) out.push({ t: Number(m[1]) * 60 + Number(m[2]), text });
  }
  return out;
}

async function findLyrics(query) {
  try {
    const r = await fetch(LRCLIB + '?q=' + encodeURIComponent(query));
    const items = (await r.json()).filter(i => i.syncedLyrics);
    if (!items.length) return null;
    const best = items.map(item => ({ item, s: score(query, item) })).sort((a, b) => b.s - a.s)[0];
    return best.s >= 0.6 ? best.item : null;
  } catch (e) {
    return null;
  }
}

async function openVideo(videoId, title) {
  const myId = ++openId;
  curVideo = videoId;
  curLines = [];
  rowEls = [];
  $('viewer').hidden = false;
  $('title').textContent = title;
  $('out').innerHTML = '';
  $('lyricsMsg').textContent = 'Buscando letra...';
  clearInterval(syncTimer);
  setPlayer(videoId);

  const lrc = await findLyrics(cleanTitle(title));
  if (myId !== openId) return; // se ha abierto otro vídeo mientras tanto

  if (!lrc) {
    $('lyricsMsg').textContent = 'No se encontró letra sincronizada para este vídeo.';
    return;
  }
  $('lyricsMsg').textContent = '';
  curLines = parseLrc(lrc.syncedLyrics);
  renderLines();
  startSync();
}

function getCache() {
  return JSON.parse(localStorage.getItem('trad') || '{}');
}

function renderLines() {
  const cache = getCache()[curVideo];
  const out = $('out');
  out.innerHTML = '<div class="head">Original (inglés)</div><div class="head">Traducción (español)</div>';
  rowEls = curLines.map((l, i) => {
    const a = document.createElement('div');
    a.className = 'line orig';
    a.textContent = l.text;
    const b = document.createElement('div');
    b.className = 'line trad';
    b.textContent = (cache && cache[i]) || '';
    out.append(a, b);
    return [a, b];
  });
}

// ---------- Reproductor oficial de YouTube ----------
function loadYT() {
  if (window.YT && YT.Player) return Promise.resolve();
  if (!ytReady) ytReady = new Promise(resolve => {
    window.onYouTubeIframeAPIReady = resolve;
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    document.body.append(s);
  });
  return ytReady;
}

async function setPlayer(id) {
  if (player) { player.destroy(); player = null; }
  $('player').innerHTML = '<div id="ytTarget"></div>';
  try {
    await loadYT();
    player = new YT.Player('ytTarget', { videoId: id, width: '100%', height: '315' });
  } catch (e) {
    $('lyricsMsg').textContent = 'No se pudo cargar el reproductor (¿sin conexión?).';
  }
}

// Resalta la línea que suena según el tiempo del vídeo
function startSync() {
  clearInterval(syncTimer);
  syncTimer = setInterval(() => {
    if (!player || !player.getCurrentTime || !curLines.length) return;
    const t = player.getCurrentTime();
    let idx = -1;
    curLines.forEach((l, i) => { if (l.t <= t) idx = i; });
    rowEls.forEach(([a, b], i) => {
      const on = i === idx;
      a.classList.toggle('on', on);
      b.classList.toggle('on', on);
    });
  }, 300);
}

// ---------- Traducción (MyMemory, sin clave), guardada por vídeo ----------
$('translate').onclick = translate;

async function translate() {
  if (!curLines.length) return;
  const cache = getCache();
  if (cache[curVideo] && cache[curVideo].length === curLines.length) { renderLines(); return; }
  status('Traduciendo...');
  const out = [];
  try {
    for (let i = 0; i < curLines.length; i++) {
      const params = new URLSearchParams({ q: curLines[i].text, langpair: 'en|es' });
      const j = await (await fetch(MYMEMORY + '?' + params)).json();
      if (Number(j.responseStatus) !== 200) throw new Error(j.responseDetails || 'error de traducción');
      out.push(j.responseData.translatedText);
      if (i % 5 === 4) status('Traduciendo... ' + (i + 1) + '/' + curLines.length);
    }
    cache[curVideo] = out;
    localStorage.setItem('trad', JSON.stringify(cache));
    renderLines();
    status('Traducción lista');
  } catch (e) {
    status('Error al traducir: ' + e.message + '. El límite gratuito diario puede haberse agotado.');
  }
}

// ---------- Arranque ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
