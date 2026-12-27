import { defineTool } from "eve/tools";
import { invoke } from "../lib/invoke.ts";

export default defineTool({
  description:
    "List HA runs for an editor ID or read the trace of one run with run_id.",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["script", "automation"] },
      id: { type: "string" },
      run_id: { type: "string" },
    },
    required: ["kind", "id"],
    additionalProperties: false,
  },
  execute(input, context) {
    return invoke(
      "trace",
      input as Record<string, unknown>,
      context.abortSignal,
    );
  },
});
