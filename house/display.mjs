// What the app shows (24 Nov, Anoop: "Make token counting optional that i can enable when i need").
// One setting, off by default: whether token counts, costs, estimates and plan-limit figures show
// anywhere (the chat, plan cards, Watches, the live view, research reports, pi's own words). The
// counting itself never stops: the ledger, the wallet, the daily allowance and the plan-limit checks
// run the same either way. Kept in the house's data folder so the Mac and the phone share it.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = (data) => join(data, "display.json");
export function readDisplay(data) {
  try {
    if (existsSync(file(data))) return { showSpend: JSON.parse(readFileSync(file(data), "utf8")).showSpend === true };
  } catch {}
  return { showSpend: false };
}
export function writeDisplay(data, change) {
  const d = { ...readDisplay(data), ...(change.showSpend != null ? { showSpend: !!change.showSpend } : {}) };
  writeFileSync(file(data) + ".tmp", JSON.stringify(d) + "\n");
  renameSync(file(data) + ".tmp", file(data));
  return d;
}
// For pi, when the numbers are off: say none of them unless he asks.
export const QUIET_SPEND =
  "Anoop has token and spend numbers turned off in his app. Don't put token counts, costs, estimates in tokens or plan-limit percentages in what you say or send him (chat, mail, reports), unless he asks for them or a limit is stopping the work. The house still counts everything.";
