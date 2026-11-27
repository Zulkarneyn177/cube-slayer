// Cube Slayer — bağımsız, kolay düzenlenebilir absürt görsel efekt sistemi.
// Sadece yerel asset; harici internet/CDN yok. Kullanıcı sonra özel görsel ekleyebilir.
// Kullanım: CubeFx.spawn();  CubeFx.spawn({src:'assets/my.svg'});  CubeFx.setPool([...]);  CubeFx.addImage(...);  CubeFx.clear();
(function () {
  'use strict';

  var FX_PATH = 'assets/';
  var DEFAULT_FILES = ['nah-kedi.svg', 'saskin-kurbaga.svg', 'dramatik-kafatasi.svg', 'palyaco.svg', 'tas-surat.svg'];
  // Cube Slayer meme efektleri (kronolojik son 8 ekran görüntüsü; yerel PNG; orijinaller korunur).
  var MEME_FILES = ['meme_01.png','meme_02.png','meme_03.png','meme_04.png','meme_05.png','meme_06.png','meme_07.png','meme_08.png'];
  var FX_MIN = 0.7;          // ekranda kalma süresi (sn)
  var FX_MAX = 1.0;
  var MAX_FX = 2;            // aynı anda en fazla efekt
  var SIZE = 96;             // px
  var SAFE_PAD = 8;
  var POS_TRIES = 18;

  var pool = DEFAULT_FILES.slice();
  var layer = null;

  function ensureLayer() {
    if (layer && document.body.contains(layer)) return layer;
    layer = document.getElementById('fxLayer');
    return layer;
  }

  function encodeAssetSrc(p) {
    // yerel yol; boşluk/özel karakter güvenli; '/' korunur
    return p.split('/').map(function (seg) { return encodeURIComponent(seg).replace(/'/g, '%27'); }).join('/');
  }

  function viewportRect(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }

  function padRect(r, p) {
    return { left: r.left - p, top: r.top - p, right: r.right + p, bottom: r.bottom + p };
  }

  function overlaps(a, b) {
    return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
  }

  // Güvenli konum: oyun alanı içinde rastgele; joystick + HUD + safe pad hariç.
  function pickPosition() {
    var canvas = document.getElementById('game');
    var area = viewportRect(canvas) || { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight };
    var half = SIZE / 2;

    var excludes = [];
    var j = viewportRect(document.getElementById('joystick'));
    if (j) excludes.push(padRect(j, SAFE_PAD));
    var hud = viewportRect(document.getElementById('hud'));
    if (hud) excludes.push(padRect(hud, SAFE_PAD));
    var result = viewportRect(document.getElementById('resultLabel'));
    if (result) excludes.push(padRect(result, SAFE_PAD));

    // katman orijini (fx-layer inset:0 == viewport); çıktı buna göre
    var originX = area.left, originY = area.top;
    var minX = area.left + SAFE_PAD + half, maxX = area.right - SAFE_PAD - half;
    var minY = area.top + SAFE_PAD + half, maxY = area.bottom - SAFE_PAD - half;

    if (maxX <= minX || maxY <= minY) {
      return { left: area.left + area.width / 2 - half - originX, top: area.top + area.height / 2 - half - originY };
    }

    for (var t = 0; t < POS_TRIES; t++) {
      var cx = minX + Math.random() * (maxX - minX);
      var cy = minY + Math.random() * (maxY - minY);
      var box = { left: cx - half, top: cy - half, right: cx + half, bottom: cy + half };
      var ok = true;
      for (var i = 0; i < excludes.length; i++) { if (overlaps(box, excludes[i])) { ok = false; break; } }
      if (ok) return { left: cx - half - originX, top: cy - half - originY };
    }
    // güvenli fallback: orta üst bölge (joystick/HUD dışı)
    return { left: (minX + maxX) / 2 - half - originX, top: minY - originY };
  }

  function spawn(opts) {
    var lyr = ensureLayer();
    if (!lyr) return null;
    opts = opts || {};
    if (lyr.children.length >= MAX_FX) return null;   // çok fazla efekt engeli

    var src = opts.src;
    if (!src) {
      var list = (opts.pool && opts.pool.length) ? opts.pool : pool;
      src = FX_PATH + list[Math.floor(Math.random() * list.length)];
    }

    var img = document.createElement('img');
    img.className = 'fx-img';
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.src = encodeAssetSrc(src);

    var dur = (opts.duration != null) ? opts.duration : (FX_MIN + Math.random() * (FX_MAX - FX_MIN));
    img.style.animationDuration = dur.toFixed(3) + 's';

    var pos = opts.position || pickPosition();
    img.style.left = pos.left + 'px';
    img.style.top = pos.top + 'px';

    lyr.appendChild(img);
    setTimeout(function () { if (img.parentNode) img.parentNode.removeChild(img); }, Math.ceil(dur * 1000) + 60);
    return img;
  }

  function clear() {
    var lyr = ensureLayer();
    if (!lyr) return;
    while (lyr.firstChild) lyr.removeChild(lyr.firstChild);
  }

  // --- kolay düzenleme / kullanıcı özel görseli için API ---
  function setPool(list) { if (list && list.length) pool = list.slice(); }
  function addImage(src) { if (src) pool.push(src); }
  function getPool() { return pool.slice(); }
  function setAssetPath(p) { FX_PATH = p; }
  function setMaxConcurrent(n) { MAX_FX = Math.max(1, n | 0); }
  function setSize(px) { SIZE = px; }

  window.CubeFx = {
    spawn: spawn, clear: clear,
    setPool: setPool, addImage: addImage, getPool: getPool,
    setAssetPath: setAssetPath, setMaxConcurrent: setMaxConcurrent, setSize: setSize, MEME_FILES: MEME_FILES,
    FX_MIN: FX_MIN, FX_MAX: FX_MAX
  };
})();
