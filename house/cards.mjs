// Cards (DREAM 13): an answer as a small interface, written by the model as an A2UI component list
// and drawn by the chat page with A2UI's own renderer, so no model-written code ever runs. Proven
// in Sage first (trench-radio-avatar, TrenchRadio/Widgets/): one show tool taking a flat list,
// wrapped by the app, checked once, errors returned so the model fixes it in the same turn.
//
// The check is A2UI's own (house/vendor/a2ui-check.mjs, the same catalogue the page draws with,
// strict rules), plus the shape a model gets wrong before A2UI can even look.
import { randomUUID } from "node:crypto";
import { checkCard as a2uiCheck } from "./vendor/a2ui-check.mjs";

// What the model reads: the format once, then one line per component, as in Sage.
export const SHOW_DESCRIPTION = `Show Anoop a card in the chat instead of only words: choices to pick from, a yes or no, a slider, a short form. Plain text stays the default; use a card only when it is easier for him to answer by tapping. He sees it on the Mac and on his phone. After showing a card, stop: his tap comes back to you as his next message, like "[picked - choice: B]".

A card is a flat list of A2UI v0.9 components linked by id; exactly one has id "root". Each is {"id", "component", ...its properties}; use only these:
- Column / Row: "children": [ids], "align": start|center|end|stretch, "justify": start|center|end|spaceBetween
- Card: "child": id (a framed box)
- Text: "text" (markdown), "variant": h1|h2|h3|h4|h5|body|caption
- Button: "child": id of a Text, "variant": default|primary|borderless, "action": the event it sends, with "context" inside "event", e.g. {"event": {"name": "picked", "context": {"choice": "B", "amount": {"path": "/x"}}}}
- CheckBox: "label", "value": {"path": "/x"}
- ChoicePicker: "label", "options": [{"label","value"}], "value": {"path": "/x"} (holds a list), "variant": mutuallyExclusive|multipleSelection, "displayStyle": checkbox|chips
- Slider: "label", "min", "max", "value": {"path": "/x"}
- TextField: "label", "value": {"path": "/x"}, "variant": shortText|longText|number
- DateTimeInput: "label", "value": {"path": "/x"}, "enableDate", "enableTime"
- Divider; Image: "url", "description"; Tabs: "tabs": [{"title", "child": id}]
Inputs keep their values in the card's data at a path; give starting values in data (e.g. {"x": 5}). A button's context can send them back with {"path": "/x"}.`;

// A model sometimes sends the list as a JSON string, or the whole card as {components, data}.
export function parseCard(components, data) {
  let c = components;
  let d = data;
  if (typeof c === "string") {
    try {
      c = JSON.parse(c);
    } catch (e) {
      return { problems: [`components is not valid JSON: ${e.message}`] };
    }
  }
  if (c && !Array.isArray(c) && Array.isArray(c.components)) {
    d ??= c.data;
    c = c.components;
  }
  if (typeof d === "string") {
    try {
      d = JSON.parse(d);
    } catch (e) {
      return { problems: [`data is not valid JSON: ${e.message}`] };
    }
  }
  if (!Array.isArray(c) || !c.length) return { problems: ["components must be a non-empty list of components"] };
  const problems = [];
  c.forEach((x, i) => {
    if (!x || typeof x !== "object" || Array.isArray(x)) problems.push(`component ${i} is not an object`);
    else {
      if (typeof x.id !== "string" || !x.id) problems.push(`component ${i} has no "id"`);
      if (typeof x.component !== "string") problems.push(`component ${i}${x.id ? ` (${x.id})` : ""} has no "component" name`);
    }
  });
  // A button's action written as {"name", "context"} or as a bare name means one thing; GLM writes
  // both (as it did in Sage), so they are put in A2UI's shape rather than costing a retry.
  c = c.map((x) => {
    const a = x?.action;
    if (typeof a === "string" && a) return { ...x, action: { event: { name: a } } };
    if (a && typeof a === "object" && !a.event && !a.functionCall && typeof a.name === "string") {
      const { name, context, ...rest } = a;
      return { ...x, action: { ...rest, event: { name, ...(context ? { context } : {}) } } };
    }
    return x;
  });
  const ids = c.map((x) => x?.id).filter(Boolean);
  for (const dup of new Set(ids.filter((v, i) => ids.indexOf(v) !== i))) problems.push(`the id "${dup}" is used twice`);
  if (d != null && (typeof d !== "object" || Array.isArray(d))) problems.push("data must be an object");
  return { components: c, data: d || {}, problems };
}

// The card the page will draw, or the problems that stop it, in words a model can act on.
export function makeCard(components, data) {
  const p = parseCard(components, data);
  if (p.problems.length) return { problems: p.problems };
  // A2UI stops at the first problem; the links between components are checked here too, so a
  // model can fix them all in one go
  const have = new Set(p.components.map((x) => x.id));
  const links = [];
  if (!have.has("root")) links.push('no component has the id "root"');
  for (const x of p.components) {
    const refs = [...(Array.isArray(x.children) ? x.children : []), ...(typeof x.child === "string" ? [x.child] : []), ...(Array.isArray(x.tabs) ? x.tabs.map((t) => t?.child) : [])];
    for (const r of refs) if (typeof r === "string" && !have.has(r)) links.push(`${x.id} points to "${r}", which is not in the list`);
  }
  const problems = [...new Set([...links, ...a2uiCheck(p.components, p.data)])];
  if (problems.length) return { problems };
  return { card: { id: randomUUID(), components: p.components, data: p.data } };
}
