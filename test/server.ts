import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Env, Input } from "../sh.iva/extension/lib/settings.ts";

export async function scratch(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "iva-ha-test-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

export async function assistant(t: TestContext) {
  const token = randomUUID();
  const requests: { url: string; method: string; body: Input }[] = [];
  const configs = new Map<string, Input>();
  const state = {
    version: "2026.11.3",
    response: 0,
    skipSave: false,
    components: ["zha", "sensor.zha", "tuya", "bluetooth"],
  };
  const lamp = {
    entity_id: "light.test",
    state: "off",
    attributes: { friendly_name: "Лампа" },
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    const url = req.url!;
    requests.push({ url, method: req.method!, body });
    const reply = (result: unknown, status = 200) =>
      res
        .writeHead(status, {
          "Content-Type": "application/json",
          Location: "/redirect",
        })
        .end(JSON.stringify(result));
    if (req.headers.authorization !== "Bearer " + token)
      return reply(token, 401);
    if (state.response) return reply(token, state.response);
    if (url === "/api/config")
      return reply({ version: state.version, components: state.components });
    if (url === "/api/states")
      return reply([lamp, { entity_id: "light.hidden", state: "on" }]);
    if (url === "/api/states/light.test") return reply(lamp);
    if (url.startsWith("/api/history/period/")) return reply([[lamp]]);
    if (url === "/api/services/light/turn_on") {
      lamp.state = "on";
      return reply([lamp]);
    }
    if (/^\/api\/config\/(automation|script)\/config\/[a-z0-9_-]+$/.test(url)) {
      if (req.method === "GET")
        return configs.has(url)
          ? reply(configs.get(url))
          : reply({ message: "Resource not found" }, 404);
      if (req.method === "POST") {
        if (body.alias === "bad") return reply(token, 400);
        if (!state.skipSave) configs.set(url, body);
        return reply({ result: "ok" });
      }
    }
    return reply(token, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("missing test server");
  const env: Env = {
    HA_URL: "http://127.0.0.1:" + address.port,
    HA_TOKEN: token,
  };
  return { requests, configs, env, state, token };
}
