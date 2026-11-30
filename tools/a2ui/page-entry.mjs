// The chat page's card renderer: A2UI's own Lit renderer and basic catalogue (v0.9), bundled
// once by tools/a2ui/build.mjs into page/vendor/a2ui.js so the page loads nothing from the web.
import { MessageProcessor, STRICT_VALIDATION, injectBasicCatalogStyles } from "@a2ui/web_core/v0_9";
import { basicCatalog } from "@a2ui/lit/v0_9";
import "@a2ui/lit";

let styled = false;

// Draw one card (a show call's details.card) into `host`. A tap on a button calls onAction with
// the action's name and its context, resolved from the card's inputs at that moment.
export function drawCard(host, card, onAction) {
  if (!styled) {
    injectBasicCatalogStyles(document);
    styled = true;
  }
  const problems = [];
  const processor = new MessageProcessor([basicCatalog], (a) => onAction({ name: a.name, context: a.context || {} }), {
    validationConfig: STRICT_VALIDATION,
    reportErrorsOnly: true,
    errorHandler: (e) => problems.push(e.error?.message || String(e)),
  });
  processor.processMessages([
    { version: "v0.9", createSurface: { surfaceId: card.id, catalogId: basicCatalog.id, sendDataModel: true } },
    { version: "v0.9", updateComponents: { surfaceId: card.id, components: card.components } },
    ...(card.data && Object.keys(card.data).length ? [{ version: "v0.9", updateDataModel: { surfaceId: card.id, path: "/", value: card.data } }] : []),
  ]);
  const surface = processor.model.getSurface(card.id);
  if (!surface || problems.length) return { problems };
  const el = document.createElement("a2ui-surface");
  el.surface = surface;
  host.replaceChildren(el);
  return { problems, el };
}
