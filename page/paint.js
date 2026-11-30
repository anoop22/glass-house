// Drawing a view he may be in the middle of reading (Mail, an open message, the Log). The house tells
// every page when something may have changed, and timers draw some views again; a view was rebuilt
// from scratch each time, even when nothing in it had changed. On the phone that put an open message
// back at its top under his finger, about three times a second (30 Nov: "unable to scroll it
// properly, it's stuttering"), and a rebuild stops a flick in mid-scroll.
//
// A view is written only when what it shows changed, and then he stays where he was. Something else
// that writes the view itself (a kept copy shown at start, "Can't reach the house") is noticed, so
// the next paint draws it again.
const drawn = new WeakMap();

// Returns true when the view was written.
export function paint(el, html) {
  const last = drawn.get(el);
  if (last && last.html === html && last.first === el.firstChild) return false;
  const at = el.scrollTop;
  el.innerHTML = html;
  el.scrollTop = at;
  drawn.set(el, { html, first: el.firstChild });
  return true;
}
