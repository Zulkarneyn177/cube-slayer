(() => {
  'use strict';

  // ---- DOM ----
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const hud = document.getElementById('hud');
  const hpEl = document.getElementById('hp');
  const timerEl = document.getElementById('timer');
  const overlay = document.getElementById('overlay');
  const titleEl = document.getElementById('title');
  const messageEl = document.getElementById('message');
  const actionBtn = document.getElementById('actionBtn');
  const winArt = document.getElementById('winArt');
  const joystickEl = document.getElementById('joystick');
  const joystickBase = document.getElementById('joystickBase');
  const joystickKnob = document.getElementById('joystickKnob');
  // (fx katmanı ayrı CubeFx modülünde; #fxLayer CubeFx tarafından yönetilir)

  // ---- Sabitler ----
  const GAME_TIME = 90;          // 1.5 dakika (90 sn)
  const FINAL_TIME = 10;         // son bölüm uzunluğu (sn)
  const MAX_HP = 450;
  const PLAYER_SIZE = 18;
  const BULLET_R = 5;
  const BULLET_DMG = 5;
  const HIT_COOLDOWN = 0.6;      // vuruş sonrası kısa dokunulmazlık (sn)
  const PLAYER_SPEED = 300;      // düşürülmüş; mermilerden kaçılabilir; normalize + clamp korunur
  const DEADZONE = 0.18;        // joystick ölü bölge
  const JOYSTICK_KNOB_R = 28;   // knob yarıçapı (CSS ile uyumlu)

  // Yeşil saldırı uyarısı.
  const TELEGRAPH_TIME = 0.5;   // uyarı süresi (sn); bitmeden saldırı hasar vermez
  const TELEGRAPH_GREEN = '#00ff66';
  const TRAJ_LEN = 28;          // kısa ince rota göstergesi uzunluğu (px)

  // Absürt görsel efektler bağımsız CubeFx modülünde (fx.js); mevcut yerel SVG korunur.

  // Yerel arka plan müziği (M4A; harici internet/CDN yok).
  const MUSIC_FILE = 'music.m4a';     // kullanıcının bu adla koyması gereken dosya
  const MUSIC_SRC = encodeAssetPath('assets/' + MUSIC_FILE);

  // ---- Canvas ölçekleme ----
  let W = 0, H = 0, DPR = 1;

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.floor(W * DPR);
    canvas.height = Math.floor(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    _vignette = null;            // resize'da yeniden oluştur
    clampPlayer();
  }

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 100));

  // ---- Durum ----
  let state = 'menu'; // 'menu' | 'playing' | 'win' | 'lose'
  let elapsed = 0;
  let last = 0;
  let hp = MAX_HP;

  const player = { x: 0, y: 0, size: PLAYER_SIZE, hitCd: 0 };
  let bullets = [];

  let spawnAcc = 0;
  let pending = [];           // telegraphed attacks waiting to fire
  let bulletImage = null;     // yerel mermi görseli (assets/bullet.png)
  let _vignette = null;       // cached vignette gradient
  let cubeSlayerImg = null;   // big Cube Slayer random meme image
  // Ölümde otomatik yeniden başlatma (sadece KAYBETTİN; kazanma değişmez; müzik dokunulmaz; no double loop).
  const AUTO_RESTART_DELAY_MS = 2000;
  let autoRestartTimer = null;
  function clearAutoRestart() { if (autoRestartTimer !== null) { clearTimeout(autoRestartTimer); autoRestartTimer = null; } }
  let lastPattern = -1;

  // Joystick durumu (çoklu dokunmada tek parmak kontrol eder).
  let moveX = 0;                // -1..1 analog çıktı
  let moveY = 0;                // -1..1 analog çıktı
  let joyPointerId = null;      // aktif parmak; diğer dokunuşlar yok sayılır

  // ---- Yardımcılar ----
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  // Yol segmentlerini güvenli kodla (boşluk/özel karakter); '/' korunur, `'` da kodlanır.
  function encodeAssetPath(p) {
    return p.split('/').map((seg) => encodeURIComponent(seg).replace(/'/g, '%27')).join('/');
  }

  function clampPlayer() {
    const h = player.size * 0.5;
    player.x = clamp(player.x, h, Math.max(h, W - h));
    player.y = clamp(player.y, h, Math.max(h, H - h));
  }

const BULLET_SPEED_FACTOR = 0.64;  // re-eval: mevcut x0.8 tabanından ~%20 daha yavaş (x0.8->x0.64); tek nokta; geometri/çarpışma korunur; donma kaynağı değil, hız

  function spawnBullet(x, y, vx, vy, opts) {
    opts = opts || {};
    vx *= BULLET_SPEED_FACTOR; vy *= BULLET_SPEED_FACTOR;   // her saldırı türü; sadece hız, konum/yön değil
    const speed = Math.hypot(vx, vy) || 1;
    bullets.push({
      x: x, y: y, vx: vx, vy: vy,
      r: opts.r || BULLET_R,
      dmg: opts.dmg == null ? BULLET_DMG : opts.dmg,
      move: opts.move || 'straight',
      age: 0, speed: speed,
      dirX: vx / speed, dirY: vy / speed,
      baseX: x, baseY: y,
      accel: opts.accel || 0, angVel: opts.angVel || 0,
      amp: opts.amp || 0, freq: opts.freq || 0, phase: opts.phase || 0,
      homing: opts.homing || 0
    });
  }

  function bulletSpeed(k, finalPhase) {
    return 120 + 90 * k + (finalPhase ? 45 : 0);
  }

  // ---- Saldırı desenleri (düşman AI yok; rastgele + zorluk artışı + son bölüm) ----
  // ≥10 farklı desen: yön, hız, yayılım, mermi sayısı, hareket biçimi farklı; oyuncu konumuna duyarlı.
  // Mevcut 5 desen korunup geliştirildi; 5 yeni eklendi. Her saldırı TELEGRAPH_TIME sonra gelir.
  const ATTACK_PATTERNS = [
    'edge-aimed',      // korunan+geliştirilen
    'rain',            // korunan+geliştirilen
    'side-wall',       // korunan+geliştirilen
    'ring',            // korunan+geliştirilen
    'spiral',          // korunan+geliştirilen
    'cross',           // YENİ: köşelerden çapraz X
    'pincer',          // YENİ: sol+sağ kıskaç
    'wall-gap',        // YENİ: boşluklu duvar
    'aimed-burst',     // YENİ: oyuncuya fan nişan
    'curve-stream',    // YENİ: dalgalı/hareketli akış
    'accel-ring'       // YENİ: ivmelenen halka
  ];
  const EDGE_M = 24;

  function rand(a, b) { return a + Math.random() * (b - a); }

  function edgePoint(W, H, m) {
    const side = Math.floor(Math.random() * 4);
    if (side === 0) return { x: rand(0, W), y: -m };
    if (side === 1) return { x: W + m, y: rand(0, H) };
    if (side === 2) return { x: rand(0, W), y: H + m };
    return { x: -m, y: rand(0, H) };
  }

  function toward(sx, sy, tx, ty, speed) {
    const dx = tx - sx, dy = ty - sy, len = Math.hypot(dx, dy) || 1;
    return { vx: (dx / len) * speed, vy: (dy / len) * speed, dx: dx / len, dy: dy / len };
  }

  function pickPattern() {
    let idx = Math.floor(Math.random() * ATTACK_PATTERNS.length);
    if (ATTACK_PATTERNS.length > 1 && idx === lastPattern) idx = (idx + 1) % ATTACK_PATTERNS.length;
    lastPattern = idx;
    return ATTACK_PATTERNS[idx];
  }

  function scheduleAttack(finalPhase) {
    const k = clamp(elapsed / GAME_TIME, 0, 1);
    const name = pickPattern();
    const desc = buildAttack(name, k, finalPhase);
    pending.push({ startAt: elapsed, fireAt: elapsed + TELEGRAPH_TIME, desc: desc });
  }

  // Saldırı tanımını ÖNCE üret; telegraph + gerçek saldırı AYNI veriyi kullanır (tutarlı).
  function buildAttack(name, k, finalPhase) {
    const speed = bulletSpeed(k, finalPhase);
    const cx = W / 2, cy = H / 2, m = EDGE_M;
    const px = player.x, py = player.y;
    const bullets = [];
    const tele = { name: name, type: 'dot', points: [], lines: [], circles: [] };
    const extra = Math.floor(k * 4) + (finalPhase ? 1 : 0);
    const n = Math.max(1, 3 + extra);

    switch (name) {
      case 'edge-aimed': {
        const p = edgePoint(W, H, m);
        const count = 1 + (finalPhase ? 1 : 0) + (k > 0.5 ? 1 : 0);
        const t = toward(p.x, p.y, px, py, speed);
        const spread = 0.12;
        for (let i = 0; i < count; i++) {
          const ang = Math.atan2(t.dy, t.dx) + (i - (count - 1) / 2) * spread;
          bullets.push({ x: p.x, y: p.y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, move: 'straight' });
        }
        tele.type = 'aimed'; tele.points.push({ x: p.x, y: p.y }); tele.lines.push({ x1: p.x, y1: p.y, x2: px, y2: py });
        break;
      }
      case 'rain': {
        const count = n;
        for (let i = 0; i < count; i++) {
          const x = rand(0, W);
          const drift = rand(-40, 40);
          bullets.push({ x: x, y: -m, vx: drift, vy: speed, move: 'straight' });
          tele.points.push({ x: x, y: 0, dir: 'down' });
        }
        tele.type = 'rain';
        break;
      }
      case 'side-wall': {
        const fromLeft = Math.random() < 0.5;
        const x = fromLeft ? -m : W + m;
        const count = n;
        for (let i = 0; i < count; i++) {
          const y = rand(0, H);
          bullets.push({ x: x, y: y, vx: (fromLeft ? 1 : -1) * speed, vy: rand(-30, 30), move: 'straight' });
          tele.points.push({ x: fromLeft ? 0 : W, y: y, dir: fromLeft ? 'right' : 'left' });
        }
        tele.type = 'wall'; tele.fromLeft = fromLeft;
        break;
      }
      case 'ring': {
        const count = 10 + extra * 2;
        const offset = Math.random() * Math.PI * 2;
        for (let i = 0; i < count; i++) {
          const a = offset + (i / count) * Math.PI * 2;
          bullets.push({ x: cx, y: cy, vx: Math.cos(a) * speed * 0.8, vy: Math.sin(a) * speed * 0.8, move: 'straight' });
        }
        tele.type = 'ring'; tele.circles.push({ x: cx, y: cy, r: 26 });
        break;
      }
      case 'spiral': {
        const a = Math.random() * Math.PI * 2;
        const rad = Math.max(W, H) * 0.6;
        const sx = cx + Math.cos(a) * rad, sy = cy + Math.sin(a) * rad;
        const t = toward(sx, sy, cx, cy, speed);
        bullets.push({ x: sx, y: sy, vx: t.vx, vy: t.vy, move: 'spin', angVel: (Math.random() < 0.5 ? 1 : -1) * 1.4 });
        tele.type = 'aimed'; tele.points.push({ x: sx, y: sy }); tele.lines.push({ x1: sx, y1: sy, x2: cx, y2: cy });
        break;
      }
      case 'cross': {
        const corners = [[-m, -m], [W + m, -m], [-m, H + m], [W + m, H + m]];
        const off = 0;
        for (let i = 0; i < corners.length; i++) {
          const sx = corners[i][0], sy = corners[i][1];
          const t = toward(sx, sy, cx + off, cy + off, speed * 0.95);
          bullets.push({ x: sx, y: sy, vx: t.vx, vy: t.vy, move: 'straight' });
          tele.points.push({ x: sx, y: sy }); tele.lines.push({ x1: sx, y1: sy, x2: cx, y2: cy });
        }
        tele.type = 'cross';
        break;
      }
      case 'pincer': {
        const y = py;
        const speedP = speed;
        bullets.push({ x: -m, y: y, vx: speedP, vy: 0, move: 'straight' });
        bullets.push({ x: W + m, y: y, vx: -speedP, vy: 0, move: 'straight' });
        tele.type = 'pincer';
        tele.lines.push({ x1: 0, y1: y, x2: W, y2: y });
        break;
      }
      case 'wall-gap': {
        const fromLeft = Math.random() < 0.5;
        const x = fromLeft ? -m : W + m;
        const count = n + 2;
        const gap = Math.floor(Math.random() * count);
        const gapHalf = 28;
        const gy = py;
        for (let i = 0; i < count; i++) {
          const y = (i + 0.5) / count * H;
          if (Math.abs(y - gy) < gapHalf) continue;   // dodgeable gap
          bullets.push({ x: x, y: y, vx: (fromLeft ? 1 : -1) * speed, vy: 0, move: 'straight' });
          tele.points.push({ x: fromLeft ? 0 : W, y: y, dir: fromLeft ? 'right' : 'left' });
        }
        tele.type = 'wall'; tele.fromLeft = fromLeft; tele.gap = { y: gy, h: gapHalf };
        break;
      }
      case 'aimed-burst': {
        const p = edgePoint(W, H, m);
        const count = 3 + extra;
        const base = Math.atan2(py - p.y, px - p.x);
        const spread = 0.5;
        for (let i = 0; i < count; i++) {
          const ang = base + (i - (count - 1) / 2) / Math.max(1, count - 1) * spread;
          bullets.push({ x: p.x, y: p.y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed, move: 'straight' });
          tele.lines.push({ x1: p.x, y1: p.y, x2: p.x + Math.cos(ang) * 60, y2: p.y + Math.sin(ang) * 60 });
        }
        tele.type = 'fan'; tele.points.push({ x: p.x, y: p.y }); tele.lines.push({ x1: p.x, y1: p.y, x2: px, y2: py });
        break;
      }
      case 'curve-stream': {
        const fromLeft = Math.random() < 0.5;
        const x = fromLeft ? -m : W + m;
        const y = py;
        const count = 4 + extra;
        for (let i = 0; i < count; i++) {
          bullets.push({ x: x, y: y, vx: (fromLeft ? 1 : -1) * speed, vy: 0, move: 'wave', amp: rand(14, 30), freq: rand(4, 8), phase: i * 0.7 });
        }
        tele.type = 'wall'; tele.fromLeft = fromLeft; tele.points.push({ x: fromLeft ? 0 : W, y: y, dir: fromLeft ? 'right' : 'left' });
        break;
      }
      case 'accel-ring': {
        const count = 10 + extra * 2;
        const offset = Math.random() * Math.PI * 2;
        for (let i = 0; i < count; i++) {
          const a = offset + (i / count) * Math.PI * 2;
          bullets.push({ x: cx, y: cy, vx: Math.cos(a) * speed * 0.5, vy: Math.sin(a) * speed * 0.5, move: 'accel', accel: 1.2 });
        }
        tele.type = 'ring'; tele.circles.push({ x: cx, y: cy, r: 22 });
        break;
      }
      default: { /* fallback: straight edge */ const p = edgePoint(W, H, m); const t = toward(p.x, p.y, px, py, speed);
        bullets.push({ x: p.x, y: p.y, vx: t.vx, vy: t.vy, move: 'straight' }); tele.type = 'dot'; tele.points.push({ x: p.x, y: p.y }); }
    }

    // Son 10 saniye (Cube Slayer) ekstra yoğunluk — korunuyor; uyarı yine önce.
    if (finalPhase) {
      const x = rand(0, W);
      bullets.push({ x: x, y: -m, vx: 0, vy: speed * 1.1, move: 'straight' });
      tele.points.push({ x: x, y: 0, dir: 'down' });
    }

    return { name: name, bullets: bullets, telegraph: tele };
  }

  // Tanımı gerçek mermileri oluşturur (telegraph bittikten sonra).
  function spawnDesc(desc) {
    for (const b of desc.bullets) {
      spawnBullet(b.x, b.y, b.vx, b.vy, { move: b.move, accel: b.accel, angVel: b.angVel, amp: b.amp, freq: b.freq, phase: b.phase, homing: b.homing, r: b.r, dmg: b.dmg });
    }
  }

  function spawnInterval(k, finalPhase) {
    let base = 0.5 - 0.3 * k;
    if (finalPhase) base -= 0.1;
    return Math.max(0.16, base);
  }

  // ---- Çarpışma (mermi daire + kalp kare yaklaşımı) ----
  function bulletHitsPlayer(b) {
    const half = player.size * 0.5;
    const nx = clamp(b.x, player.x - half, player.x + half);
    const ny = clamp(b.y, player.y - half, player.y + half);
    const dx = b.x - nx, dy = b.y - ny;
    return (dx * dx + dy * dy) <= b.r * b.r;
  }

  // ---- Absürt hasar efektleri (bağımsız CubeFx; yerel SVG; kolay düzenleme) ----
  function showDamageFx() { if (window.CubeFx) window.CubeFx.spawn(); }
  function clearDamageFx() { if (window.CubeFx) window.CubeFx.clear(); }

  // ---- Yerel arka plan müziği ----
  let music = null;
  let musicWanted = false;
  let musicPending = false;

  function ensureMusic() {
    if (music) return music;
    music = new Audio();
    music.src = MUSIC_SRC;                 // yerel göreli yol; güvenli kodlama
    music.loop = true;                     // sürekli tekrar
    music.preload = 'auto';
    return music;
  }

  async function startMusic() {
    musicWanted = true;                    // yeniden başlatmada kasıtlı sıfırlanmaz
    const a = ensureMusic();
    if (!a.paused || musicPending) return; // zaten çalıyorsa dokunma; sıfırlama yok
    musicPending = true;
    try {
      await a.play();                      // kullanıcı etkileşimiyle
    } catch (_) {
      // Tarayıcı otomatik ses oynatmayı engellerse hata verme; sonraki kullanıcı etkileşiminde tekrar dene.
    } finally {
      musicPending = false;
    }
  }

  function retryMusic() { if (musicWanted) startMusic(); }

  // Otomatik oynatma engeli: sonraki kullanıcı etkileşiminde tekrar dene (sonsuz döngü yok).
  document.addEventListener('pointerdown', retryMusic, { passive: true });
  document.addEventListener('touchstart', retryMusic, { passive: true });
  document.addEventListener('keydown', retryMusic);

  // ---- Oyun akışı ----
  function startGame() {
    clearAutoRestart();          // eski timer temizlenir; çift yeniden başlatma olmaz
    state = 'playing';
    elapsed = 0;
    hp = MAX_HP;
    bullets = [];
    spawnAcc = 0;
    pending = [];
    lastPattern = -1;
    resetJoystick();
    clearDamageFx();
    player.size = PLAYER_SIZE;
    player.hitCd = 0;
    player.x = W / 2;
    player.y = H / 2;
    last = 0;

    overlay.classList.add('hidden');
    hud.classList.remove('hidden');
    joystickEl.classList.remove('hidden');
    if (winArt) { winArt.classList.add('hidden'); }
    titleEl.classList.remove('win-title');
    pickCubeSlayerImage();                      // her oyun başında yeniden rastgele
    actionBtn.textContent = 'YENİDEN BAŞLA';
    updateHud(GAME_TIME);
  }

  function endGame(win) {
    if (state !== 'playing') return;
    state = win ? 'win' : 'lose';
    resetJoystick();
    clearDamageFx();
    joystickEl.classList.add('hidden');
    bullets = [];                 // mermiler temizlenir
    pending = [];                 // bekleyen saldırılar temizlenir
    hud.classList.add('hidden');
    overlay.classList.remove('hidden');
    titleEl.textContent = win ? 'KAZANDIN!' : 'KAYBETTİN';
    titleEl.classList.toggle('win-title', win);
    if (winArt) { winArt.classList.toggle('hidden', !win); }
    messageEl.textContent = win
      ? 'Cube Slayer’dan 90 saniye hayatta kaldın.'
      : 'Canın bitti. Tekrar dene.';
    actionBtn.textContent = 'YENİDEN BAŞLA';
    clearAutoRestart();
    // SADECE ölümde ~2sn sonra otomatik yeniden başla. Kazanma korunur. Müzik durmaz/sıfırlanmaz.
    if (!win) {
      autoRestartTimer = setTimeout(function () {
        autoRestartTimer = null;
        if (state === 'lose') startGame();   // otomatik restart; müziğe dokunmaz; mevcut tek rAF loop korunur
      }, AUTO_RESTART_DELAY_MS);
    }
  }

  actionBtn.addEventListener('click', () => { startGame(); startMusic(); });

  // ---- Sanal analog joystick (Android Chrome dokunmatik öncelikli) ----
  // Doğrudan küp sürükleme kaldırıldı; oyuncu hareketi yalnızca joystick'ten.
  function setKnob(dx, dy) {
    joystickKnob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
  }

  function resetJoystick() {
    joyPointerId = null;
    moveX = 0;
    moveY = 0;
    setKnob(0, 0);
  }

  function updateJoystick(clientX, clientY) {
    const rect = joystickBase.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const baseR = Math.min(rect.width, rect.height) / 2;
    const maxOff = Math.max(1, baseR - JOYSTICK_KNOB_R);

    const dx = clientX - cx;
    const dy = clientY - cy;
    const dist = Math.hypot(dx, dy);

    // Knob taban içinde sınırlı hareket eder.
    const clamped = Math.min(dist, maxOff);
    const ang = Math.atan2(dy, dx);
    const kx = dist > 0 ? Math.cos(ang) * clamped : 0;
    const ky = dist > 0 ? Math.sin(ang) * clamped : 0;
    setKnob(kx, ky);

    // Analog çıktı -1..1 + deadzone (iç bölge sıfır, kenara doğru yeniden ölçeklenir).
    const strength = clamp(clamped / maxOff, 0, 1);
    let outX = 0, outY = 0;
    if (dist > 0 && strength >= DEADZONE) {
      const s = (strength - DEADZONE) / (1 - DEADZONE);
      const len = clamp(s, 0, 1);
      outX = (dx / dist) * len;
      outY = (dy / dist) * len;
    }
    moveX = outX;
    moveY = outY;
  }

  joystickBase.addEventListener('pointerdown', (e) => {
    if (state !== 'playing') return;
    // Çoklu dokunmada tek parmak kontrol eder; diğer dokunuşlar yok sayılır.
    if (joyPointerId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    joyPointerId = e.pointerId;
    try { joystickBase.setPointerCapture(e.pointerId); } catch (_) {}
    updateJoystick(e.clientX, e.clientY);
  });

  joystickBase.addEventListener('pointermove', (e) => {
    if (joyPointerId === null || e.pointerId !== joyPointerId) return;
    e.preventDefault();
    updateJoystick(e.clientX, e.clientY);
  });

  function endJoystick(e) {
    // Sadece aktif parmak sıfırlar; başka dokunuşlar kontrolü bozamaz.
    if (joyPointerId === null || e.pointerId !== joyPointerId) return;
    try { joystickBase.releasePointerCapture(e.pointerId); } catch (_) {}
    resetJoystick();
  }
  joystickBase.addEventListener('pointerup', endJoystick);
  joystickBase.addEventListener('pointercancel', endJoystick);
  joystickBase.addEventListener('lostpointercapture', () => { if (joyPointerId !== null) resetJoystick(); });

  // Sayfa kaydırma / çift dokunma yakınlaştırmayı engelle (dokunmatik).
  canvas.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  canvas.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
  document.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- Güncelleme ----
  function update(dt) {
    if (state !== 'playing') return;

    elapsed += dt;
    if (elapsed >= GAME_TIME) { elapsed = GAME_TIME; endGame(true); return; }

    const k = clamp(elapsed / GAME_TIME, 0, 1);
    const finalPhase = elapsed >= GAME_TIME - FINAL_TIME;

    // Joystick ile analog oyuncu hareketi; NORMALIZE; yatay/dikey/çapraz eşit hız; arena dışına çıkılamaz.
    if (moveX !== 0 || moveY !== 0) {
      let mx = moveX, my = moveY;
      const mag = Math.hypot(mx, my);
      if (mag > 0) {
        const scale = Math.min(1, mag) / mag;   // büyüklüğü 1'e kenetle, yön korunur, çapraz normalize
        player.x += mx * scale * PLAYER_SPEED * dt;
        player.y += my * scale * PLAYER_SPEED * dt;
        clampPlayer();
      }
    }

    // Saldırı üretimi -> yeşil uyarı (TELEGRAPH_TIME) -> sonra saldırı. Zorluk zamanla artar.
    spawnAcc += dt;
    const interval = spawnInterval(k, finalPhase);
    while (spawnAcc >= interval) {
      spawnAcc -= interval;
      scheduleAttack(finalPhase);
    }
    // telegraphed attacks fire after warning; uyarı bitmeden hasar yok
    for (let i = pending.length - 1; i >= 0; i--) {
      if (elapsed >= pending[i].fireAt) { spawnDesc(pending[i].desc); pending.splice(i, 1); }
    }

    // Mermi hareketi (straight/accel/spin/wave/homing) + çarpışma + ekran dışı temizlik
    for (let i = bullets.length - 1; i >= 0; i--) {
      const b = bullets[i];
      b.age += dt;

      if (b.move === 'wave') {
        b.baseX += b.dirX * b.speed * dt;
        b.baseY += b.dirY * b.speed * dt;
        const off = Math.sin(b.age * b.freq + b.phase) * b.amp;
        b.x = b.baseX + (-b.dirY) * off;
        b.y = b.baseY + (b.dirX) * off;
      } else {
        let factor = 1;
        if (b.move === 'accel') { factor = 1 + b.accel * b.age; if (factor < 0) factor = 0; }
        if (b.move === 'spin') {
          const rot = b.angVel * dt;
          const nvx = b.vx * Math.cos(rot) - b.vy * Math.sin(rot);
          const nvy = b.vx * Math.sin(rot) + b.vy * Math.cos(rot);
          b.vx = nvx; b.vy = nvy;
        }
        if (b.move === 'homing') {
          const hx = player.x - b.x, hy = player.y - b.y, hl = Math.hypot(hx, hy) || 1;
          const cur = Math.hypot(b.vx, b.vy) || 1, steer = b.homing * dt;
          b.vx += (hx / hl * cur - b.vx) * steer;
          b.vy += (hy / hl * cur - b.vy) * steer;
        }
        b.x += b.vx * factor * dt;
        b.y += b.vy * factor * dt;
      }

      if (b.x < -64 || b.x > W + 64 || b.y < -64 || b.y > H + 64) {
        bullets.splice(i, 1);
        continue;
      }

      if (player.hitCd <= 0 && bulletHitsPlayer(b)) {
        player.hitCd = HIT_COOLDOWN;
        hp -= b.dmg;
        bullets.splice(i, 1);
        showDamageFx();                                  // komik hasar tepkisi
        if (hp <= 0) { hp = 0; endGame(false); return; }
      }
    }

    if (player.hitCd > 0) player.hitCd -= dt;

    updateHud(GAME_TIME - elapsed);
  }

  function updateHud(remaining) {
    hpEl.textContent = 'HP ' + Math.max(0, Math.round(hp));
    timerEl.textContent = Math.max(0, remaining).toFixed(1);
  }

  // ---- Çizim ----
  function drawNeonRect(x, y, size, color, glow) {
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = glow;
    ctx.fillStyle = color;
    ctx.fillRect(x - size / 2, y - size / 2, size, size);
    ctx.shadowBlur = 0;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.strokeRect(x - size / 2, y - size / 2, size, size);
    ctx.restore();
  }


  // Yeşil uyarı çizimi; pending saldırıların kendi tanımından.
  function renderTelegraphs() {
    if (state !== 'playing' || pending.length === 0) return;
    // Yanıp sönme KALDIRILDI: sabit, kolay fark edilir yeşil uyarı. TELEGRAPH_TIME=0.5 korunur; uyarı bitmeden hasar yok.
    ctx.save();
    ctx.shadowColor = TELEGRAPH_GREEN;
    ctx.shadowBlur = 12;
    ctx.strokeStyle = TELEGRAPH_GREEN;
    ctx.fillStyle = TELEGRAPH_GREEN;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.9;

    for (const p of pending) {
      const t = p.desc.telegraph;
      // ---- (3) gerçek mermi yönünü önceden gösteren kısa ince rota/iz; mermi çıktıktan sonra kaybolur ----
      if (p.desc.bullets) {
        ctx.lineWidth = 1; ctx.globalAlpha = 0.55;      // kısa, ince, belirgin; ekranı doldurmaz
        for (const b of p.desc.bullets) {
          const sp = Math.hypot(b.vx, b.vy) || 1;
          const ang = Math.atan2(b.vy, b.vx);            // gerçek mermi yönü
          const len = TRAJ_LEN;
          ctx.beginPath();
          ctx.moveTo(b.x, b.y);
          ctx.lineTo(b.x + Math.cos(ang) * len, b.y + Math.sin(ang) * len);
          ctx.stroke();
        }
        ctx.lineWidth = 2; ctx.globalAlpha = 0.9;
      }

      if (t) {
        // (4) UYARI işareti + net konum/yön
        for (const pt of t.points) { ctx.beginPath(); ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2); ctx.fill(); }
        for (const ln of t.lines) { ctx.beginPath(); ctx.moveTo(ln.x1, ln.y1); ctx.lineTo(ln.x2, ln.y2); ctx.stroke(); }
        for (const c of t.circles) { ctx.beginPath(); ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2); ctx.stroke(); }

        if (t.type === 'wall') {
          const x = t.fromLeft ? 2 : W - 2;
          ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
        } else if (t.type === 'pincer') {
          ctx.beginPath(); ctx.moveTo(2, H / 2); ctx.lineTo(W - 2, H / 2); ctx.stroke();
        }

        // 'UYARI' yazısı
        ctx.font = 'bold 11px sans-serif';
        const anchor = t.points[0] || (t.lines[0] ? { x: t.lines[0].x1, y: t.lines[0].y1 } : (t.circles[0] ? { x: t.circles[0].x, y: t.circles[0].y } : { x: W / 2, y: 24 }));
        const lx = clamp(anchor.x, 4, W - 44), ly = clamp(anchor.y - 10, 14, H - 4);
        ctx.fillText('UYARI', lx, ly);
      }
    }
    ctx.restore();
  }


  // Büyük Cube Slayer: meme_01..08 arası rastgele; her oyun başında yeniden seçilir; bullet.png ASLA; görsel yoksa fallback.
  const CUBE_SLAYER_FALLBACK = ['meme_01.png','meme_02.png','meme_03.png','meme_04.png','meme_05.png','meme_06.png','meme_07.png','meme_08.png'];
  function pickCubeSlayerImage() {
    var list = (window.CubeFx && window.CubeFx.MEME_FILES && window.CubeFx.MEME_FILES.length) ? window.CubeFx.MEME_FILES : CUBE_SLAYER_FALLBACK;
    var name = list[Math.floor(Math.random() * list.length)];
    var img = new Image();
    img.src = 'assets/' + name;                 // yerel; göreli; meme pool ile aynı 8
    cubeSlayerImg = img;
  }

  function render() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, W, H);

    // hafif kırmızı vignette — gradyan CACHE; her karede createRadialGradient YOK (per-frame yük kaldırıldı)
    if (!_vignette) {
      _vignette = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.max(W, H) * 0.7);
      _vignette.addColorStop(0, 'rgba(0,0,0,0)');
      _vignette.addColorStop(1, 'rgba(60,0,12,0.45)');
    }
    ctx.fillStyle = _vignette;
    ctx.fillRect(0, 0, W, H);

    if (state === 'menu') return;

    // Son 10 sn: büyük Cube Slayer — kup içinde rastgele meme (meme_01..08); konum/hareket/çarpışma DEĞİŞMEZ; görsel yoksa fallback.
    const finalPhase = state === 'playing' && elapsed >= GAME_TIME - FINAL_TIME;
    if (finalPhase || state === 'win') {
      const pulse = 1 + 0.04 * Math.sin(elapsed * 6);
      const big = Math.min(W, H) * 0.30 * pulse;
      const bx = W / 2 - big / 2, by = H / 2 - big / 2;
      ctx.save();
      ctx.globalAlpha = 0.85;
      const ready = cubeSlayerImg && cubeSlayerImg.complete && cubeSlayerImg.naturalWidth > 0;
      if (ready) {
        // küp kenarlığı (neon) + içinde orantı korunarak ölçeklenmiş görsel
        ctx.shadowColor = '#ff0033'; ctx.shadowBlur = 20;
        ctx.strokeStyle = '#ff3355'; ctx.lineWidth = 2;
        ctx.strokeRect(bx, by, big, big);
        ctx.shadowBlur = 0;
        const iw = cubeSlayerImg.naturalWidth, ih = cubeSlayerImg.naturalHeight;
        const pad = big * 0.08;
        const sc = Math.min((big - 2 * pad) / iw, (big - 2 * pad) / ih);   // oran bozulmaz
        const dw = iw * sc, dh = ih * sc;
        ctx.drawImage(cubeSlayerImg, W / 2 - dw / 2, H / 2 - dh / 2, dw, dh);
      } else {
        drawNeonRect(W / 2, H / 2, big, '#ff0033', 26);   // görsel yoksa mevcut büyük küp
      }
      ctx.restore();
    }

    // Yeşil saldırı uyarısı (telegraph): saldırıdan TELEGRAPH_TIME önce; blink; konum/yön tutarlı.
    renderTelegraphs();

    // Mermiler — yerel mermi görseli (assets/bullet.png); movement/çarpışma/hasar DEĞİŞMEZ.
    // Yön = hareket vektörü; boyut = mevcut mermi yarıçapı (2r). Görsel yoksa eski kırmızı daire fallback.
    ctx.save();
    ctx.shadowColor = '#ff0033';
    ctx.shadowBlur = 8;
    const bulletReady = bulletImage && bulletImage.complete && bulletImage.naturalWidth > 0;
    for (const b of bullets) {
      if (bulletReady) {
        const d = b.r * 2;
        const ang = Math.atan2(b.vy, b.vx);   // mermi yönü hareketle uyumlu
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(ang);
        ctx.drawImage(bulletImage, -b.r, -b.r, d, d);
        ctx.restore();
      } else {
        ctx.fillStyle = '#ff2244';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // Oyuncu: küçük küp (vuruş sonrası kısa parıltı); siyah zeminde net + kırmızı/beyaz kontur; mermilerle karışmaz.
    const playerColor = (player.hitCd > 0 && Math.floor(elapsed * 20) % 2 === 0) ? '#ffffff' : '#ff3355';
    drawPlayer(player.x, player.y, player.size, playerColor);
  }

  // Oyuncu küpü: şekil/konum aynı; hafif kırmızı+beyaz kontur + kontrollü parlama; mermi katmanından ayrı.
  function drawPlayer(x, y, size, color) {
    const half = size / 2;
    ctx.save();
    // kontrollü parlama (hafif)
    ctx.shadowColor = '#ff3355'; ctx.shadowBlur = 14;
    ctx.fillStyle = color;
    ctx.fillRect(x - half, y - half, size, size);
    ctx.shadowBlur = 0;
    // dış kırmızı kontur
    ctx.lineWidth = 2; ctx.strokeStyle = '#ff3355';
    ctx.strokeRect(x - half, y - half, size, size);
    // iç beyaz kontur
    ctx.lineWidth = 1; ctx.strokeStyle = '#ffffff';
    ctx.strokeRect(x - half + 1.5, y - half + 1.5, size - 3, size - 3);
    ctx.restore();
  }

  function loop(now) {
    if (!last) last = now;
    let dt = (now - last) / 1000;
    last = now;
    if (dt < 0) dt = 0;          // negatif dt yok
    if (dt > 0.05) dt = 0.05;    // büyük dt sıçraması önlenir (kesik/kesik yok); kare-hızından bağımsız

    update(dt);
    render();

    requestAnimationFrame(loop);
  }

  // ---- Başlat ----
  resize();
  player.x = W / 2;
  player.y = H / 2;
  // CubeFx: hasar efekti pool = 8 meme (yerel PNG); rastgele 1; orijinal SVG korunur diskte.
  if (window.CubeFx && window.CubeFx.MEME_FILES) window.CubeFx.setPool(window.CubeFx.MEME_FILES);
  // Mermi görseli (yerel; movement/çarpışma/hasar değişmez).
  bulletImage = new Image();
  bulletImage.src = 'assets/bullet.png';
  requestAnimationFrame(loop);
})();
