import { loadPolicy } from "./read-only.ts";
import {
  access,
  dataDirectory,
  failure,
  settings,
  type Input,
} from "./settings.ts";
import { action, client, history, states, trace } from "./api.ts";
import { config } from "./editor.ts";
import { checkReleases } from "./releases.ts";

export async function invoke(
  tool:
    | "status"
    | "states"
    | "history"
    | "action"
    | "config"
    | "trace"
    | "releases",
  input: Input,
  signal?: AbortSignal,
) {
  try {
    const { env, data } = await settings();
    if (tool === "trace") return await trace(env, input, signal);
    const api = client(env, signal);
    if (tool === "releases") return await checkReleases(api, env, signal);
    let policy;
    try {
      policy = await loadPolicy(dataDirectory(), env, api, signal);
    } catch (error) {
      // A missing or damaged policy must never degrade to unrestricted writes.
      const warning = "Изменения заблокированы. " + failure(error).message;
      if (tool === "states")
        return { ...(await states(api, env, input)), warning };
      if (tool === "history")
        return { ...(await history(api, env, input)), warning };
      if (tool === "config" && input.operation === "get")
        return { ...(await config(api, env, data, input)), warning };
      return { ...failure(error), message: warning };
    }
    switch (tool) {
      case "status":
        return {
          version: await api.version(),
          access: { ...access(env), readOnly: policy?.readOnly ?? [] },
        };
      case "config":
        return await config(api, env, data, input, policy);
      case "states":
        return await states(api, env, input, policy);
      case "history":
        return await history(api, env, input, policy);
      case "action":
        return await action(api, env, input, policy);
    }
  } catch (error) {
    return failure(error, tool);
  }
}
