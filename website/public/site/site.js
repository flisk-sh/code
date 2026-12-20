// The first picture (real screenshots of the app in each state) and the Copy buttons.
document.documentElement.classList.add('js');

const stage = document.getElementById('stage');
const shot = document.getElementById('shot');
const small = stage.querySelector('source');
const say = document.querySelector('.say');
const STATES = {
  waiting: ['Press Approve or Deny.', 'Flisk Code has stopped to ask. A card shows the exact change to index.html, with Approve and Deny buttons.'],
  approved: ['The file changed. Press Undo.', 'After Approve: the opening hours are in index.html, and the finished step has an Undo button.'],
  denied: ['Nothing was written.', 'After Deny: the step is marked Not run, and the agent says it changed nothing.'],
  undone: ['The file is back as it was.', 'After Undo: the app says Changes undone.'],
};
say.dataset.state = 'waiting';

function show(state) {
  const [status, alt] = STATES[state];
  stage.dataset.state = say.dataset.state = state;
  small.srcset = `/site/media/phone-${state}.webp`;
  shot.src = `/site/media/window-${state}.webp`;
  shot.alt = alt;
  document.getElementById('status').textContent = status;
  stage.classList.remove('changed');
  void stage.offsetWidth;
  stage.classList.add('changed');
}

// The other pictures are fetched only once someone reaches for the buttons.
let warm = false;
const warmUp = () => {
  if (warm) return;
  warm = true;
  const size = matchMedia('(max-width: 1099px)').matches ? 'phone' : 'window';
  for (const state of ['approved', 'denied', 'undone']) new Image().src = `/site/media/${size}-${state}.webp`;
};
stage.addEventListener('pointerenter', warmUp);
stage.addEventListener('focusin', warmUp);

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const state = button.dataset.set;
  if (state) {
    show(state);
    // The pressed button is now gone: keep keyboard users on the next one.
    const next = { approved: '.undo', denied: '.again', undone: '.again', waiting: '.approve' }[state];
    document.querySelector(next).focus({ preventScroll: true });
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
