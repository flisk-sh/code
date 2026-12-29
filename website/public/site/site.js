// The front page: the moving first screen, the real pictures of the app, the modes, and the Copy buttons.
// Everything a visitor reads is in index.html. Without this script the page still says all of it.
document.documentElement.classList.add('js');
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)');
const still = () => REDUCED.matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const press = (all, one) => all.forEach((b) => b.setAttribute('aria-pressed', b === one));
const once = (el, run, threshold = 0.3) => {
  const o = new IntersectionObserver(([e]) => { if (e.isIntersecting) { o.disconnect(); run(); } }, { threshold });
  o.observe(el);
};

// ---- first screen: one step after another. A step that asks stops at the tile until there is a yes.
{
  const stage = $('#stage'), svg = $('.wires', stage), canvas = $('#tile'), you = $('#you'), key = $('#key'), yes = $('#yes'), say = $('#say'), pause = $('#pause');
  const rows = $$('.kind', stage), leds = rows.map((r) => $('.led', r));
  const color = rows.map((r) => r.parentElement.style.getPropertyValue('--c'));
  let tile = null, turn = 0, paused = false, seen = true;

  for (const box of $$('.drift', stage)) {
    const chips = [...box.children], row = document.createElement('div');
    for (let n = 0; n < 4; n++) row.append(...chips.map((c) => c.cloneNode(true))); // two equal halves, each wider than the box
    row.style.setProperty('--t', `${chips.length * 11}s`);
    box.replaceChildren(row);
  }

  const add = (c) => {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    if (c) { p.setAttribute('class', 'on'); p.style.setProperty('--c', c); }
    svg.append(p);
    return p;
  };
  const line = add(), wires = rows.map(() => add());
  const draw = () => {
    const o = svg.getBoundingClientRect();
    const at = (e) => { const r = e.getBoundingClientRect(); return { l: r.left - o.left, r: r.right - o.left, b: r.bottom - o.top, x: r.left - o.left + r.width / 2, y: r.top - o.top + r.height / 2 }; };
    const a = at(you), c = at(canvas), w = c.r - c.l;
    line.setAttribute('d', `M${a.r} ${a.y}L${c.l + w * 0.2} ${a.y}`);
    leds.forEach((led, i) => {
      const e = at(led);
      if (e.l > c.r - w * 0.25) {
        const x = c.r - w * 0.2, m = (e.l - x) * 0.55;
        wires[i].setAttribute('d', `M${x} ${c.y}C${x + m} ${c.y} ${e.l - m - 8} ${e.y} ${e.l - 8} ${e.y}`);
      } else { // one column: down the left edge, then into the row
        const x = e.l - 17, y = c.b - w * 0.1;
        wires[i].setAttribute('d', `M${c.x} ${y}C${c.x} ${y + 46} ${x} ${y + 4} ${x} ${y + 64}L${x} ${e.y - 11}Q${x} ${e.y} ${x + 11} ${e.y}`);
      }
    });
  };
  new ResizeObserver(draw).observe(stage);
  document.fonts?.ready.then(draw).catch(console.error);

  // A short bright dash that runs along a wire.
  const send = (path, c, live, ms) => new Promise((done) => {
    const n = path.getTotalLength(), L = 34, dash = add(c), t0 = performance.now();
    dash.classList.add('dash');
    dash.setAttribute('d', path.getAttribute('d'));
    dash.style.strokeDasharray = `0 ${n}`;
    const step = (now) => {
      const k = Math.min(1, Math.max(0, now - t0) / ms), e = k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2;
      if (k === 1 || !live()) { dash.remove(); done(); return; }
      dash.style.strokeDasharray = `${L} ${n + L}`;
      dash.style.strokeDashoffset = L - e * (n + L);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  const light = (i) => {
    rows.forEach((r, n) => r.classList.toggle('on', n === i));
    wires.forEach((w, n) => { w.setAttribute('class', n === i ? 'on' : ''); w.style.setProperty('--c', color[n]); });
    if (i >= 0) svg.append(wires[i]);
  };
  const tell = (i, what) => {
    say.style.setProperty('--c', color[i]);
    const b = document.createElement('b');
    b.textContent = `${$('.nm', rows[i]).firstChild.textContent}:`;
    say.replaceChildren(b, ` ${what}`);
  };
  const asks = (i) => rows[i].dataset.does === 'asks';
  const card = (state) => { yes.className = `yes ${state}`; yes.textContent = state === 'up said' ? 'Yes' : 'Your yes?'; };

  const held = () => document.hidden || paused || !seen;
  const go = async (first) => {
    const id = ++turn, live = () => turn === id;
    card('');
    tile?.hold(false);
    if (still()) { light(first); tell(first, asks(first) ? 'waits for your yes' : 'runs on its own'); return; }
    for (let i = first; live(); i = (i + 1) % rows.length) {
      while (held() && live()) await wait(300);
      if (!live()) return;
      light(-1);
      you.classList.add('hit'); await wait(110); you.classList.remove('hit');
      key.classList.add('hit'); await send(line, color[i], live, 520); key.classList.remove('hit');
      if (!live()) return;
      if (asks(i)) {
        tile?.hold(true); card('up'); tell(i, 'waits for your yes');
        await wait(1500); if (!live()) return;
        card('up said'); tile?.hold(false); tell(i, 'you said yes, so it runs');
        await wait(450); if (!live()) return;
      } else tell(i, 'runs on its own');
      tile?.kick();
      await wait(150);
      await send(wires[i], color[i], live, 620); if (!live()) return;
      card(''); light(i);
      await wait(i === first ? 2400 : 1500);
    }
  };
  rows.forEach((r, i) => r.addEventListener('click', () => { if (paused) pause.click(); go(i).catch(console.error); }));
  pause.addEventListener('click', () => {
    paused = !paused;
    stage.classList.toggle('paused', paused);
    pause.textContent = paused ? 'Play' : 'Pause';
    tile?.pause(paused);
  });
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; }).observe(stage);
  const motion = () => { pause.hidden = still(); go(rows.findIndex((_, i) => asks(i))).catch(console.error); };
  REDUCED.addEventListener('change', motion);
  draw();
  motion();

  // The 3D library is large, so it is fetched after the page is there. Until then, and without WebGL, the icon stands in.
  const load = (src) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s); });
  const later = async () => {
    try {
      await load('/site/vendor/three.min.js');
      await load('/site/tile.js');
      tile = window.fliskTile(canvas, REDUCED);
      if (tile) { canvas.classList.add('ready'); tile.pause(paused); }
    } catch { /* the icon stays */ }
  };
  if (document.readyState === 'complete') later().catch(console.error); else addEventListener('load', later);
}

