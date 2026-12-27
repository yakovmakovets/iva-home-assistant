import { defineTool } from "eve/tools";
import { invoke } from "../lib/invoke.ts";

export default defineTool({
  description:
    "Check status.access.readOnly first. Protected entities may only be read. Read/create/edit HA scripts or automations by editor ID. Edit with revision and full config.",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["script", "automation"] },
      operation: { type: "string", enum: ["get", "create", "edit"] },
      id: { type: "string" },
      revision: { type: "string" },
      config: { type: "object", additionalProperties: true },
    },
    required: ["kind", "operation", "id"],
    additionalProperties: false,
  },
  execute(input, context) {
    return invoke(
      "config",
      input as Record<string, unknown>,
      context.abortSignal,
    );
  },
});
