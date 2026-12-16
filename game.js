'use strict';
/* Color Collision — PewPlay original, deep-redone shell: warm paper field,
   coral wash from the top, teal from the bottom, mode panel top-left, big
   scoreboard top-centre, red fullscreen top-right (also in the menu).
   One tap swaps the two centre orbs so
   incoming balls meet their match. Coral always carries a triangle, teal a
   diamond: colour, shape, rim pattern and pitch all agree, so the game never
   relies on colour alone. All graphics and sounds are drawn/generated here. */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('color-collision:' + k); return v === null ? d : v; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('color-collision:' + k, String(v)); } catch (e) {} }
  };
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var TYPES = [
    { name: 'coral triangle', fill: '#ff6b5e', dark: '#d63c30', light: '#ffb3a7', glyph: '#fff4ec', freq: 880 },
    { name: 'teal diamond', fill: '#17b8a6', dark: '#0a8577', light: '#7fe8da', glyph: '#eafffb', freq: 587 }
  ];
  var MODES = {
    classic: { label: 'Classic', lives: 1, travel0: 1.9, travel1: 0.85, ramp: 75, time: 0 },
    hearts:  { label: 'Hearts',  lives: 3, travel0: 2.1, travel1: 1.05, ramp: 90, time: 0 },
    sprint:  { label: 'Sprint',  lives: 3, travel0: 1.8, travel1: 0.95, ramp: 55, time: 60 }
  };

  var mode = MODES[store.get('mode', 'classic')] ? store.get('mode', 'classic') : 'classic';
  var muted = store.get('muted', '0') === '1';
  var state = 'menu'; /* menu | playing | paused | dying | over */
  var score = 0, streak = 0, bestStreak = 0, lives = 1, matched = 0, swaps = 0, closeCalls = 0;
  var elapsed = 0, timeLeft = 0, topType = 0, theta = 0, thetaFrom = 0, thetaTo = 0, swapAnim = 1;
  var balls = [], particles = [], floats = [], spawnIn = 1, shake = 0, flash = 0, dyingIn = 0, frozen = false;
  var rng = Math.random, lastTickSecond = -1;

  var canvas = $('game'), ctx = canvas.getContext('2d');
  var W = 0, H = 0, DPR = 1, topSafe = 110;
  function resize() {
    var r = $('field').getBoundingClientRect();
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.max(200, r.width); H = Math.max(200, r.height);
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    /* balls enter below the scoreboard, never hidden behind the HUD */
    var sb = $('scoreboard').getBoundingClientRect();
    topSafe = Math.max(64, sb.bottom - r.top + 12);
  }
  window.addEventListener('resize', resize);

  function geom() {
    var R = Math.max(24, Math.min(64, W * 0.105, H * 0.085));
    return { cx: W / 2, cy: (topSafe + H) / 2 + 6, R: R, r: R * 0.72, off: R * 1.14 };
  }
  function travelTime() {
    var m = MODES[mode], t = Math.min(1, elapsed / m.ramp);
    return m.travel0 + (m.travel1 - m.travel0) * t;
  }
  function ballY(b, g) {
    var target = b.side === 'top' ? g.cy - g.off - g.R - g.r + 6 : g.cy + g.off + g.R + g.r - 6;
    var start = b.side === 'top' ? topSafe + g.r * 0.4 : H + g.r + 4;
    return start + (target - start) * b.p;
  }

  /* ---------- audio (all generated) ---------- */
  var AC = null;
  function audio() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
    if (AC && AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, vol, slideTo, delay) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var t0 = ac.currentTime + (delay || 0);
    var o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol || 0.16, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(ac.destination); o.start(t0); o.stop(t0 + dur + 0.05);
  }
  function sfxSwap() { tone(420, 0.14, 'sine', 0.10, 760); }
  function sfxMatch(type) { tone(TYPES[type].freq * (1 + Math.min(streak, 20) * 0.012), 0.18, 'triangle', 0.18); tone(TYPES[type].freq * 2, 0.12, 'sine', 0.06, null, 0.03); }
  function sfxBad() { tone(180, 0.35, 'sawtooth', 0.14, 70); }
  function sfxOver() { [523, 392, 311, 233].forEach(function (f, i) { tone(f, 0.3, 'triangle', 0.16, null, i * 0.16); }); }
  function sfxWin() { [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.28, 'triangle', 0.16, null, i * 0.12); }); }

  /* ---------- HUD / panels ---------- */
  function best(m) { return parseInt(store.get('best-' + m, '0'), 10) || 0; }
  function announce(msg) { $('live').textContent = msg; }
  function hint(msg, celebrate) {
    var h = $('hint');
    if (msg) h.textContent = msg;
    h.classList.toggle('celebrate', !!celebrate);
  }
  function updateHud() {
    $('stat-score').textContent = score;
    var mid = $('stat-mid');
    if (mode === 'sprint') {
      $('stat-mid-label').textContent = 'Left';
      var s = Math.max(0, Math.ceil(timeLeft));
      mid.textContent = Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
      mid.classList.toggle('urgent', s <= 10 && state === 'playing');
      mid.classList.toggle('hot', false);
    } else {
      $('stat-mid-label').textContent = 'Streak';
      mid.textContent = '×' + streak;
      mid.classList.toggle('hot', streak >= 10);
      mid.classList.toggle('urgent', false);
    }
    var hearts = '';
    for (var i = 0; i < MODES[mode].lives; i++) hearts += i < lives ? '♥' : '♡';
    $('stat-lives').textContent = hearts;
    $('stat-lives').setAttribute('aria-label', lives + (lives === 1 ? ' life' : ' lives') + ' left');
    $('stat-best').textContent = Math.max(best(mode), score);
    $('hud-mode-name').textContent = MODES[mode].label;
    $('hud-mode-sub').textContent = (mode === 'classic' ? 'One life'
      : mode === 'hearts' ? 'Three lives' : '60 seconds · three lives') +
      ' · best ' + Math.max(best(mode), score);
  }
  function updateRecord() {
    var parts = [];
    ['classic', 'hearts', 'sprint'].forEach(function (m) {
      if (best(m) > 0) parts.push(MODES[m].label + ' best ' + best(m));
    });
    $('record').textContent = parts.length ? parts.join(' · ') : 'Coral ▲ meets coral ▲, teal ◆ meets teal ◆. One tap swaps both orbs.';
  }
  function showOverlay(eyebrow, title, text, primary, secondary, tertiary) {
    $('ov-title').textContent = eyebrow;
    $('ov-name').textContent = title;
    $('ov-text').textContent = text;
    $('ov-primary').textContent = primary;
    $('ov-secondary').textContent = secondary;
    $('ov-tertiary').textContent = tertiary;
    $('overlay').classList.remove('hidden');
    $('ov-primary').focus();
  }
  function hideOverlay() { $('overlay').classList.add('hidden'); }

  /* ---------- game flow ---------- */
  function seedRng(seed) {
    var a = (seed >>> 0) || 1;
    rng = function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function start(newMode, seed) {
    if (newMode && MODES[newMode]) mode = newMode;
    if (seed !== undefined) seedRng(seed); else rng = Math.random;
    store.set('mode', mode);
    score = 0; streak = 0; bestStreak = 0; matched = 0; swaps = 0; closeCalls = 0;
    lives = MODES[mode].lives; elapsed = 0; timeLeft = MODES[mode].time;
    topType = 0; theta = 0; thetaFrom = 0; thetaTo = 0; swapAnim = 1;
    balls = []; particles = []; floats = []; spawnIn = 1.0; shake = 0; flash = 0; frozen = false;
    lastTickSecond = -1; state = 'playing';
    $('start').classList.add('hidden');
    $('play').classList.remove('hidden');
    $('btn-pause').classList.remove('hidden');
    $('btn-end').classList.remove('hidden');
    hideOverlay(); resize(); syncModeButtons(); updateHud();
    hint('Tap, click or press Space to swap — match colour and shape: coral ▲, teal ◆.', false);
    announce(MODES[mode].label + ' started. Coral triangle is on top, teal diamond below.');
  }
  function toMenu() {
    state = 'menu'; balls = []; particles = []; floats = [];
    $('play').classList.add('hidden');
    $('start').classList.remove('hidden');
    $('btn-pause').classList.add('hidden');
    $('btn-end').classList.add('hidden');
    hideOverlay(); updateRecord(); syncModeButtons();
    $('btn-play').focus();
  }
  function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    showOverlay('Paused', 'Color Collision',
      'Score ' + score + ' · streak ×' + streak + (mode === 'sprint' ? ' · ' + Math.ceil(timeLeft) + 's left' : '') + '. Coral ▲, teal ◆ — resume when ready.',
      'Resume', 'Restart', 'Main menu');
  }
  function resume() {
    if (state !== 'paused') return;
    state = 'playing'; hideOverlay();
  }
  function finish(reason) {
    state = 'over';
    var isBest = score > best(mode);
    if (isBest) store.set('best-' + mode, score);
    store.set('games', (parseInt(store.get('games', '0'), 10) || 0) + 1);
    updateHud();
    if (reason === 'time') sfxWin(); else sfxOver();
    var title = reason === 'time' ? 'Time up!' : reason === 'quit' ? 'Round ended' : 'Collision!';
    showOverlay(MODES[mode].label + (isBest ? ' · new best!' : ''), title,
      'Score ' + score + ' · ' + matched + ' matched · best streak ×' + bestStreak +
      (closeCalls ? ' · ' + closeCalls + ' close call' + (closeCalls > 1 ? 's' : '') : '') +
      ' · best ' + best(mode) + '.',
      'Play again', 'Change mode', 'Main menu');
    announce(title + ' Score ' + score + (isBest ? ', new best.' : '.'));
  }

  function spawn(side, type, p) {
    balls.push({
      side: side || (rng() < 0.5 ? 'top' : 'bottom'),
      type: type === undefined ? (rng() < 0.5 ? 0 : 1) : type,
      p: p || 0, closeCall: false, warned: false
    });
  }
  function swap() {
    if (state !== 'playing') return;
    swaps++;
    var before = topType;
    topType = 1 - topType;
    thetaFrom = theta; thetaTo = thetaTo + Math.PI; swapAnim = reduced ? 1 : 0;
    if (reduced) theta = thetaTo;
    sfxSwap();
    /* close call: a ball about to land that only matches because of this swap */
    var tt = travelTime();
    balls.forEach(function (b) {
      var eta = (1 - b.p) * tt;
      var needTop = b.side === 'top' ? b.type : 1 - b.type;
      if (eta <= 0.35 && needTop === topType && needTop !== before) b.closeCall = true;
    });
  }
  function burst(x, y, type, n) {
    if (reduced) return;
    for (var i = 0; i < (n || 22); i++) {
      var a = Math.random() * Math.PI * 2, v = 60 + Math.random() * 230;
      particles.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40,
        life: 0.55 + Math.random() * 0.4, t: 0, r: 2.5 + Math.random() * 4,
        color: Math.random() < 0.25 ? '#ffd166' : TYPES[type].fill });
    }
  }
  function floatText(x, y, text, color) {
    floats.push({ x: x, y: y, text: text, color: color, t: 0 });
  }
  function collide(b, g) {
    var targetType = b.side === 'top' ? topType : 1 - topType;
    var y = b.side === 'top' ? g.cy - g.off : g.cy + g.off;
    if (b.type === targetType) {
      matched++; streak++; bestStreak = Math.max(bestStreak, streak);
      var gain = 10;
      if (b.closeCall) { gain += 5; closeCalls++; }
      score += gain;
      burst(g.cx, y, b.type);
      floatText(g.cx + g.R + 34, y, '+' + gain + (b.closeCall ? ' close!' : ''), TYPES[b.type].fill);
      sfxMatch(b.type);
      if (streak % 10 === 0) {
        score += 5;
        floatText(g.cx, g.cy, 'Streak ×' + streak + '  +5', '#e8a812');
        hint('Streak ×' + streak + ' — bonus +5! Keep matching ▲ with ▲ and ◆ with ◆.', true);
        announce('Streak ' + streak + ', bonus 5 points. Score ' + score + '.');
      } else if (b.closeCall) {
        hint('Close call! Last-instant swap, +5 bonus.', true);
      }
    } else {
      lives--; streak = 0; flash = 1; if (!reduced) shake = 9;
      burst(g.cx, y, b.type, 34);
      floatText(g.cx, y, '✕ ' + TYPES[b.type].name + '!', '#e5483c');
      sfxBad();
      balls = []; spawnIn = 1.1; /* clear the field so the next ball is fair */
      if (lives <= 0) {
        state = 'dying'; dyingIn = 0.75;
        announce('Wrong collision. Game over.');
      } else {
        hint('Ouch — that was a ' + TYPES[b.type].name + '. ' + lives + (lives === 1 ? ' life' : ' lives') + ' left.', false);
        announce('Wrong collision, ' + lives + (lives === 1 ? ' life' : ' lives') + ' left.');
      }
    }
    updateHud();
  }

  function step(dt) {
    if (swapAnim < 1) {
      swapAnim = Math.min(1, swapAnim + dt / 0.16);
      var e = 1 - Math.pow(1 - swapAnim, 3);
      theta = thetaFrom + (thetaTo - thetaFrom) * e;
    }
    particles = particles.filter(function (p) {
      p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 420 * dt;
      return p.t < p.life;
    });
    floats = floats.filter(function (f) { f.t += dt; f.y -= 42 * dt; return f.t < 1.05; });
    if (shake > 0) shake = Math.max(0, shake - dt * 26);
    if (flash > 0) flash = Math.max(0, flash - dt * 2.2);
    if (state === 'dying') {
      dyingIn -= dt;
      if (dyingIn <= 0) finish('crash');
      return;
    }
    if (state !== 'playing' || frozen) return;
    elapsed += dt;
    if (mode === 'sprint') {
      timeLeft -= dt;
      var s = Math.ceil(timeLeft);
      if (s <= 5 && s >= 1 && s !== lastTickSecond) { lastTickSecond = s; tone(990, 0.09, 'sine', 0.10); }
      if (s === 10 && lastTickSecond !== 10) { lastTickSecond = 10; announce('10 seconds left.'); }
      if (timeLeft <= 0) { timeLeft = 0; updateHud(); finish('time'); return; }
    }
    spawnIn -= dt;
    if (spawnIn <= 0) {
      spawn();
      spawnIn = Math.max(0.85, travelTime() * 0.62) * (0.9 + rng() * 0.25);
    }
    var g = geom(), tt = travelTime(), landed = [];
    balls.forEach(function (b) {
      b.p += dt / tt;
      if (b.p >= 1) landed.push(b);
    });
    if (landed.length) {
      balls = balls.filter(function (b) { return b.p < 1; });
      landed.forEach(function (b) { if (state === 'playing') collide(b, g); });
    }
    updateHud();
  }

  /* ---------- drawing ---------- */
  function glyph(type, x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (type === 0) { /* triangle */
      ctx.moveTo(x, y - r * 0.52);
      ctx.lineTo(x + r * 0.5, y + r * 0.4);
      ctx.lineTo(x - r * 0.5, y + r * 0.4);
    } else { /* diamond */
      ctx.moveTo(x, y - r * 0.56);
      ctx.lineTo(x + r * 0.44, y);
      ctx.lineTo(x, y + r * 0.56);
      ctx.lineTo(x - r * 0.44, y);
    }
    ctx.closePath(); ctx.fill();
  }
  function orb(type, x, y, r, big) {
    var t = TYPES[type];
    var grad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.15, x, y, r * 1.05);
    grad.addColorStop(0, t.light); grad.addColorStop(0.45, t.fill); grad.addColorStop(1, t.dark);
    ctx.save();
    ctx.shadowColor = 'rgba(80,40,20,0.35)'; ctx.shadowBlur = big ? 18 : 10; ctx.shadowOffsetY = 5;
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    /* rim pattern: dotted for coral, solid ring for teal */
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(2, r * 0.07);
    if (type === 0) ctx.setLineDash([r * 0.16, r * 0.13]); else ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(x, y, r * 0.82, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    glyph(type, x, y, r, t.glyph);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath(); ctx.ellipse(x - r * 0.38, y - r * 0.48, r * 0.2, r * 0.11, -0.6, 0, Math.PI * 2); ctx.fill();
  }
  function draw(now) {
    if (!W) resize();
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var g = geom();
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    if (shake > 0) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    /* scattered paper confetti: triangles coral, diamonds teal, sun dots */
    var conf = [[0.10,0.22,0],[0.88,0.18,1],[0.16,0.78,1],[0.84,0.82,0],
                [0.28,0.12,1],[0.72,0.90,0],[0.06,0.52,2],[0.94,0.55,2],
                [0.36,0.92,2],[0.64,0.10,2],[0.22,0.40,2],[0.78,0.38,2]];
    conf.forEach(function (c, i) {
      var x = c[0] * W, y = c[1] * H, r = 7 + (i % 3) * 3;
      ctx.globalAlpha = dark ? 0.35 : 0.4;
      if (c[2] === 2) { ctx.fillStyle = '#f2b632'; ctx.beginPath(); ctx.arc(x, y, r * 0.45, 0, Math.PI * 2); ctx.fill(); }
      else glyph(c[2], x, y, r * 1.5, c[2] === 0 ? '#ff6b5e' : '#17b8a6');
      ctx.globalAlpha = 1;
    });
    /* soft halo behind the centre pair */
    var halo = ctx.createRadialGradient(g.cx, g.cy, 10, g.cx, g.cy, g.off * 2.6);
    halo.addColorStop(0, dark ? 'rgba(255,243,226,0.14)' : 'rgba(255,255,255,0.65)');
    halo.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(g.cx, g.cy, g.off * 2.6, 0, Math.PI * 2); ctx.fill();
    /* lanes */
    ctx.strokeStyle = dark ? 'rgba(244,239,228,0.35)' : 'rgba(33,50,58,0.30)';
    ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.setLineDash([2, 10]);
    ctx.beginPath();
    ctx.moveTo(g.cx, topSafe - 6); ctx.lineTo(g.cx, g.cy - g.off - g.R - 14);
    ctx.moveTo(g.cx, H - 8); ctx.lineTo(g.cx, g.cy + g.off + g.R + 14);
    ctx.stroke(); ctx.setLineDash([]);
    /* swap orbit with arrowheads */
    ctx.strokeStyle = dark ? 'rgba(244,239,228,0.4)' : 'rgba(33,50,58,0.38)';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.ellipse(g.cx, g.cy, g.off * 0.92, g.off, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = dark ? 'rgba(244,239,228,0.55)' : 'rgba(33,50,58,0.5)';
    [[g.cx + g.off * 0.92, g.cy, 1], [g.cx - g.off * 0.92, g.cy, -1]].forEach(function (a) {
      ctx.beginPath();
      ctx.moveTo(a[0], a[1] + a[2] * 9);
      ctx.lineTo(a[0] - 6, a[1] - a[2] * 5);
      ctx.lineTo(a[0] + 6, a[1] - a[2] * 5);
      ctx.closePath(); ctx.fill();
    });
    /* target pulse when a ball is close */
    balls.forEach(function (b) {
      if (b.p > 0.72) {
        var ty = b.side === 'top' ? g.cy - g.off : g.cy + g.off;
        var need = b.side === 'top' ? b.type : 1 - b.type;
        var ok = need === topType;
        ctx.strokeStyle = ok ? 'rgba(46,196,120,0.75)' : 'rgba(229,72,60,0.8)';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(g.cx, ty, g.R + 7 + (reduced ? 0 : Math.sin(now / 90) * 2.5), 0, Math.PI * 2);
        ctx.stroke();
      }
    });
    /* incoming balls with a short trail */
    balls.forEach(function (b) {
      var y = ballY(b, g), dir = b.side === 'top' ? 1 : -1;
      if (!reduced) {
        for (var i = 1; i <= 3; i++) {
          var ty2 = y - dir * i * g.r * 0.85;
          if (b.side === 'top' && ty2 < topSafe + 6) continue;
          ctx.fillStyle = TYPES[b.type].fill;
          ctx.globalAlpha = 0.16 - i * 0.04;
          ctx.beginPath(); ctx.arc(g.cx, ty2, g.r * (1 - i * 0.16), 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      orb(b.type, g.cx, y, g.r, false);
    });
    /* centre pair */
    [0, 1].forEach(function (type) {
      var a = theta + type * Math.PI;
      orb(type, g.cx + Math.sin(a) * g.off * 0.92, g.cy - Math.cos(a) * g.off, g.R, true);
    });
    particles.forEach(function (p) {
      ctx.globalAlpha = Math.max(0, 1 - p.t / p.life);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
    floats.forEach(function (f) {
      ctx.globalAlpha = Math.max(0, 1 - f.t / 1.05);
      ctx.font = '800 19px ' + getComputedStyle(document.body).fontFamily;
      ctx.textAlign = 'center';
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
    });
    ctx.globalAlpha = 1;
    ctx.restore();
    if (flash > 0) {
      ctx.fillStyle = 'rgba(229,72,60,' + (flash * 0.16) + ')';
      ctx.fillRect(0, 0, W, H);
    }
  }
  var lastTs = 0;
  function frame(ts) {
    var dt = Math.min(0.05, lastTs ? (ts - lastTs) / 1000 : 0.016);
    lastTs = ts;
    if (state !== 'menu') { step(dt); draw(ts); }
    requestAnimationFrame(frame);
  }

  /* ---------- input ---------- */
  $('field').addEventListener('pointerdown', function (e) {
    e.preventDefault();
    if (state === 'playing') swap();
  });
  document.addEventListener('keydown', function (e) {
    var onButton = e.target && e.target.closest && e.target.closest('button');
    if (e.key === 'm' || e.key === 'M') { toggleMute(); return; }
    if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (e.key === 'Escape' && fsElement()) return; /* Esc exits fullscreen, no pause */
      if (state === 'playing') pause();
      else if (state === 'paused') resume();
      return;
    }
    if (e.repeat) return;
    if ([' ', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.key) >= 0) {
      if (state === 'playing' && !onButton) { e.preventDefault(); swap(); }
      else if (state === 'playing' && e.key.indexOf('Arrow') === 0) { e.preventDefault(); swap(); }
    }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && state === 'playing') pause();
  });

  function syncModeButtons() {
    document.querySelectorAll('[data-mode]').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-mode') === mode ? 'true' : 'false');
    });
  }
  document.querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      mode = b.getAttribute('data-mode');
      store.set('mode', mode); syncModeButtons(); tone(660, 0.08, 'sine', 0.08);
    });
  });
  $('btn-play').addEventListener('click', function () { audio(); start(mode); });
  $('btn-pause').addEventListener('click', pause);
  $('btn-end').addEventListener('click', function () {
    if (state === 'playing' || state === 'paused') { hideOverlay(); finish('quit'); }
  });
  function toggleMute() {
    muted = !muted;
    store.set('muted', muted ? '1' : '0');
    syncSound();
    if (!muted) tone(660, 0.1, 'sine', 0.1);
  }
  function syncSound() {
    var b = $('btn-sound');
    b.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    b.setAttribute('aria-pressed', muted ? 'false' : 'true');
    b.querySelector('.wave').style.display = muted ? 'none' : '';
  }
  $('btn-sound').addEventListener('click', toggleMute);

  /* fullscreen: red button inside the game, also in the menu.
     Safari iPhone has no element fullscreen: button stays hidden.
     If the request is refused (iframe without allowfullscreen) hide it. */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function () {
    btnFs.blur();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  $('ov-primary').addEventListener('click', function () {
    if (state === 'paused') resume();
    else if (state === 'over') start(mode);
  });
  $('ov-secondary').addEventListener('click', function () {
    if (state === 'paused') start(mode);
    else if (state === 'over') toMenu();
  });
  $('ov-tertiary').addEventListener('click', toMenu);

  syncModeButtons(); syncSound(); updateRecord(); resize();
  requestAnimationFrame(frame);

  /* small API for screenshots and automated play tests */
  window.ColorCollision = {
    start: start,
    swap: swap,
    pause: pause,
    resume: resume,
    spawn: spawn,
    freeze: function (v) { frozen = !!v; },
    clearBalls: function () { balls = []; },
    state: function () {
      return { state: state, mode: mode, score: score, streak: streak, lives: lives,
        matched: matched, swaps: swaps, closeCalls: closeCalls, topType: topType,
        balls: balls.map(function (b) { return { side: b.side, type: b.type, p: b.p }; }),
        timeLeft: timeLeft, best: best(mode), muted: muted };
    }
  };
})();