// ---- real screenshots of the app in each state
const box = $('#shotbox'), shot = $('#shot'), small = $('source', box);
const STATES = {
  waiting: ['Press Approve or Deny in the picture.', 'Flisk Code has stopped to ask. A card shows the exact change to index.html, with Approve and Deny buttons.'],
  approved: ['The file changed. Press Undo.', 'After Approve: the opening hours are in index.html, and the finished step has an Undo button.'],
  denied: ['Nothing was written.', 'After Deny: the step is marked Not run, and the agent says it changed nothing.'],
  undone: ['The file is back as it was.', 'After Undo: the app says Changes undone.'],
};
function show(state) {
  const [status, alt] = STATES[state];
  box.dataset.state = state;
  small.srcset = `/site/media/phone-${state}.webp`;
  shot.src = `/site/media/window-${state}.webp`;
  shot.alt = alt;
  $('#status').textContent = status;
  box.classList.remove('changed');
  void box.offsetWidth;
  box.classList.add('changed');
}
// The other pictures are fetched only once someone reaches for the buttons.
let warm = false;
const warmUp = () => {
  if (warm) return;
  warm = true;
  const size = matchMedia('(max-width: 760px)').matches ? 'phone' : 'window';
  for (const state of ['approved', 'denied', 'undone']) new Image().src = `/site/media/${size}-${state}.webp`;
};
box.addEventListener('pointerenter', warmUp);
box.addEventListener('focusin', warmUp);

// ---- modes: one table at a time, its lines filling one after another
{
  const buttons = $$('#jobs button'), tables = $$('.table');
  tables.forEach((t) => $$('li', t).forEach((li, i) => li.style.setProperty('--i', i)));
  const open = (b) => {
    press(buttons, b);
    tables.forEach((t) => { t.hidden = t.id !== `mode-${b.dataset.mode}`; t.classList.toggle('play', !t.hidden); });
  };
  buttons.forEach((b) => b.addEventListener('click', () => open(b)));
  open(buttons[0]);
  tables[0].classList.remove('play');
  once($('#board'), () => tables.forEach((t) => t.classList.toggle('play', !t.hidden)));
}

once($('#duo'), () => $('#duo').classList.add('seen'), 0.5);

// ---- commands that ask in every mode, typed one after another
{
  const term = $('#term'), cmd = $('#cmd'), list = term.dataset.asks.split('|');
  let seen = false;
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; }).observe(term);
  const idle = () => still() || !seen || document.hidden;
  const type = async () => {
    for (let i = 1; term.isConnected; i = (i + 1) % list.length) {
      await wait(2600);
      while (idle()) await wait(500);
      for (let n = 1; n <= list[i].length; n++) { cmd.textContent = list[i].slice(0, n); await wait(34); }
    }
  };
  type().catch(console.error);
}

// ---- ways to install, as tabs
{
  const tabs = $('#tabs'), ways = $$('.way');
  tabs.append(...ways.map((w) => Object.assign(document.createElement('button'), { type: 'button', textContent: w.dataset.tab })));
  const buttons = $$('button', tabs);
  const open = (n) => { press(buttons, buttons[n]); ways.forEach((w, i) => { w.hidden = i !== n; }); };
  buttons.forEach((b, i) => b.addEventListener('click', () => open(i)));
  tabs.hidden = false;
  open(0);
  // A download button also shows what to do with the file.
  $$('[data-get]').forEach((a) => a.addEventListener('click', () => { open(0); $('#install').scrollIntoView(); }));
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const state = button.dataset.set;
  if (state) {
    show(state);
    // The pressed button is now gone: keep keyboard users on the next one.
    const next = { approved: '.undo', denied: '.again', undone: '.again', waiting: '.approve' }[state];
    $(next).focus({ preventScroll: true });
    return;
  }
  if (button.hasAttribute('data-copy')) {
    try {
      await navigator.clipboard.writeText(button.previousElementSibling.textContent);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select it';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1600);
  }
});
