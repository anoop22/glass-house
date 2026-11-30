// The house's card check: the same A2UI processor and basic catalogue (v0.9) the page draws with,
// with strict rules, run once off screen. Bundled by tools/a2ui/build.mjs into
// house/vendor/a2ui-check.mjs, so the house in its computer needs no extra packages.
import { MessageProcessor, STRICT_VALIDATION, basicCatalog } from "@a2ui/web_core/v0_9";

export const CATALOG_ID = basicCatalog.id;
export const COMPONENTS = [...basicCatalog.components.keys()];

// Every problem A2UI finds, as plain sentences; none means the page will draw it.
export function checkCard(components, data) {
  const problems = [];
  const id = "check";
  const processor = new MessageProcessor([basicCatalog], () => {}, {
    validationConfig: STRICT_VALIDATION,
    reportErrorsOnly: true,
    errorHandler: (e) => problems.push(e.error?.message || String(e)),
  });
  try {
    processor.processMessages([
      { version: "v0.9", createSurface: { surfaceId: id, catalogId: basicCatalog.id, sendDataModel: true } },
      { version: "v0.9", updateComponents: { surfaceId: id, components } },
      ...(data && Object.keys(data).length ? [{ version: "v0.9", updateDataModel: { surfaceId: id, path: "/", value: data } }] : []),
    ]);
  } catch (e) {
    problems.push(e.message);
  }
  return problems;
}
