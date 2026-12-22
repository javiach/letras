const $ = id => document.getElementById(id);
const LRCLIB = 'https://lrclib.net/api/search';
const MYMEMORY = 'https://api.mymemory.translated.net/get';

let lib = JSON.parse(localStorage.getItem('biblioteca') || '[]');
let current = null;      // índice de la canción abierta
let curLines = [];       // líneas con tiempo de la canción abierta
let rowEls = [];         // pares [original, traducción] por línea
let player = null, ytReady = null, syncTimer = null;

if (localStorage.getItem('email')) $('email').value = localStorage.getItem('email');

const status = t => { $('status').textContent = t; };
const saveLib = () => localStorage.setItem('biblioteca', JSON.stringify(lib));

// Convierte el texto LRC en [{t: segundos, text}]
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

function videoIdFrom(text) {
  const t = text.trim();
  const m = t.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{11}$/.test(t) ? t : '';
}

// ---------- Ajustes ----------
$('saveEmail').onclick = () => {
  localStorage.setItem('email', $('email').value.trim());
  status('Email guardado');
};

// ---------- Búsqueda ----------
// Normaliza texto: sin tildes, en minúsculas y sin signos
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9ñ\s]/g, ' ').replace(/\s+/g, ' ').trim();

// Distancia de Levenshtein: número de cambios para convertir una palabra en otra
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

