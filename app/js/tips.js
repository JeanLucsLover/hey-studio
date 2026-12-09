// Quick pop-ups: any element with data-tip shows its text in a box as soon as the mouse is over it (a title
// tooltip waits a second, and a cell's own box would cut it off). One box for the whole page, kept on screen.

let box = null, on = null;

function show(t) {
  on = t;
  box.textContent = t.dataset.tip;
  box.hidden = false;
  const r = t.getBoundingClientRect(), b = box.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left + r.width / 2 - b.width / 2, innerWidth - b.width - 8));
  const below = r.bottom + 6 + b.height <= innerHeight - 8;
  box.style.left = left + 'px';
  box.style.top = (below ? r.bottom + 6 : r.top - 6 - b.height) + 'px';
}

function hide() {
  on = null;
  if (box) box.hidden = true;
}

export function initTips() {
  box = document.createElement('div');
  box.className = 'tip-pop';
  box.setAttribute('role', 'tooltip');
  box.hidden = true;
  document.body.append(box);
  document.addEventListener('mouseover', (e) => {
    const t = e.target.closest?.('[data-tip]');
    if (t !== on) t ? show(t) : hide();
  });
  document.addEventListener('scroll', hide, true);
  document.addEventListener('mousedown', hide);
  document.addEventListener('keydown', hide);
  document.addEventListener('click', () => { if (on && !on.isConnected) hide(); }); // its row was redrawn
}
