// gel:shared voice-mic/voice-mic.js c0c5ede9
// The microphone of a search box: a person talks, and it types (flisk-sh/flisk-inference ADR 0010). It never sends the search.
//   <form><input name="q"><button type="button" data-voice-mic hidden aria-label="Talk">icon</button></form>
//   <script src="/voice-mic.js" defer></script>
// The page's Content-Security-Policy needs  frame-src https://inference.flisk.si  and its Permissions-Policy, if it has one, needs
//   microphone=(self "https://inference.flisk.si"). A page in a frame of another Flisk page also needs  allow="microphone; autoplay"  there.
// On the button, all optional:
//   data-voice-mic="#id"      the box to write in; without it, the first text box of the form
//   data-voice-say="#id"      where to say what happens; without it, a small note under the form
//   data-voice-lang="uk"      the language; without it, the page's
//   data-voice-words='{...}'  the phrases of WORDS below in the page's language, by their English text
//   data-voice-live           also one "input" event for each new word, for a box whose value a framework holds (React)
// A button that appears later, or a box that is not an <input>: window.voiceMic(button, box), where box is an element or an
// object with value, focus, addEventListener, dispatchEvent and getBoundingClientRect.
// Nothing loads before the first press. Then a frame of Inference opens, which listens and answers with words: this page never gets the
// sound. The words so far are only shown; the box gets one "input" event at the end, so a page does not search for half a sentence.
(() => {
  const VOICE = 'https://inference.flisk.si';
  const FROM = 'flisk-voice';
  const WORDS = {
    talk: 'Talk', stop: 'Stop', opening: 'Opening the microphone…', device: 'Listening. Your voice stays on this device.',
    server: 'Listening. Flisk writes it down and does not keep the sound.', tap: 'Your browser wants one more tap:', writing: 'Writing…',
    nothing: 'I heard nothing. Press and try again.', cut: 'The last part is missing.', blocked: 'The microphone is blocked. Allow it for this site in your browser.',
    no_microphone: 'No microphone was found.', used_up: 'Voice is busy now. Try again in a minute.', failed: 'That did not work. Press again.',
  };
  let now = null, count = 0; // one recording at a time on a page

  function wire(button, given) {
    const form = button.closest('form');
    const box = given || (button.dataset.voiceMic ? document.querySelector(button.dataset.voiceMic) : form?.querySelector('input[name=q],input[type=search],input[type=text],textarea'));
    if (!box || button.dataset.voiceWired) return;
    button.dataset.voiceWired = 'true';
    // Through the element's own setter: React notes a value set the plain way and then ignores the "input" event.
    const own_value = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value')?.set;
    const put = (text) => { if (own_value) own_value.call(box, text); else box.value = text; };
    const announce = () => box.dispatchEvent(new Event('input', { bubbles: true }));
    let words = {};
    try { words = JSON.parse(button.dataset.voiceWords || '{}'); } catch { /* English then */ }
    const w = (key) => words[WORDS[key]] || WORDS[key];

    const own = button.dataset.voiceSay && document.querySelector(button.dataset.voiceSay);
    const note = own || document.createElement('div');
    const line = document.createElement('span');
    line.setAttribute('role', 'status');
    note.append(line);
    note.hidden = true;
    if (!own) {
      note.style.cssText = 'position:absolute;z-index:60;max-width:min(420px,calc(100vw - 32px));box-sizing:border-box;padding:8px 14px;border-radius:12px;background:#1f2328;color:#fff;font-size:14px;line-height:1.4';
      document.body.append(note);
    }

    let frame = null, opened = null, isReady = false;
    const tell = (m) => { if (isReady) frame.contentWindow.postMessage(m, VOICE); };
    const hideFrame = () => { if (frame) frame.style.cssText = 'border:0;width:0;height:0;position:absolute'; };
    /** The frame, made at the first press and kept. False: it does not answer (no network, or a blocker). */
    const open = () => {
      opened ??= new Promise((ok) => {
        frame = document.createElement('iframe');
        frame.title = 'Voice';
        frame.allow = 'microphone; autoplay';
        frame.src = `${VOICE}/voice/frame`;
        hideFrame();
        const late = setTimeout(() => { removeEventListener('message', listen); frame.remove(); opened = null; ok(false); }, 10_000);
        const listen = (e) => {
          if (e.source !== frame.contentWindow || e.origin !== VOICE || e.data?.from !== FROM) return;
          if (e.data.ev === 'ready') { clearTimeout(late); isReady = true; ok(true); }
          else if (now && e.data.id === now.id) now.hear(e.data);
        };
        addEventListener('message', listen);
        frame.onload = () => frame.contentWindow.postMessage({ cmd: 'status', lang: 'en' }, VOICE);
        note.append(frame);
      });
      return opened;
    };
    let timer = 0;
    const say = (text, seconds = 0) => {
      clearTimeout(timer);
      line.textContent = text;
      note.hidden = !text;
      if (text && !own) {
        const at = (form || box).getBoundingClientRect();
        note.style.left = `${Math.max(16, at.left + scrollX)}px`;
        // A box at the foot of the window has no room under it.
        note.style.top = `${(at.bottom + 72 > innerHeight ? at.top - 56 : at.bottom + 8) + scrollY}px`;
      }
      if (seconds) timer = setTimeout(() => say(''), seconds * 1000);
    };
    const look = (on) => {
      button.setAttribute('aria-pressed', String(on));
      button.setAttribute('aria-label', w(on ? 'stop' : 'talk'));
      button.title = w(on ? 'stop' : 'talk');
    };
    const end = (text, seconds) => { now = null; hideFrame(); look(false); say(text, seconds); };

    async function start() {
      const before = box.value;
      let last = before; // what the box holds because of us
      const write = (text) => { put(last = [before.trim(), text].filter(Boolean).join(' ')); box.scrollLeft = box.scrollWidth; };
      const back = () => { put(before); if (live) announce(); };
      const me = now = { id: String(++count), button, cancel: () => { tell({ cmd: 'cancel' }); back(); end(''); } };
      me.hear = (m) => {
        // The page changed the box itself (a button that clears it, a chosen suggestion): that stays, and we stop.
        if (box.value !== last) return drop();
        if (m.ev === 'listening') { hideFrame(); say(w(m.where === 'device' ? 'device' : 'server')); }
        else if (m.ev === 'tap') { say(w('tap')); frame.style.cssText = 'border:0;display:block;width:100%;height:44px;margin-top:8px;border-radius:8px'; }
        else if (m.ev === 'partial') { write(m.text); if (live) announce(); }
        else if (m.ev === 'writing') say(w('writing'));
        else if (m.ev === 'error') { back(); end(w(m.code in WORDS ? m.code : 'failed'), 8); }
        else if (m.ev === 'final') {
          write(m.text);
          end(m.text ? (m.cut ? w('cut') : '') : w('nothing'), 5);
          if (m.text) announce();
          box.focus();
        }
      };
      look(true);
      say(w('opening'));
      const works = await open();
      if (now !== me) return;
      if (!works) end(w('failed'), 8);
      else tell({ cmd: 'start', id: me.id, lang: button.dataset.voiceLang || document.documentElement.lang, download: true });
    }
    const live = 'voiceLive' in button.dataset;
    const isMine = () => now?.button === button;
    /** Stops, and leaves the box as it is. */
    const drop = () => { if (isMine()) { tell({ cmd: 'cancel' }); end(''); } };

    button.addEventListener('click', () => {
      if (isMine() && isReady) { tell({ cmd: 'stop' }); return; }
      const wasMine = isMine();
      now?.cancel(); // this one while it still opens, or another microphone of this page
      if (!wasMine) void start();
    });
    // Somebody who types or sends the form has changed their mind: what they typed stays.
    box.addEventListener('input', (e) => { if (e.isTrusted) drop(); });
    form?.addEventListener('submit', drop);
    // A page may answer Enter itself, and then no "submit" comes.
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') drop(); });
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && isMine()) now.cancel(); });
    look(false);
    button.hidden = false;
    return drop;
  }
  // Without a microphone in reach (an old browser, a page without https) the button stays hidden.
  if (!navigator.mediaDevices?.getUserMedia) return;
  window.voiceMic = wire;
  for (const b of document.querySelectorAll('[data-voice-mic]')) wire(b);
})();
