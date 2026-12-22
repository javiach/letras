const $ = id => document.getElementById(id);

const YT_SEARCH = 'https://www.googleapis.com/youtube/v3/search';
const LRCLIB = 'https://lrclib.net/api/search';
const MYMEMORY = 'https://api.mymemory.translated.net/get';

let player = null, ytReady = null, syncTimer = null;
let curLines = [], rowEls = [], curVideo = null, openId = 0;
let nextToken = '', searchQ = '', mode = 'playlist';

// Lista que se muestra al abrir la app (debe ser pública en YouTube)
let playlistId = 'PLeLynwdSzy7DpofOkFz-RadeUIy4f0wA2';
const YT_PLAYLIST = 'https://www.googleapis.com/youtube/v3/playlistItems';
const YT_VIDEOS = 'https://www.googleapis.com/youtube/v3/videos';

const status = t => { $('status').textContent = t; };

// ---------- Ajustes: la clave de YouTube se guarda solo en este dispositivo (no va en el código) ----------
const ytKey = () => localStorage.getItem('ytKey') || '';
$('ytKey').value = ytKey();
// Pantalla de bienvenida solo mientras no haya clave guardada
if (!ytKey()) {
  $('welcome').hidden = false;
  $('enter').onclick = () => {
    $('welcome').hidden = true;
    $('ajustes').open = true;
    $('ytKey').focus();
  };
} else {
  $('ajustes').open = false;
}
$('saveKey').onclick = () => {
  localStorage.setItem('ytKey', $('ytKey').value.trim());
  $('welcome').hidden = true;
  $('ajustes').open = false;
  status('Clave guardada');
  showPlaylist();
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
  if (!q) return;
  if (!ytKey()) { status('Pega primero la clave de YouTube en Ajustes'); $('ajustes').open = true; return; }
  // Si lo pegado es un enlace de YouTube o YouTube Music, se abre directamente
  const link = parseYt(q);
  if (link) { openLink(link); return; }
  nextToken = '';
  updateMore();
  status('Buscando vídeos...');
  $('videos').innerHTML = '';
  $('viewer').hidden = true;
  try {
    const params = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: '25', q, key: ytKey() });
    const j = await (await fetch(YT_SEARCH + '?' + params)).json();
    if (j.error) throw new Error(j.error.message);
    const items = j.items || [];
    status(items.length ? 'Elige un vídeo' : 'Sin resultados');
    nextToken = j.nextPageToken || '';
    searchQ = q;
    mode = 'search';
    addCards(items);
    updateMore();
  } catch (e) {
    status('Error de búsqueda: ' + e.message);
  }
}

// ---------- Más resultados ----------
// Cada "Cargar más" pide otra página a YouTube y gasta cupo; solo ocurre al pulsar el botón.
function addCards(items) {
  items.forEach(it => {
    const card = document.createElement('div');
    card.className = 'card';
    const img = document.createElement('img');
    // Algunos vídeos no traen la miniatura mediana; se usa la primera que exista
    const th = it.snippet.thumbnails || {};
    const pic = th.medium || th.default || th.high || th.standard || th.maxres;
    img.src = pic ? pic.url : '';
    img.alt = '';
    const info = document.createElement('div');
    info.className = 'info';
    info.textContent = it.snippet.title;
    const channel = document.createElement('small');
    channel.textContent = it.snippet.channelTitle;
    info.append(document.createElement('br'), channel);
    card.append(img, info);
    card.onclick = () => openVideo(it.id.videoId, it.snippet.title, it.snippet.channelTitle);
    $('videos').append(card);
  });
}

function updateMore() {
  $('more').hidden = !nextToken;
}

async function loadMore() {
  if (!nextToken) return;
  status('Cargando más resultados...');
  $('more').disabled = true;
  try {
    const j = await fetchPage(nextToken);
    nextToken = j.nextPageToken || '';
    addCards(j.items);
    status('Elige un vídeo');
  } catch (e) {
    status('Error al cargar más: ' + e.message);
  } finally {
    $('more').disabled = false;
    updateMore();
  }
}
$('more').onclick = loadMore;

