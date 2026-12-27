import { defineTool } from "eve/tools";
import { invoke } from "../lib/invoke.ts";

export default defineTool({
  description:
    "Check stable Home Assistant Core releases against loaded integrations. Read-only. Report impact, breaking changes, uncertainty and links. Never installs anything.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  execute(_input, context) {
    return invoke("releases", {}, context.abortSignal);
  },
});
