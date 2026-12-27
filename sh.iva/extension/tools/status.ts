import { defineTool } from "eve/tools";
import { invoke } from "../lib/invoke.ts";

export default defineTool({
  description:
    "Read HA version, permissions and read-only devices with reasons. Check access.readOnly before drafting scripts or automations.",
  inputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
  execute(input, context) {
    return invoke(
      "status",
      input as Record<string, unknown>,
      context.abortSignal,
    );
  },
});
