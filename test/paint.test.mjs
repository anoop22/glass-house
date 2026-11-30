// Drawing a view he may be reading (page/paint.js): written only when what it shows changed, and
// then he stays where he was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { paint } from "../page/paint.js";

// a view as far as paint sees it: writing its HTML makes new children and may move the scroll
function view() {
  let html = "";
  return {
    scrollTop: 0,
    firstChild: null,
    writes: 0,
    get innerHTML() {
      return html;
    },
    set innerHTML(h) {
      html = h;
      this.writes++;
      this.firstChild = { made: this.writes };
      this.scrollTop = 0; // as a browser may, when the content goes
    },
  };
}

test("a view drawn again with the same content is left alone, scroll and all", () => {
  const el = view();
  assert.equal(paint(el, "<div class=open>the report</div>"), true);
  el.scrollTop = 420; // he scrolled down the message
  for (let i = 0; i < 10; i++) assert.equal(paint(el, "<div class=open>the report</div>"), false);
  assert.equal(el.writes, 1);
  assert.equal(el.scrollTop, 420);
});

test("a view whose content changed is written, and he stays where he was", () => {
  const el = view();
  paint(el, "<p>one</p>");
  el.scrollTop = 300;
  assert.equal(paint(el, "<p>one</p><p>two</p>"), true);
  assert.equal(el.writes, 2);
  assert.equal(el.scrollTop, 300);
});

test("a view something else wrote is drawn again, even with the HTML paint last wrote", () => {
  const el = view();
  paint(el, "<p>the list</p>");
  el.innerHTML = "<div class=none>Can't reach the house just now.</div>";
  assert.equal(paint(el, "<p>the list</p>"), true);
  assert.equal(el.innerHTML, "<p>the list</p>");
});
