// Bundles A2UI (Apache-2.0, https://github.com/a2ui-project/a2ui) for the chat page and for the
// house, from the versions pinned in package.json's devDependencies. Run after changing them:
//   node tools/a2ui/build.mjs
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const banner = { js: "// A2UI 0.15.0 (@a2ui/lit, @a2ui/web_core), Apache-2.0; bundled by tools/a2ui/build.mjs. Do not edit." };
await build({ entryPoints: [join(root, "tools/a2ui/page-entry.mjs")], bundle: true, format: "esm", platform: "browser", target: "safari16", minify: true, legalComments: "none", banner, outfile: join(root, "page/vendor/a2ui.js") });
await build({ entryPoints: [join(root, "tools/a2ui/check-entry.mjs")], bundle: true, format: "esm", platform: "node", target: "node22", minify: true, legalComments: "none", banner, outfile: join(root, "house/vendor/a2ui-check.mjs") });
for (const d of ["page/vendor", "house/vendor"]) {
  mkdirSync(join(root, d), { recursive: true });
  copyFileSync(join(root, "node_modules/@a2ui/web_core/LICENSE"), join(root, d, "A2UI-LICENSE"));
}
console.log("built page/vendor/a2ui.js and house/vendor/a2ui-check.mjs");
