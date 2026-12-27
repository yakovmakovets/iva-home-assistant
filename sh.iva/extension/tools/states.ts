import { defineTool } from "eve/tools";
import { invoke } from "../lib/invoke.ts";

export default defineTool({
  description:
    "Search or read HA entities. Check read_only and read_only_reason before actions. Results paginated by 50.",
  inputSchema: {
    type: "object",
    properties: {
      entity_id: { type: "string" },
      query: { type: "string" },
      offset: { type: "integer" },
    },
    required: [],
    additionalProperties: false,
  },
  execute(input, context) {
    return invoke(
      "states",
      input as Record<string, unknown>,
      context.abortSignal,
    );
  },
});
