// Standpoint Seychelles — site behaviours (no dependencies)
(function () {
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ── Mobile navigation ──────────────────────────────────────────
  var toggle = document.querySelector('.nav-toggle');
  var links = document.querySelector('.nav-links');
  if (toggle && links) {
    function setMenu(open) {
      links.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      toggle.textContent = open ? '✕' : '☰';
    }
    toggle.addEventListener('click', function () { setMenu(!links.classList.contains('open')); });
    links.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && links.classList.contains('open')) { setMenu(false); toggle.focus(); }
    });
    document.addEventListener('click', function (e) {
      if (links.classList.contains('open') && !e.target.closest('.nav')) setMenu(false);
    });
  }

  var year = document.getElementById('year');
  if (year) year.textContent = new Date().getFullYear();

  // ── Reveal on scroll (staggered within each group) ─────────────
  var reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !reduceMotion) {
    var io = new IntersectionObserver(function (entries) {
      var batch = entries.filter(function (e) { return e.isIntersecting; });
      batch.forEach(function (e, i) {
        e.target.style.setProperty('--d', Math.min(i * 70, 280) + 'ms');
        e.target.classList.add('is-in');
        io.unobserve(e.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add('is-in'); });
  }

  // ── Intro: a scroll zone that starts the video ─────────────────
  // The intro is a tall scroll zone with the stage pinned inside it. Scroll position
  // does NOT drive the picture; it only starts it.
  // idle     → black screen, waiting. The first scroll starts the video.
  // playing  → the video plays by itself (smooth, real time) while you scroll freely.
  // settling → the last frame dissolves into the logo artwork, then the buttons
  //            and values fade in: the hero page.
  // done     → the rest of the page appears below. Skipped entirely on revisits,
  //            anchors and restored scroll.
  var intro = document.getElementById('intro');
  if (intro) {
    // Where the artwork sits relative to the video's last frame (measured offline).
    var ART_W = 0.5352, ART_CX = 0.4984, ART_CY = 0.4472;
    // Logo cluster inside the artwork (fractions of the artwork).
    var LOGO_W = 0.64, LOGO_H = 0.58 / 0.6667, LOGO_CY = 0.495;
    var SETTLE_MS = 1200, SKIP_SETTLE_MS = 700;

    var canvas = intro.querySelector('.intro-canvas');
    var ctx = canvas.getContext('2d');
    var video = intro.querySelector('.intro-video');
    var captions = [].slice.call(intro.querySelectorAll('.intro-caption'));
    var finalEl = intro.querySelector('.intro-final');
    var skipBtn = intro.querySelector('.intro-skip');
    var hintText = intro.querySelector('.intro-hint span');
    hintText.textContent = window.matchMedia('(hover: none)').matches ? 'Swipe up to begin' : 'Scroll to begin';
    var tapNeeded = false, blocked = 0, broken = false;
    var steps = [finalEl.querySelector('.hero-actions')].concat([].slice.call(finalEl.querySelectorAll('.feature')));
    steps.forEach(function (el) { el.setAttribute('data-step', ''); });

    var HEADER = 76;
    function measureHeader() {
      var h = document.querySelector('.site-header');
      HEADER = h ? h.offsetHeight : 76;
      document.documentElement.style.setProperty('--header-h', HEADER + 'px');
    }
    measureHeader();

    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var state = 'idle', t = 0, u = 0;
    var raf = 0, settleAt = 0, settleMs = SETTLE_MS, uDelay = 0, uMs = 0;
    var lastTime = -1, lastMove = 0, drawnTime = -1, finalH = 0;

    function clamp(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
    function easeOut(x) { return 1 - Math.pow(1 - x, 3); }
    function easeInOut(x) { return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; }
    function lerp(a, b, x) { return a + (b - a) * x; }
    function locked() { return state === 'playing' || state === 'settling'; }

    // Feathered copy of the logo artwork, built once it loads.
    var art = null;
    var artImg = new Image();
    artImg.decoding = 'async';
    artImg.onload = function () {
      var c = document.createElement('canvas');
      c.width = artImg.naturalWidth; c.height = artImg.naturalHeight;
      var x = c.getContext('2d');
      x.drawImage(artImg, 0, 0);
      // Feather all four sides to nothing, so no straight edge of the picture shows against the black.
      function ramp(len, edge, horizontal) {
        var g = horizontal ? x.createLinearGradient(0, 0, len, 0) : x.createLinearGradient(0, 0, 0, len);
        for (var i = 0; i <= 10; i++) {                       // smoothstep, mirrored at both ends
          var f = i / 10, s = f * f * (3 - 2 * f);
          g.addColorStop(f * edge, 'rgba(0,0,0,' + s.toFixed(3) + ')');
          g.addColorStop(1 - f * edge, 'rgba(0,0,0,' + s.toFixed(3) + ')');
        }
        return g;
      }
      x.globalCompositeOperation = 'destination-in';
      x.fillStyle = ramp(c.width, 0.17, true);  x.fillRect(0, 0, c.width, c.height);
      x.fillStyle = ramp(c.height, 0.12, false); x.fillRect(0, 0, c.width, c.height);
      art = c;
      draw();
    };
    artImg.src = 'assets/img/hero-wide.webp';

    function resize() {
      measureHeader();
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      finalH = finalEl.offsetHeight * dpr;
      draw();
    }

    // Rect of the video frame at rest (cover on wide screens; on tall screens keep the
    // centre ~half of the frame visible so the logo is never cropped).
    function videoRect(iw, ih) {
      var cw = canvas.width, ch = canvas.height;
      var scale = Math.min(Math.max(cw / iw, ch / ih), cw / (iw * 0.5));
      var w = iw * scale, h = ih * scale;
      return { x: (cw - w) / 2, y: (ch - h) / 2, w: w, h: h };
    }

    // Where the artwork ends up: its logo fills the space above the landing content.
    function artEnd() {
      var cw = canvas.width, ch = canvas.height;
      var top = 18 * dpr, bottom = ch - finalH - 6 * dpr;
      var availH = Math.max(bottom - top, ch * 0.4);
      var aw = Math.min((availH * 0.98) / (LOGO_H * 0.6667), (cw * 0.94) / LOGO_W);
      var ah = aw * 0.6667;
      var cy = top + availH / 2 - (LOGO_CY - 0.5) * ah;
      return { cx: cw / 2, cy: cy, w: aw };
    }

    function feather(y, h) {
      if (y <= 1) return;
      var cw = canvas.width, f = h * 0.22, g;
      g = ctx.createLinearGradient(0, y, 0, y + f);
      g.addColorStop(0, '#000'); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(0, y - 1, cw, f + 1);
      g = ctx.createLinearGradient(0, y + h - f, 0, y + h);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, '#000');
      ctx.fillStyle = g; ctx.fillRect(0, y + h - f, cw, f + 1);
    }

    function draw() {
      var cw = canvas.width, ch = canvas.height;
      if (!cw || !ch) return;
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, cw, ch);
      var hasVideo = video.videoWidth > 0 && video.readyState >= 2;
      var r = hasVideo ? videoRect(video.videoWidth, video.videoHeight) : null;
      if (t <= 0 || !art) {
        if (r) { ctx.drawImage(video, r.x, r.y, r.w, r.h); feather(r.y, r.h); }
        return;
      }
      // Artwork aligned to the video's last frame, then eased to its end position.
      var rr = r || videoRect(1280, 720);
      var a0 = { cx: rr.x + ART_CX * rr.w, cy: rr.y + ART_CY * rr.h, w: ART_W * rr.w };
      var a1 = artEnd();
      var a = { cx: lerp(a0.cx, a1.cx, t), cy: lerp(a0.cy, a1.cy, t), w: lerp(a0.w, a1.w, t) };
      if (r && t < 1) {
        var k = a.w / a0.w, vw = rr.w * k, vh = rr.h * k;
        var vx = a.cx - ART_CX * vw, vy = a.cy - ART_CY * vh;
        ctx.globalAlpha = 1 - t;
        ctx.drawImage(video, vx, vy, vw, vh);
        ctx.globalAlpha = 1;
        feather(vy, vh);
      }
      var ah = a.w * (art.height / art.width);
      ctx.globalAlpha = t;
      ctx.drawImage(art, a.cx - a.w / 2, a.cy - ah / 2, a.w, ah);
      ctx.globalAlpha = 1;
      var tf = Math.min(ch * 0.16, 130 * dpr), tg = ctx.createLinearGradient(0, 0, 0, tf);
      tg.addColorStop(0, 'rgba(0,0,0,' + t.toFixed(3) + ')'); tg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = tg; ctx.fillRect(0, 0, cw, tf);
    }

    function updateOverlay(time) {
      captions.forEach(function (c) {
        var from = +c.dataset.from, to = +c.dataset.to, fade = 0.4;
        var o = 0;
        if (state === 'playing' && time >= from && time <= to) o = Math.min(1, (time - from) / fade, (to - time) / fade);
        c.style.opacity = o.toFixed(3);
        c.style.transform = 'translateY(' + ((1 - o) * 10).toFixed(1) + 'px)';
        c.style.filter = o < 0.98 ? 'blur(' + ((1 - o) * 6).toFixed(1) + 'px)' : 'none';
      });
      finalEl.style.setProperty('--t', u.toFixed(3));
      steps.forEach(function (el, i) {
        var e = easeOut(clamp((u - i * 0.1) / 0.6));
        el.style.opacity = e.toFixed(3);
        el.style.transform = e < 1 ? 'translateY(' + ((1 - e) * 14).toFixed(1) + 'px)' : 'none';
        el.style.filter = e < 0.98 ? 'blur(' + ((1 - e) * 6).toFixed(1) + 'px)' : 'none';
      });
    }

    function complete() {
      cancelAnimationFrame(raf);
      try { video.pause(); } catch (e) {}
      state = 'done'; t = 1; u = 1;
      document.documentElement.classList.remove('intro-gate');
      // At the top of the page, drop the empty scroll zone. Mid-zone, keep it so the page does not jump.
      if (window.scrollY < 4) intro.classList.add('no-zone');
      intro.classList.add('scrolled', 'final');
      updateOverlay(0);
      draw();
    }

    function settleNow(ms) {
      state = 'settling';
      settleAt = performance.now();
      settleMs = ms; uDelay = ms * 0.6; uMs = ms * 0.8;
      intro.classList.add('scrolled');
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    }

    function settle(ms) {
      if (state === 'playing') settleNow(ms);
    }

    // The video cannot play (unsupported, blocked file, stalled). Fade to the hero page instead of
    // leaving the visitor on a black screen.
    function fallbackToHero(why) {
      try { console.warn('[intro] ' + why + ' - showing the hero page'); } catch (e) {}
      if (state === 'idle' || state === 'playing') settleNow(SKIP_SETTLE_MS + 300);
    }

    function tick(now) {
      var time = video.currentTime;
      if (state === 'playing') {
        if (time !== lastTime) { lastTime = time; lastMove = now; }
        else if (now - lastMove > (time < 0.1 ? 12000 : 9000)) { fallbackToHero('video stalled'); return; } // never trap the visitor
        if (video.ended || (video.duration && time >= video.duration - 0.04)) settle(SETTLE_MS);
        else if (time !== drawnTime) { drawnTime = time; draw(); }
      }
      if (state === 'settling') {
        var el = now - settleAt;
        t = easeInOut(clamp(el / settleMs));
        u = clamp((el - uDelay) / uMs);
        draw();
        if (el >= uDelay + uMs + 100) { complete(); return; }
      }
      updateOverlay(time);
      if (locked()) raf = requestAnimationFrame(tick);
    }

    function begin() {
      if (state !== 'idle') return;
      if (broken) { fallbackToHero('video unavailable'); return; }
      state = 'playing';
      lastMove = performance.now();
      intro.classList.add('scrolled');
      video.muted = true;
      var p = video.play();
      if (p && p.catch) p.catch(function () {
        if (state !== 'playing') return;
        // The browser blocked autoplay (for example iPhone Low Power Mode). Ask for a tap
        // rather than skipping the video; give up after three blocked tries.
        cancelAnimationFrame(raf);
        if (++blocked >= 3) { complete(); return; }
        state = 'idle'; tapNeeded = true;
        intro.classList.remove('scrolled');
        hintText.textContent = 'Tap to play';
      });
      raf = requestAnimationFrame(tick);
    }

    function skip() {
      if (state === 'idle') complete();
      else if (state === 'playing') { try { video.pause(); } catch (e) {} settle(SKIP_SETTLE_MS); }
      else if (state === 'settling') complete();
    }

    // Any scroll starts the video. After that, scrolling is free and does not touch the picture.
    window.addEventListener('scroll', function () {
      // After a blocked autoplay, only a real tap may retry (scroll events cannot count as one).
      if (state === 'idle' && !tapNeeded && window.scrollY > 4) begin();
    }, { passive: true });
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && locked()) skip();
      else if (state === 'idle' && tapNeeded && e.key !== 'Escape' && e.key !== 'Tab') begin();
    });
    // A finger lifting after a swipe, or a click on the stage, also starts it (and counts as the tap some phones need).
    window.addEventListener('touchend', function () { if (state === 'idle' && (tapNeeded || window.scrollY > 4)) begin(); }, { passive: true });
    intro.addEventListener('click', function (e) { if (state === 'idle' && !e.target.closest('.intro-skip')) begin(); });

    skipBtn.addEventListener('click', skip);
    // Keyboard users who tab into the landing buttons get the finished screen at once.
    finalEl.addEventListener('focusin', function () { if (state !== 'done') complete(); });
    video.addEventListener('ended', function () { if (state === 'playing') settle(SETTLE_MS); });
    // Format choice: Chrome, Edge and Firefox decode WebM (VP9) on every PC; Apple browsers prefer MP4.
    var ua = navigator.userAgent;
    var apple = /iPhone|iPad|iPod/.test(ua) || (/Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR|Firefox/.test(ua));
    var sources = [].slice.call(video.querySelectorAll('source'));
    sources.sort(function (p, q) { var wp = /webm/.test(p.type) ? 0 : 1, wq = /webm/.test(q.type) ? 0 : 1; return apple ? wq - wp : wp - wq; })
      .forEach(function (s) { video.appendChild(s); });
    var urls = sources.map(function (s) { return s.getAttribute('src'); }), urlIdx = 0;
    function nextFormat(why) {
      try { console.warn('[intro] ' + why + (urlIdx + 1 < urls.length ? ' - trying the other video format' : '')); } catch (e) {}
      if (urlIdx + 1 < urls.length) {
        var wasPlaying = state === 'playing';
        video.src = urls[++urlIdx];
        video.load();
        if (wasPlaying) { var p = video.play(); if (p && p.catch) p.catch(function () {}); }
        return;
      }
      broken = true;
      if (state === 'playing') fallbackToHero('no playable video');
    }
    video.addEventListener('error', function () { if (state !== 'done') nextFormat('video error'); });
    var failedSources = 0;
    sources.forEach(function (s) { s.addEventListener('error', function () { if (++failedSources >= sources.length && state !== 'done') { broken = true; if (state === 'playing') fallbackToHero('video files failed to load'); } }); });
    video.addEventListener('loadeddata', function () { if (state === 'idle') draw(); });
    window.addEventListener('resize', resize);

    // Skip only when the visitor clicks through from another page of this site, follows an
    // #anchor, or comes back with the Back button. A reload or a fresh visit always plays from the top.
    var navEntry = (performance.getEntriesByType && performance.getEntriesByType('navigation')[0]) || {};
    var fromSite = navEntry.type === 'navigate' && document.referrer.indexOf(location.origin) === 0;
    var skipNow = !!location.hash || fromSite || navEntry.type === 'back_forward';
    if (!skipNow) window.scrollTo(0, 0); // never resume mid-zone with the video not started
    resize();
    if (skipNow) {
      complete();
    } else {
      // Until the hero page is revealed the zone is the whole page, so nobody scrolls past it unseen.
      document.documentElement.classList.add('intro-gate');
      video.preload = 'auto';
      video.load();
      updateOverlay(0);
    }
  }

  // ── Click-to-play YouTube players ──────────────────────────────
  // Only a thumbnail loads until the visitor presses play; then the
  // privacy-enhanced YouTube player replaces it and starts playing.
  document.querySelectorAll('.player[data-yt]').forEach(function (el) {
    var btn = el.querySelector('.player-btn');
    if (!btn) return;
    btn.addEventListener('click', function () {
      var id = el.getAttribute('data-yt');
      var label = (btn.getAttribute('aria-label') || '').replace(/^Play /, '').replace(/ here$/, '');
      var f = document.createElement('iframe');
      f.src = 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id) + '?autoplay=1&rel=0&playsinline=1';
      f.title = label || 'YouTube video';
      f.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
      f.allowFullscreen = true;
      f.referrerPolicy = 'strict-origin-when-cross-origin';
      el.innerHTML = '';
      el.appendChild(f);
      f.focus();
    });
  });

  // ── Broadcast status ───────────────────────────────────────────
  // A confirmed live broadcast disappears once its end time passes;
  // when none remain, the "Watch a replay" note shows instead.
  var lives = document.querySelectorAll('.broadcast[data-ends]');
  if (lives.length) {
    var remaining = 0;
    lives.forEach(function (b) {
      if (Date.parse(b.getAttribute('data-ends')) < Date.now()) b.hidden = true; else remaining++;
    });
    var replay = document.querySelector('.broadcast-replay');
    if (replay && !remaining) replay.hidden = false;
  }

  // ── Question form ──────────────────────────────────────────────
  // Posts one JSON message to the Standpoint questions Worker. Nothing is kept in the browser.
  // The key is chosen once per attempt, so pressing send again after a network error cannot make a duplicate.
  var qform = document.getElementById('question-form');
  if (qform) {
    var qStatus = qform.querySelector('.form-status');
    var qSend = qform.querySelector('button[type=submit]');
    var qCount = qform.querySelector('.count');
    var qBox = qform.elements.question;
    var newKey = function () {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
      var b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
      var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
      return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
    };
    var qKey = newKey();
    var say = function (kind, text) { qStatus.className = 'form-status' + (kind ? ' ' + kind : ''); qStatus.textContent = text; };
    qBox.addEventListener('input', function () { qCount.textContent = qBox.value.length + ' / 1000'; });
    qform.addEventListener('submit', function (e) {
      e.preventDefault();
      if (qSend.disabled) return;
      var question = qBox.value.trim();
      if (question.length < 10) { say('err', 'Please write at least 10 characters.'); qBox.focus(); return; }
      if (!qform.elements.consent.checked) { say('err', 'Please tick the box to agree before sending.'); qform.elements.consent.focus(); return; }
      qSend.disabled = true;
      say('', 'Sending…');
      fetch(qform.dataset.endpoint, {
        method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          key: qKey, question: question, name: qform.elements.name.value, contact: qform.elements.contact.value,
          language: qform.elements.language.value, consent: true, website: qform.elements.website.value,
        }),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok && data.ok, status: res.status, data: data }; });
      }).then(function (r) {
        if (r.ok) {
          var ref = String(r.data.ref || '').slice(0, 8);
          qform.reset(); qCount.textContent = '0 / 1000'; qKey = newKey();
          say('ok', 'Thank you. We have received your question.' + (ref ? ' Your reference is ' + ref + '. Keep it if you ever want us to delete your question.' : ''));
        } else if (r.status === 400 || r.status === 429) {
          say('err', r.data.message || 'We could not accept that. Please check what you wrote and try again.');
        } else {
          say('err', 'We could not send your question just now. Please try again, or send it to us on WhatsApp.');
        }
      }).catch(function () {
        say('err', 'We could not reach the server. Please try again, or send your question on WhatsApp.');
      }).then(function () { qSend.disabled = false; });
    });
  }

  // ── Quiz ───────────────────────────────────────────────────────
  document.querySelectorAll('.quiz').forEach(function (quiz) {
    var total = quiz.querySelectorAll('.q').length;
    var score = 0, answered = 0;
    var out = quiz.parentElement.querySelector('.score');
    quiz.querySelectorAll('.q').forEach(function (q) {
      var buttons = q.querySelectorAll('button');
      buttons.forEach(function (b) {
        b.addEventListener('click', function () {
          if (q.classList.contains('answered')) return;
          q.classList.add('answered');
          answered++;
          buttons.forEach(function (x) {
            x.disabled = true;
            if (x.hasAttribute('data-correct')) x.classList.add('correct');
          });
          if (b.hasAttribute('data-correct')) score++; else b.classList.add('wrong');
          if (out) out.textContent = 'Score: ' + score + ' / ' + total + (answered === total ? ' — well done for taking part!' : '');
        });
      });
    });
  });

  // ── Contact form: opens the visitor's email app ────────────────
  var form = document.getElementById('contact-form');
  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var to = form.getAttribute('data-email');
      var subject = encodeURIComponent('[Standpoint] ' + form.elements.topic.value + ' — ' + form.elements.name.value);
      var body = encodeURIComponent(form.elements.message.value + '\n\n— ' + form.elements.name.value);
      window.location.href = 'mailto:' + to + '?subject=' + subject + '&body=' + body;
    });
  }
})();
