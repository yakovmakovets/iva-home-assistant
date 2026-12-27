import { defineTool } from "eve/tools";
import { invoke } from "../lib/invoke.ts";

export default defineTool({
  description:
    "Read recent state changes for one HA entity, up to 200 changes over 1–168 hours.",
  inputSchema: {
    type: "object",
    properties: { entity_id: { type: "string" }, hours: { type: "integer" } },
    required: ["entity_id"],
    additionalProperties: false,
  },
  execute(input, context) {
    return invoke(
      "history",
      input as Record<string, unknown>,
      context.abortSignal,
    );
  },
});
