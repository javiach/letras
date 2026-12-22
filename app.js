const $ = id => document.getElementById(id);
const YT_SEARCH = 'https://www.googleapis.com/youtube/v3/search';
const LRCLIB = 'https://lrclib.net/api/search';
const MYMEMORY = 'https://api.mymemory.translated.net/get';

let player = null, ytReady = null, syncTimer = null;
let curLines = [], rowEls = [], curVideo = null, openId = 0;

const status = t => { $('status').textContent = t; };

// ---------- Ajustes: clave de YouTube guardada solo en este dispositivo ----------
$('ytKey').value = localStorage.getItem('ytKey') || '';
$('deeplUrl').value = localStorage.getItem('deeplUrl') || '';
$('googleOn').checked = localStorage.getItem('googleOn') === '1';
if (!$('ytKey').value) $('ajustes').open = true;
$('saveKey').onclick = () => {
  localStorage.setItem('ytKey', $('ytKey').value.trim());
  localStorage.setItem('deeplUrl', $('deeplUrl').value.trim());
  localStorage.setItem('googleOn', $('googleOn').checked ? '1' : '0');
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
  $('now').replaceChildren();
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
  translate();
}

function getCache() {
  return JSON.parse(localStorage.getItem('trad') || '{}');
}

function renderLines() {
  const cacheKey = curVideo + ':' + currentEngine();
  const cache = getCache()[cacheKey];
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

// Resalta la línea que suena según el tiempo del vídeo y la muestra arriba con su traducción
let lastIdx = -2;

function startSync() {
  clearInterval(syncTimer);
  lastIdx = -2;
  syncTimer = setInterval(() => {
    if (!player || !player.getCurrentTime || !curLines.length) return;
    const t = player.getCurrentTime();
    let idx = -1;
    curLines.forEach((l, i) => { if (l.t <= t) idx = i; });
    if (idx === lastIdx) return;
    lastIdx = idx;
    rowEls.forEach(([a, b], i) => {
      const on = i === idx;
      a.classList.toggle('on', on);
      b.classList.toggle('on', on);
    });
    // Solo se desplaza la página si la línea actual queda fuera de la pantalla
    if (idx >= 0 && rowEls[idx]) {
      const r = rowEls[idx][0].getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) {
        rowEls[idx][0].scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
    showNow(idx);
  }, 200);
}

function showNow(idx) {
  const now = $('now');
  if (idx < 0 || !rowEls[idx]) { now.replaceChildren(); return; }
  const o = document.createElement('div');
  o.className = 'o';
  o.textContent = curLines[idx].text;
  const t = document.createElement('div');
  t.className = 't';
  t.textContent = rowEls[idx][1].textContent || '…';
  now.replaceChildren(o, t);
}

// ---------- Traducción (MyMemory, sin clave), guardada por vídeo ----------
// Se traduce sola al abrir la canción. Cada línea aparece en cuanto está lista.
// Motor de traducción activo: DeepL si está configurado, luego Google (opcional) y MyMemory por defecto
function currentEngine() {
  if (localStorage.getItem('deeplUrl')) return 'deepl';
  if (localStorage.getItem('googleOn') === '1') return 'google';
  return 'mymemory';
}

// Endpoint interno de Google Translate (no oficial, sin clave). Traduce varias líneas separadas por salto.
async function googleBatch(lines) {
  const q = lines.join('\n');
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=es&dt=t&q=' + encodeURIComponent(q);
  const r = await fetch(url);
  if (!r.ok) throw new Error('Google Translate no respondió (' + r.status + ')');
  const data = await r.json();
  return data[0].map(s => s[0]).join('').split('\n');
}

// Con DeepL (si hay traductor configurado) se traduce todo de una vez, con contexto.
// Si no, se usa MyMemory línea a línea, y cada línea aparece en cuanto está lista.
async function translate() {
  if (!curLines.length) return;
  const vid = curVideo;
  const engine = currentEngine();
  const deepl = localStorage.getItem('deeplUrl');
  const cacheKey = vid + ':' + engine;
  const cache = getCache();
  if (cache[cacheKey] && cache[cacheKey].length === curLines.length) { renderLines(); return; }
  status('Traduciendo...');
  try {
    const out = [];
    if (engine === 'deepl') {
      for (let i = 0; i < curLines.length; i += 50) {
        const texts = curLines.slice(i, i + 50).map(l => l.text);
        const r = await fetch(deepl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ texts })
        });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || j.message || 'el traductor no respondió');
        out.push(...j.translations.map(t => t.text));
      }
      if (vid !== curVideo) return; // se ha abierto otro vídeo mientras tanto
      out.forEach((t, i) => { if (rowEls[i]) rowEls[i][1].textContent = t; });
      if (lastIdx >= 0) showNow(lastIdx);
    } else if (engine === 'google') {
      for (let i = 0; i < curLines.length; i += 20) {
        const chunk = curLines.slice(i, i + 20).map(l => l.text);
        let res = await googleBatch(chunk).catch(() => null);
        // Si las líneas no se separan bien, se traducen una a una
        if (!res || res.length !== chunk.length) {
          res = [];
          for (const t of chunk) res.push((await googleBatch([t]))[0]);
        }
        out.push(...res);
      }
      if (vid !== curVideo) return;
      out.forEach((t, i) => { if (rowEls[i]) rowEls[i][1].textContent = t; });
      if (lastIdx >= 0) showNow(lastIdx);
    } else {
      for (let i = 0; i < curLines.length; i++) {
        if (vid !== curVideo) return;
        const params = new URLSearchParams({ q: curLines[i].text, langpair: 'en|es' });
        const j = await (await fetch(MYMEMORY + '?' + params)).json();
        if (Number(j.responseStatus) !== 200) throw new Error(j.responseDetails || 'error de traducción');
        out.push(j.responseData.translatedText);
        if (rowEls[i]) rowEls[i][1].textContent = out[i];
        if (i === lastIdx) showNow(i);
        if (i % 5 === 4) status('Traduciendo... ' + (i + 1) + '/' + curLines.length);
      }
    }
    const c = getCache();
    c[cacheKey] = out;
    localStorage.setItem('trad', JSON.stringify(c));
    status('Traducción lista (' + engine + ')');
  } catch (e) {
    status('Error al traducir: ' + e.message);
  }
}

// ---------- Arranque ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