// Puntuación de 0 a 1: cada palabra buscada se compara con la palabra más parecida del resultado
function score(query, item) {
  const qTokens = norm(query).split(' ').filter(Boolean);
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
async function search() {
  const q = $('q').value.trim();
  if (!q) return;
  status('Buscando...');
  $('results').innerHTML = '';
  // Consultas variadas: frase completa, sin tildes y cada palabra por separado
  const words = norm(q).split(' ').filter(w => w.length >= 3);
  const queries = [...new Set([q, norm(q), ...words])].slice(0, 4);
  try {
    const answers = await Promise.allSettled(queries.map(x =>
      fetch(LRCLIB + '?q=' + encodeURIComponent(x)).then(r => r.json())));
    if (answers.every(a => a.status !== 'fulfilled')) throw new Error('sin conexión');
    const seen = new Map();
    for (const a of answers) {
      if (a.status !== 'fulfilled' || !Array.isArray(a.value)) continue;
      for (const item of a.value) {
        if (!item.syncedLyrics) continue;
        const key = norm(item.artistName + ' ' + item.trackName + ' ' + item.albumName);
        if (!seen.has(key)) seen.set(key, item);
      }
    }
    // Ordena por parecido con lo escrito y limita a 30
    const items = [...seen.values()]
      .map(item => ({ item, s: score(q, item) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 30)
      .map(x => x.item);
    status(items.length ? items.length + ' resultados con letra sincronizada' : 'Sin resultados con letra sincronizada');
    items.forEach(item => {
      const row = document.createElement('div');
      row.className = 'row';
      const label = document.createElement('span');
      label.textContent = item.artistName + ' - ' + item.trackName + (item.albumName ? ' (' + item.albumName + ')' : '');
      const btn = document.createElement('button');
      btn.textContent = 'Abrir';
      btn.onclick = () => openSong(addSong(item));
      row.append(label, btn);
      $('results').append(row);
    });
  } catch (e) {
    status('Error de búsqueda: ' + e.message + '. Si estás sin conexión, usa "Mis canciones".');
  }
}
$('buscar').onclick = search;
$('q').onkeydown = e => { if (e.key === 'Enter') search(); };

function addSong(item) {
  const i = lib.findIndex(s => s.artist === item.artistName && s.track === item.trackName);
  if (i >= 0) return i;
  lib.push({ artist: item.artistName, track: item.trackName, album: item.albumName || '',
             lrc: item.syncedLyrics, videoId: '', translations: null });
  saveLib();
  renderLibrary();
  return lib.length - 1;
}

// ---------- Mis canciones ----------
function renderLibrary() {
  const box = $('library');
  box.innerHTML = '';
  if (!lib.length) { box.textContent = 'Todavía no hay canciones guardadas.'; return; }
  lib.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('span');
    label.textContent = s.artist + ' - ' + s.track;
    const btn = document.createElement('button');
    btn.textContent = 'Abrir';
    btn.onclick = () => openSong(i);
    row.append(label, btn);
    box.append(row);
  });
}

// ---------- Vista de canción ----------
function openSong(i) {
  current = i;
  const s = lib[i];
  $('viewer').hidden = false;
  $('title').textContent = s.artist + ' - ' + s.track;
  $('ytLink').value = '';
  curLines = parseLrc(s.lrc);
  renderLines();
  setVideo(s.videoId, s.artist + ' ' + s.track);
  status('');
}

function renderLines() {
  const s = lib[current];
  const out = $('out');
  out.innerHTML = '<div class="head">Original (inglés)</div><div class="head">Traducción (español)</div>';
  rowEls = curLines.map((l, i) => {
    const a = document.createElement('div');
    a.className = 'line orig';
    a.textContent = l.text;
    const b = document.createElement('div');
    b.className = 'line trad';
    b.textContent = (s.translations && s.translations[i]) || '';
    out.append(a, b);
    return [a, b];
  });
}

function showTranslations() {
  const s = lib[current];
  rowEls.forEach(([, b], i) => { b.textContent = (s.translations && s.translations[i]) || ''; });
}

// ---------- Vídeo (reproductor oficial de YouTube) ----------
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

// Si la canción tiene un vídeo guardado, lo usa; si no, muestra los resultados de búsqueda de YouTube.
async function setVideo(id, query) {
  if (player) { player.destroy(); player = null; }
  clearInterval(syncTimer);
  $('player').innerHTML = '<div id="ytTarget"></div>';
  $('playerMsg').textContent = '';
  try {
    await loadYT();
    const playerVars = id ? {} : { listType: 'search', list: query };
    player = new YT.Player('ytTarget', {
      width: '100%', height: '315',
      ...(id ? { videoId: id } : {}),
      playerVars
    });
    startSync();
  } catch (e) {
    $('playerMsg').textContent = 'No se pudo cargar el reproductor (¿sin conexión?).';
  }
}

// Pegar un enlace fija ese vídeo para esta canción, por si la búsqueda eligió otro
$('ytLoad').onclick = () => {
  const id = videoIdFrom($('ytLink').value);
  if (!id) { status('Enlace de YouTube no válido'); return; }
  lib[current].videoId = id;
  saveLib();
  setVideo(id, '');
};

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

// ---------- Traducción (MyMemory, sin clave) ----------
$('translate').onclick = translate;

async function translate() {
  const s = lib[current];
  if (!s) return;
  if (s.translations && s.translations.length === curLines.length) { showTranslations(); return; }
  status('Traduciendo... (puede tardar unos segundos)');
  try {
    const email = localStorage.getItem('email');
    const out = [];
    for (let i = 0; i < curLines.length; i++) {
      const params = new URLSearchParams({ q: curLines[i].text, langpair: 'en|es' });
      if (email) params.set('de', email);
      const j = await (await fetch(MYMEMORY + '?' + params)).json();
      if (Number(j.responseStatus) !== 200) throw new Error(j.responseDetails || 'error de traducción');
      out.push(j.responseData.translatedText);
      if (i % 5 === 4) status('Traduciendo... ' + (i + 1) + '/' + curLines.length);
    }
    s.translations = out;
    saveLib();
    showTranslations();
    status('Traducción lista');
  } catch (e) {
    status('Error al traducir: ' + e.message + '. El límite gratuito diario puede haberse agotado.');
  }
}

// ---------- PDF ----------
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

$('pdf').onclick = () => {
  const s = lib[current];
  if (!s) return;
  let rows = '';
  curLines.forEach((l, i) => {
    rows += '<tr><td>' + esc(l.text) + '</td><td>' + esc((s.translations && s.translations[i]) || '') + '</td></tr>';
  });
  const w = window.open('', '_blank');
  if (!w) { status('Permite las ventanas emergentes para generar el PDF'); return; }
  w.document.write('<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>' + esc(s.track) + '</title>' +
    '<style>@page{margin:18mm}body{font-family:Arial,sans-serif;font-size:11pt}h1{font-size:16pt}' +
    'table{width:100%;border-collapse:collapse}th{text-align:left;border-bottom:1px solid #999;padding:4px 8px}' +
    'td{width:50%;vertical-align:top;padding:3px 8px;border-bottom:1px dotted #ccc}</style></head><body>' +
    '<h1>' + esc(s.artist + ' - ' + s.track) + '</h1><table><tr><th>Original (inglés)</th><th>Traducción (español)</th></tr>' +
    rows + '</table><scr' + 'ipt>window.onload = () => window.print();</scr' + 'ipt></body></html>');
  w.document.close();
};

// ---------- Quitar ----------
$('remove').onclick = () => {
  if (current === null) return;
  lib.splice(current, 1);
  saveLib();
  current = null;
  clearInterval(syncTimer);
  if (player) player.stopVideo();
  $('viewer').hidden = true;
  renderLibrary();
  status('Canción quitada');
};

// ---------- Arranque ----------
renderLibrary();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
