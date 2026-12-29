(() => {
  if (window.__listAutoNext) clearInterval(window.__listAutoNext);
  const norm = (s) => String(s || '').replace(/\.mp4$/i, '').replace(/[\s\u3000]+/g, '').trim();
  const cleanTitleLine = (raw) => {
    const lines = String(raw || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    for (const line of lines) {
      if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(line)) continue;
      if (/^(排序|筛选|新建|共享|编辑|正在播放|已暂停|播放列表)/.test(line)) continue;
      if (line.length >= 4) return line.replace(/\.mp4$/i, '').replace(/\s+/g, ' ').trim();
    }
    return '';
  };
  const detectPageSubject = (extra = '') => {
    const t = extra + ' ' + document.title + ' ' + (document.body ? (document.body.innerText || '').slice(0, 800) : '');
    if (/財務諸表|財表|财表/.test(t)) return '財務諸表論';
    if (/簿記|簿记/.test(t)) return '簿記論';
    return '';
  };
  let lastSignaledTitle = '';
  let lastSignalStatus = '';
  const SIGNAL_ENDPOINTS = [
    'https://ajaymac-mini.tail0429d3.ts.net/lecture/api/lecture-signal',
    'http://127.0.0.1:18795/api/lecture-signal',
  ];
  const signalLectureCopilot = async (rawTitle, evType) => {
    const clean = cleanTitleLine(rawTitle);
    if (!clean || clean === lastSignaledTitle) return;
    lastSignaledTitle = clean;
    const subj = detectPageSubject(clean);
    const q = 'title=' + encodeURIComponent(clean) + '&subject=' + encodeURIComponent(subj) + '&event=' + encodeURIComponent(evType || 'playing');
    for (const ep of SIGNAL_ENDPOINTS) {
      try {
        const resp = await fetch(ep + '?' + q, { mode: 'cors' });
        if (resp && resp.ok) {
          const data = await resp.json().catch(() => ({}));
          lastSignalStatus = '📡 ' + (data.action || 'ok') + ': ' + clean.slice(0, 18);
          console.log('[LectureAutoNext v4] synced ->', data);
          return;
        }
      } catch {
        try {
          await fetch(ep + '?' + q, { mode: 'no-cors' });
          lastSignalStatus = '📡 已推送: ' + clean.slice(0, 18);
          return;
        } catch {}
      }
    }
    lastSignalStatus = '⚠️ 副驾驶未响应';
  };
  const findAllDocs = (root = document, out = []) => {
    out.push(root);
    const walk = (n) => {
      n.querySelectorAll('*').forEach((el) => {
        if (el.shadowRoot) { out.push(el.shadowRoot); walk(el.shadowRoot); }
      });
    };
    try { walk(root); } catch {}
    try {
      root.querySelectorAll('iframe').forEach((f) => {
        try { if (f.contentDocument) findAllDocs(f.contentDocument, out); } catch {}
      });
    } catch {}
    return out;
  };
  const findVideo = () => {
    for (const d of findAllDocs()) {
      const vids = [...d.querySelectorAll('video')];
      const v = vids.find((x) => x.readyState > 0 || x.duration > 0) || vids[0];
      if (v) return { v, doc: d };
    }
    return null;
  };
  const isLectureHeading = (t) => /\.mp4/i.test(t) || /^(?:0?\d{1,2}[\s_　]|第\d+講)/.test(t) || /(?:簿記|財務諸表|ガイダンス|授業|講義|第\d+講)/.test(t);
  const getRightRawTitle = () => {
    const cands = [...document.querySelectorAll('h1,h2,h3,[role="heading"],[data-automationid*="title"],span[title],div[title],span,div')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const t = (el.textContent || '').trim();
        return r.width > 60 && r.left > window.innerWidth * 0.25 && r.top >= 0 && r.top < 320
          && t.length >= 4 && t.length <= 120 && isLectureHeading(t) && !/^(排序|筛选|新建|共享|编辑|播放列表)/.test(t);
      })
      .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
    return cands.length ? cleanTitleLine(cands[0].textContent || '') : '';
  };
  const getRightTitle = () => norm(getRightRawTitle());
  const getItems = () => {
    const selectors = [
      '[role="option"]',
      '[data-automationid*="playlist"] [role="listitem"]',
      '[class*="playlistItem"]',
      '[class*="PlaylistItem"]',
      '[class*="itemCard"]',
      '[role="listitem"]'
    ];
    for (const sel of selectors) {
      const els = [...document.querySelectorAll(sel)].filter((el) => {
        const r = el.getBoundingClientRect();
        const txt = (el.innerText || '').trim();
        return r.width > 160 && r.width < 680 && r.height > 40 && r.height < 180 && r.left < window.innerWidth * 0.55 && txt.length >= 4 && !/^(排序|筛选|新建|共享|编辑)/.test(txt);
      });
      if (els.length >= 2) return els;
    }
    const imgs = [...document.querySelectorAll('img')].filter((img) => {
      const r = img.getBoundingClientRect();
      return r.width >= 50 && r.width <= 220 && r.height >= 30 && r.height <= 130 && r.left < window.innerWidth * 0.4;
    });
    const cards = [];
    for (const img of imgs) {
      let cur = img.parentElement;
      for (let i = 0; i < 6 && cur; i++) {
        const r = cur.getBoundingClientRect();
        if (r.width >= 200 && r.width <= 680 && r.height >= 45 && r.height <= 160 && (cur.innerText || '').trim().length >= 4) {
          if (!cards.includes(cur)) cards.push(cur);
          break;
        }
        cur = cur.parentElement;
      }
    }
    return cards;
  };
  let curIdx = -1, cooldownUntil = 0;
  const detectCurrentIdx = (items) => {
    const rt = getRightTitle();
    if (rt) {
      const exact = items.findIndex((el) => {
        const lt = norm(cleanTitleLine(el.innerText));
        return lt && (lt === rt || lt.includes(rt) || rt.includes(lt));
      });
      if (exact >= 0) return exact;
    }
    const sel = items.findIndex((el) =>
      el.getAttribute('aria-selected') === 'true' ||
      el.getAttribute('aria-current') === 'true' ||
      el.querySelector('[aria-selected="true"],[aria-current="true"]') ||
      /selected|active|playing/i.test(String(el.className || ''))
    );
    if (sel >= 0) return sel;
    return curIdx >= 0 ? curIdx : 0;
  };
  const realClick = (el) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    const opts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };
    try { el.focus && el.focus(); } catch {}
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((ev) => {
      try {
        el.dispatchEvent(ev.startsWith('pointer') ? new PointerEvent(ev, opts) : new MouseEvent(ev, opts));
      } catch {}
    });
    try { if (typeof el.click === 'function') el.click(); } catch {}
  };
  const activateItem = (target) => {
    if (!target) return;
    target.scrollIntoView({ block: 'center' });
    const prevTitle = getRightTitle();
    const cands = [
      target.querySelector('a, button, [role="button"], [tabindex="0"]'),
      target.querySelector('span[title], div[title], p, h3, h4'),
      target.querySelector('img'),
      target
    ].filter(Boolean);
    const uniq = [...new Set(cands)];
    let step = 0;
    const tryNext = () => {
      if (step > 0 && getRightTitle() && getRightTitle() !== prevTitle) return;
      if (step < uniq.length) {
        realClick(uniq[step]);
        step++;
        setTimeout(tryNext, 900);
      } else {
        try {
          target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
        } catch {}
      }
    };
    tryNext();
  };
  const tryPlay = () => {
    const found = findVideo();
    if (!found) return;
    const { v, doc } = found;
    if (v.paused && !v.ended) {
      v.play().catch(() => {
        const btn = doc.querySelector('button[aria-label*="播放"],button[aria-label*="Play"],button[aria-label*="再生"],button[title*="播放"],button[title*="Play"]');
        if (btn) realClick(btn);
      });
    }
  };
  const switchToNext = () => {
    const items = getItems();
    if (!items.length) return;
    curIdx = detectCurrentIdx(items);
    const nextIdx = curIdx + 1;
    if (nextIdx >= items.length) {
      textSpan.textContent = '✅ 全部 ' + items.length + ' 条已播完！';
      clearInterval(window.__listAutoNext);
      return;
    }
    cooldownUntil = Date.now() + 12000;
    activateItem(items[nextIdx]);
    curIdx = nextIdx;
    const nextTitle = cleanTitleLine(items[nextIdx] && items[nextIdx].innerText);
    if (nextTitle) signalLectureCopilot(nextTitle, 'auto-next');
    textSpan.textContent = '⏭ 正在切到第 ' + (nextIdx + 1) + '/' + items.length + ' 条…';
    setTimeout(tryPlay, 2800);
    setTimeout(tryPlay, 6000);
  };
  let badge = document.getElementById('__fishAutoNextBadge');
  if (badge) badge.remove();
  badge = document.createElement('div');
  badge.id = '__fishAutoNextBadge';
  badge.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:999999;display:flex;align-items:center;gap:8px;background:#0f172a;color:#4ade80;font:600 12px/1.4 system-ui;padding:6px 10px;border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,.45);';
  const textSpan = document.createElement('span');
  const nextBtn = document.createElement('button');
  nextBtn.textContent = '⏭ 下一讲';
  nextBtn.style.cssText = 'background:#2563eb;color:#fff;border:0;border-radius:5px;padding:2px 7px;font:600 11px system-ui;cursor:pointer;';
  nextBtn.onclick = (e) => { e.stopPropagation(); switchToNext(); };
  const stopBtn = document.createElement('button');
  stopBtn.textContent = '⏹';
  stopBtn.style.cssText = 'background:#334155;color:#fbbf24;border:0;border-radius:5px;padding:2px 6px;font:600 11px system-ui;cursor:pointer;';
  stopBtn.onclick = (e) => { e.stopPropagation(); clearInterval(window.__listAutoNext); textSpan.textContent = '⏹ 自动联播已停止'; textSpan.style.color = '#fbbf24'; };
  badge.append(textSpan, nextBtn, stopBtn);
  document.body.appendChild(badge);
  const fmt = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  const tick = () => {
    const items = getItems();
    const found = findVideo();
    if (!items.length) { textSpan.textContent = '⚠️ 未识别到左侧列表'; return; }
    curIdx = detectCurrentIdx(items);
    const rawRt = getRightRawTitle() || cleanTitleLine(items[curIdx] && items[curIdx].innerText);
    if (rawRt) signalLectureCopilot(rawRt, 'playing');
    if (!found) { textSpan.textContent = '⏳ 列表 ' + items.length + ' 条 · 等待播放器…' + (lastSignalStatus ? ' · ' + lastSignalStatus : ''); return; }
    const { v } = found;
    if (!v.__fishEndedBound) {
      v.__fishEndedBound = true;
      v.addEventListener('ended', () => setTimeout(tick, 400));
    }
    const dur = Number(v.duration) || 0, cur = Number(v.currentTime) || 0;
    const isEnded = v.ended || (dur > 15 && cur >= dur - 2.0);
    textSpan.textContent = '▶ 联播 v4 · 第 ' + (curIdx + 1) + '/' + items.length + ' 条 · ' + fmt(cur) + ' / ' + fmt(dur) + (lastSignalStatus ? ' · ' + lastSignalStatus : '');
    if (isEnded && Date.now() > cooldownUntil) {
      switchToNext();
    }
  };
  tick();
  window.__listAutoNext = setInterval(tick, 2000);
  console.log('✅ 自动联播 v4 已启动（HTTPS直连副驾驶 + 无.mp4标题识别 + 自动建新课页）！');
})();