// ---------- Enlaces pegados en la barra (YouTube y YouTube Music) ----------
// Devuelve { videoId } o { listId }. Si el enlace trae vídeo y lista, se abre el vídeo.
function parseYt(text) {
  let u;
  try { u = new URL(text.trim()); } catch (e) { return null; }
  const host = u.hostname.replace(/^(www\.|m\.)/, '');
  if (!['youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) return null;
  let videoId = null;
  if (host === 'youtu.be') {
    videoId = u.pathname.slice(1).split('/')[0];
  } else if (u.pathname === '/watch') {
    videoId = u.searchParams.get('v');
  } else {
    const m = u.pathname.match(/^\/(shorts|embed)\/([^/]+)/);
    if (m) videoId = m[2];
  }
  if (videoId && !/^[\w-]{11}$/.test(videoId)) videoId = null;
  let listId = u.searchParams.get('list');
  if (listId && !/^[\w-]+$/.test(listId)) listId = null;
  if (videoId) return { videoId };
  if (listId) return { listId };
  return null;
}

async function openLink(link) {
  if (link.videoId) {
    status('Abriendo vídeo...');
    let title = 'Vídeo de YouTube', channel = '';
    try {
      const params = new URLSearchParams({ part: 'snippet', id: link.videoId, key: ytKey() });
      const j = await (await fetch(YT_VIDEOS + '?' + params)).json();
      if (j.items && j.items[0]) {
        title = j.items[0].snippet.title;
        channel = j.items[0].snippet.channelTitle;
      }
    } catch (e) { /* si falla, se muestra el título genérico */ }
    openVideo(link.videoId, title, channel);
    return;
  }
  playlistId = link.listId;
  $('q').value = '';
  await showPlaylist();
}

// Pide una página, sea de la lista fija o de una búsqueda, y devuelve los vídeos con el mismo formato
async function fetchPage(token) {
  const key = ytKey();
  if (!key) throw new Error('Pon la clave de YouTube en Ajustes');
  const params = mode === 'playlist'
    ? { part: 'snippet', playlistId, maxResults: '50', key }
    : { part: 'snippet', type: 'video', maxResults: '25', q: searchQ, key };
  if (token) params.pageToken = token;
  const url = (mode === 'playlist' ? YT_PLAYLIST : YT_SEARCH) + '?' + new URLSearchParams(params);
  const j = await (await fetch(url)).json();
  if (j.error) throw new Error(j.error.message);
  // En listas se muestran todos los vídeos que devuelve YouTube, aunque no tengan miniatura
  let items = (j.items || []).filter(it => it.snippet && (mode === 'playlist' ? it.snippet.resourceId : it.snippet.thumbnails));
  if (mode === 'playlist') {
    items = items.map(it => ({ id: { videoId: it.snippet.resourceId.videoId }, snippet: it.snippet }));
  }
  return { nextPageToken: j.nextPageToken || '', items };
}

// Muestra la lista fija al abrir la app
async function showPlaylist() {
  if (!ytKey()) { status('Pon la clave de YouTube en Ajustes para ver la lista'); return; }
  mode = 'playlist';
  nextToken = '';
  $('videos').innerHTML = '';
  $('viewer').hidden = true;
  status('Cargando lista...');
  try {
    const j = await fetchPage('');
    nextToken = j.nextPageToken;
    addCards(j.items);
    status(j.items.length ? 'Elige un vídeo' : 'La lista está vacía');
  } catch (e) {
    status('Error al cargar la lista: ' + e.message);
  }
  updateMore();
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

// Solo los canales oficiales de artista dicen quién canta ("M.I.A. - Tema", "Radiohead - Topic", "...VEVO").
// Los demás canales (como "OST Station", que sube discos de muchos artistas) no se usan.
function artistFromChannel(c) {
  const s = String(c || '').trim();
  const m = s.match(/^(.+?)\s*-\s*(Tema|Topic)$/i);
  if (m) return m[1].trim();
  if (/VEVO$/i.test(s)) return s.replace(/VEVO$/i, '').trim();
  return '';
}

async function findLyrics(query, artist) {
  try {
    const r = await fetch(LRCLIB + '?q=' + encodeURIComponent(query));
    let items = (await r.json()).filter(i => i.syncedLyrics);
    // Si sabemos el artista, solo valen las letras de ese artista (si hay alguna)
    const wanted = norm(artist);
    if (wanted) {
      const same = items.filter(i => norm(i.artistName).includes(wanted) || wanted.includes(norm(i.artistName)));
      if (same.length) items = same;
    }
    if (!items.length) return null;
    const best = items.map(item => ({ item, s: score(query, item) })).sort((a, b) => b.s - a.s)[0];
    return best.s >= 0.6 ? best.item : null;
  } catch (e) {
    return null;
  }
}

async function openVideo(videoId, title, channel = '') {
  const myId = ++openId;
  curVideo = videoId;
  loadOffset();
  curLines = [];
  rowEls = [];
  $('viewer').hidden = false;
  $('title').textContent = title;
  // Al elegir un vídeo, la página baja hasta el reproductor
  $('viewer').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('out').innerHTML = '';
  $('now').replaceChildren();
  $('lyricsMsg').textContent = 'Buscando letra...';
  clearInterval(syncTimer);
  setPlayer(videoId);

  // El artista sale del título ("Artista - Canción") o del canal oficial del artista
  let track = cleanTitle(title);
  let artist = artistFromChannel(channel);
  const m = track.match(/^(.+?)\s+[-–]\s+(.+)$/);
  if (m) { artist = m[1].trim(); track = m[2].trim(); }
  const lrc = await findLyrics(track + (artist ? ' ' + artist : ''), artist);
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

// ---------- Sincronía manual (intros, anuncios o silencios al principio del vídeo) ----------
// Se guarda por vídeo. Un valor positivo retrasa la letra; negativo la adelanta.
let offset = 0;
const offsets = () => JSON.parse(localStorage.getItem('offs') || '{}');
function showOffset() {
  $('offLbl').textContent = (offset > 0 ? '+' : '') + offset.toFixed(1) + ' s';
}
function loadOffset() {
  offset = Number(offsets()[curVideo]) || 0;
  showOffset();
}
function setOffset(v) {
  offset = Math.round(v * 10) / 10;
  const m = offsets();
  m[curVideo] = offset;
  localStorage.setItem('offs', JSON.stringify(m));
  showOffset();
}
$('menos').onclick = () => setOffset(offset - 1);
$('mas').onclick = () => setOffset(offset + 1);
$('cero').onclick = () => setOffset(0);

// ---------- Opciones de la letra: seguir el scroll y diseño de columnas ----------
// "Seguir letra": la página se desplaza sola a la línea que suena (desactivado por defecto)
let follow = localStorage.getItem('follow2') === '1';
// "Una columna": la traducción va justo debajo de cada línea original
let single = localStorage.getItem('single') === '1';
function applyOptions() {
  $('seguir').textContent = 'Seguir letra: ' + (follow ? 'sí' : 'no');
  $('out').classList.toggle('single', single);
  $('diseno').textContent = single ? 'Dos columnas' : 'Una columna';
}
$('seguir').onclick = () => {
  follow = !follow;
  localStorage.setItem('follow2', follow ? '1' : '0');
  applyOptions();
};
$('diseno').onclick = () => {
  single = !single;
  localStorage.setItem('single', single ? '1' : '0');
  applyOptions();
};
applyOptions();

function getCache() {
  return JSON.parse(localStorage.getItem('trad2') || '{}');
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

// Resalta la línea que suena según el tiempo del vídeo y la muestra arriba con su traducción
let lastIdx = -2;

function startSync() {
  clearInterval(syncTimer);
  lastIdx = -2;
  syncTimer = setInterval(() => {
    if (!player || !player.getCurrentTime || !curLines.length) return;
    const t = player.getCurrentTime() - offset;
    let idx = -1;
    curLines.forEach((l, i) => { if (l.t <= t) idx = i; });
    if (idx === lastIdx) return;
    lastIdx = idx;
    rowEls.forEach(([a, b], i) => {
      const on = i === idx;
      a.classList.toggle('on', on);
      b.classList.toggle('on', on);
    });
    // Solo si "Seguir letra" está activo, y solo si la línea actual queda fuera de la pantalla
    if (follow && idx >= 0 && rowEls[idx]) {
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

// ---------- Traducción ----------
// Motor principal: Google Translate (endpoint no oficial, sin clave).
// Si Google falla en un trozo, se traduce línea a línea y, si tampoco va, con MyMemory.
// Se traduce sola al abrir la canción y cada línea aparece en cuanto está lista.

// Traduce varias líneas de una vez, separadas por salto de línea.
async function googleBatch(lines) {
  const q = lines.join('\n');
  const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=es&dt=t&q=' + encodeURIComponent(q);
  const r = await fetch(url);
  if (!r.ok) throw new Error('Google Translate no respondió (' + r.status + ')');
  const data = await r.json();
  return data[0].map(s => s[0]).join('').split('\n');
}

// Respaldo: MyMemory, una línea. Devuelve '' si tampoco funciona.
async function myMemory(text) {
  try {
    const params = new URLSearchParams({ q: text, langpair: 'en|es' });
    const j = await (await fetch(MYMEMORY + '?' + params)).json();
    return Number(j.responseStatus) === 200 ? j.responseData.translatedText : '';
  } catch (e) {
    return '';
  }
}

async function translate() {
  if (!curLines.length) return;
  const vid = curVideo;
  const cache = getCache();
  if (cache[vid] && cache[vid].length === curLines.length) { renderLines(); return; }
  status('Traduciendo...');
  const out = [];
  for (let i = 0; i < curLines.length; i += 20) {
    if (vid !== curVideo) return; // se ha abierto otro vídeo mientras tanto
    const chunk = curLines.slice(i, i + 20).map(l => l.text);
    let res = await googleBatch(chunk).catch(() => null);
    // Si las líneas no se separan bien, se traducen una a una con respaldo
    if (!res || res.length !== chunk.length) {
      res = [];
      for (const t of chunk) {
        const g = await googleBatch([t]).catch(() => null);
        res.push(g && g[0] ? g[0] : await myMemory(t));
      }
    }
    res.forEach((t, k) => {
      out[i + k] = t;
      if (rowEls[i + k]) rowEls[i + k][1].textContent = t;
    });
    if (lastIdx >= 0) showNow(lastIdx);
    status('Traduciendo... ' + Math.min(i + 20, curLines.length) + '/' + curLines.length);
  }
  if (vid !== curVideo) return;
  if (out.some(t => t)) {
    const c = getCache();
    c[vid] = out;
    localStorage.setItem('trad2', JSON.stringify(c));
  }
  status(out.every(t => t) ? 'Traducción lista' : 'Algunas líneas no se pudieron traducir');
}

// ---------- Arranque ----------
showPlaylist();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
