// pi extension loaded by the house: the show tool (DREAM 13). pi writes a card as a flat A2UI
// component list; the house checks it with A2UI's own processor and catalogue (../cards.mjs) and
// returns every problem as the tool's error, so the model fixes the list in the same turn. A good
// card goes to the chat in the result's details (so it is also in the session file), and the page
// draws it with A2UI's renderer. A tapped button comes back as Anoop's next message.
import { Type } from "typebox";
import { makeCard, SHOW_DESCRIPTION } from "../cards.mjs";

export default function (pi: any) {
  pi.registerTool({
    name: "show",
    label: "Show",
    description: SHOW_DESCRIPTION,
    parameters: Type.Object({
      components: Type.Array(Type.Record(Type.String(), Type.Any()), { description: 'the flat list of A2UI components; one has id "root"' }),
      data: Type.Optional(Type.Record(Type.String(), Type.Any(), { description: "starting values for the card's inputs, by path name" })),
    }),
    async execute(_id: string, p: any) {
      const r: any = makeCard(p.components, p.data);
      if (r.problems) throw new Error(`The card was not shown. Fix these and call show again:\n- ${r.problems.join("\n- ")}`);
      // the run ends here; his tap comes back as his next message
      return {
        content: [{ type: "text", text: "Shown to Anoop. His answer comes back as his next message." }],
        details: { card: r.card },
        terminate: true,
      };
    },
  });
}
