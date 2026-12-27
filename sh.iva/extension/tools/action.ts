import { defineTool } from "eve/tools";
import { invoke } from "../lib/invoke.ts";

export default defineTool({
  description:
    "Run an allowed HA action on one entity by user request. Respect read_only_reason. Never bypass a blocked action via scripts or shell.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string" },
      entity_id: { type: "string" },
      data: { type: "object", additionalProperties: true },
    },
    required: ["action", "entity_id"],
    additionalProperties: false,
  },
  execute(input, context) {
    return invoke(
      "action",
      input as Record<string, unknown>,
      context.abortSignal,
    );
  },
});
