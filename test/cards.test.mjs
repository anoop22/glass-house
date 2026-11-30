import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCard, SHOW_DESCRIPTION } from "../house/cards.mjs";
import { COMPONENTS } from "../house/vendor/a2ui-check.mjs";

// Every component the show tool's description offers, written as the description says. If the
// description drifts from what A2UI accepts, this fails (a lesson from Sage).
const EVERY = [
  { id: "root", component: "Column", align: "stretch", justify: "start", children: ["title", "box", "row", "tabs"] },
  { id: "title", component: "Text", text: "### Pick a name", variant: "h3" },
  { id: "box", component: "Card", child: "inner" },
  { id: "inner", component: "Column", children: ["note", "agree", "pick", "much", "words", "when", "line", "pic"] },
  { id: "note", component: "Text", text: "Some **words**", variant: "caption" },
  { id: "agree", component: "CheckBox", label: "I agree", value: { path: "/agree" } },
  { id: "pick", component: "ChoicePicker", label: "Which", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], value: { path: "/pick" }, variant: "mutuallyExclusive", displayStyle: "chips" },
  { id: "much", component: "Slider", label: "How much", min: 0, max: 10, value: { path: "/much" } },
  { id: "words", component: "TextField", label: "Say", value: { path: "/words" }, variant: "longText" },
  { id: "when", component: "DateTimeInput", label: "When", value: { path: "/when" }, enableDate: true, enableTime: false },
  { id: "line", component: "Divider" },
  { id: "pic", component: "Image", url: "https://example.com/a.png", description: "a picture" },
  { id: "row", component: "Row", justify: "spaceBetween", align: "center", children: ["no", "yes"] },
  { id: "no", component: "Button", child: "noT", variant: "borderless", action: { event: { name: "answered", context: { answer: "no" } } } },
  { id: "noT", component: "Text", text: "No" },
  { id: "yes", component: "Button", child: "yesT", variant: "primary", action: { event: { name: "answered", context: { answer: "yes", pick: { path: "/pick" }, much: { path: "/much" } } } } },
  { id: "yesT", component: "Text", text: "Yes" },
  { id: "tabs", component: "Tabs", tabs: [{ title: "One", child: "t1" }, { title: "Two", child: "t2" }] },
  { id: "t1", component: "Text", text: "first" },
  { id: "t2", component: "Text", text: "second" },
];

test("every component the description offers is drawn", () => {
  const r = makeCard(EVERY, { agree: false, pick: ["a"], much: 5, words: "", when: "" });
  assert.deepEqual(r.problems, undefined);
  assert.ok(r.card.id);
  for (const c of new Set(EVERY.map((x) => x.component))) {
    assert.ok(COMPONENTS.includes(c), `${c} is in A2UI's catalogue`);
    assert.ok(SHOW_DESCRIPTION.includes(c), `${c} is in the description`);
  }
});

test("a broken card comes back with what to fix", () => {
  assert.match(makeCard([{ id: "top", component: "Column", children: ["t"] }, { id: "t", component: "Text", text: "x" }]).problems.join(), /root/);
  assert.match(makeCard([{ id: "root", component: "Column", children: ["t", "gone"] }, { id: "t", component: "Text", text: "x" }]).problems.join(), /gone/);
  assert.match(makeCard([{ id: "root", component: "Buttonish" }]).problems.join(), /Buttonish/);
  assert.match(makeCard([{ id: "root", component: "Text", text: "x", variant: "huge" }]).problems.join(), /variant/);
  assert.match(makeCard([{ id: "root", component: "Text", text: "x" }, { id: "root", component: "Text", text: "y" }]).problems.join(), /twice/);
  assert.match(makeCard("[not json").problems.join(), /JSON/);
  assert.match(makeCard([]).problems.join(), /non-empty/);
});

test("a list sent as a string, or wrapped with its data, is taken as meant", () => {
  const list = [{ id: "root", component: "Text", text: "hi" }];
  assert.ok(makeCard(JSON.stringify(list)).card);
  assert.deepEqual(makeCard({ components: list, data: { a: 1 } }).card.data, { a: 1 });
});

test("a button's action written as {name, context} or a bare name is put in A2UI's shape", () => {
  const list = (action) => [{ id: "root", component: "Button", child: "t", action }, { id: "t", component: "Text", text: "Go" }];
  assert.deepEqual(makeCard(list({ name: "picked", context: { choice: "A" } })).card.components[0].action, { event: { name: "picked", context: { choice: "A" } } });
  assert.deepEqual(makeCard(list("go")).card.components[0].action, { event: { name: "go" } });
});
