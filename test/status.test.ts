import assert from "node:assert/strict";
import test from "node:test";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assistant, scratch } from "./server.ts";
import { status } from "../sh.iva/status.ts";
import {
  action,
  client,
  history,
  states,
  trace,
} from "../sh.iva/extension/lib/api.ts";
import { config } from "../sh.iva/extension/lib/editor.ts";
import { dataDirectory, type Input } from "../sh.iva/extension/lib/settings.ts";

test("адрес, авторизация, версия, статус мониторинга", async (t) => {
  const { env, token, requests, state } = await assistant(t);
  assert.equal((await status({})).state, "auth_required");
  for (const url of [
    "bad",
    "http://server",
    "https://user@host",
    "https://host/api/",
    "https://host?secret",
  ]) {
    assert.throws(() => client({ ...env, HA_URL: url }), { code: "url" });
  }
  assert.equal(requests.length, 0);
  const ok = await status(env);
  assert.equal(ok.state, "ok");
  assert.match(ok.detail, /отключены/);
  assert.ok(ok.summary.includes(state.version));
  for (const code of [302, 401, 403, 404, 503]) {
    state.response = code;
    const result = await status(env);
    assert.equal(result.state, code === 401 ? "auth_required" : "missing");
    assert.ok(!JSON.stringify(result).includes(token));
  }
  assert.equal(requests.length, 6);
  assert.equal(
    dataDirectory("/srv/iva/versions/1.2.3-abcdef123456", "data"),
    "/srv/iva/data",
  );
});

test("фильтрация состояний и запрет действий за пределами настроек", async (t) => {
  const { env, requests } = await assistant(t);
  const api = client(env);
  env.HA_ENTITIES = "light.test";
  const args = { action: "light.turn_on", entity_id: "light.test" };
  assert.equal(((await states(api, env, { query: "ламп" })) as Input).total, 1);
  assert.equal(((await states(api, env, {})) as Input).total, 1);
  await assert.rejects(action(api, env, args), { code: "disabled" });
  await assert.rejects(history(api, env, args), { code: "disabled" });
  await assert.rejects(trace(env, { kind: "script", id: "test" }), {
    code: "disabled",
  });
  env.HA_ACTIONS = args.action;
  env.HA_HISTORY = "true";
  await assert.rejects(
    action(api, env, { ...args, data: { area_id: "all" } }),
    { code: "invalid_input" },
  );
  await assert.rejects(
    action(api, env, { ...args, entity_id: "light.hidden" }),
    { code: "forbidden" },
  );
  await assert.rejects(states(api, env, { entity_id: "../secrets" }), {
    code: "invalid_input",
  });
  assert.equal(requests.length, 2);
  assert.equal((await history(api, env, args)).total, 1);
  assert.equal((await action(api, env, args)).accepted, true);
  assert.equal(((await states(api, env, args)) as Input).state, "on");
  assert.deepEqual(requests.at(-2)?.body, { entity_id: args.entity_id });
});

for (const kind of ["script", "automation"])
  test(
    kind + " · создание, защита от конфликта, копия и изменение",
    async (t) => {
      const data = await scratch(t);
      const { env, configs, requests, state } = await assistant(t);
      const api = client(env);
      const key = kind === "script" ? "HA_SCRIPTS" : "HA_AUTOMATIONS";
      const base =
        kind === "script" ? { sequence: [] } : { triggers: [], actions: [] };
      const id = kind === "script" ? "test_script" : "12345";
      const call = (operation: string, other: Input = {}) =>
        config(api, env, data, { kind, id, operation, ...other });
      const original = { alias: "Лампа", ...base };
      await assert.rejects(call("get"), { code: "disabled" });
      env[key] = "read";
      await assert.rejects(call("create", { config: original }), {
        code: "disabled",
      });
      assert.equal(requests.length, 0);
      env[key] = "write";
      await assert.rejects(call("edit", { config: original }), {
        code: "not_found",
      });
      const created = await call("create", { config: original });
      await assert.rejects(call("create", { config: original }), {
        code: "exists",
      });
      const read = await call("get");
      assert.equal(read.revision, created.revision);
      const edited = { ...base, alias: "Новая лампа" };
      await assert.rejects(
        call("edit", { config: edited, revision: "stale" }),
        { code: "conflict" },
      );
      assert.equal(requests.filter((r) => r.method === "POST").length, 1);
      const saved = await call("edit", {
        revision: read.revision,
        config: edited,
      });
      assert.deepEqual(
        configs.get("/api/config/" + kind + "/config/" + id),
        edited,
      );
      const dir = join(data, "backups");
      const files = await readdir(dir);
      assert.equal(files.length, 1);
      assert.deepEqual(
        JSON.parse(await readFile(join(dir, files[0]), "utf8")),
        original,
      );
      assert.equal((await stat(join(dir, files[0]))).mode & 0o777, 0o600);
      await assert.rejects(
        call("edit", {
          config: { ...base, alias: "bad" },
          revision: saved.revision,
        }),
        { code: "invalid_config" },
      );
      state.skipSave = true;
      await assert.rejects(
        call("edit", { config: original, revision: saved.revision }),
        { code: "verify" },
      );
      const blocked = join(data, "file");
      await writeFile(blocked, "x");
      const count = requests.filter((r) => r.method === "POST").length;
      await assert.rejects(
        config(api, env, blocked, {
          operation: "edit",
          kind,
          id,
          config: original,
          revision: saved.revision,
        }),
        { code: "backup" },
      );
      assert.equal(requests.filter((r) => r.method === "POST").length, count);
    },
  );

test("тайм-аут и отмена не приводят к повтору", async (t) => {
  const { env, requests } = await assistant(t);
  const api = client(env, AbortSignal.abort());
  await assert.rejects(api.version(), { code: "connection" });
  assert.equal(requests.length, 0);
});

test("WebSocket · авторизация, список запусков, чтение одной трассировки и закрытие", async (t) => {
  const sent: Input[] = [];
  const previous = globalThis.WebSocket;
  let closed = 0;
  class Socket {
    onmessage?: (e: { data: string }) => void;
    constructor(url: URL) {
      assert.equal(url.href, "ws://127.0.0.1:8123/api/websocket");
      this.reply({ type: "auth_required" });
    }
    reply(msg: Input) {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(msg) }));
    }
    send(data: string) {
      const msg = JSON.parse(data);
      sent.push(msg);
      this.reply(
        msg.type === "auth"
          ? { type: "auth_ok" }
          : { type: "result", id: 1, success: true, result: { ok: true } },
      );
    }
    close() {
      closed++;
    }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  t.after(() => {
    globalThis.WebSocket = previous;
  });
  const env = { HA_TOKEN: "test", HA_TRACES: "true" };
  const item = { kind: "automation", id: "12345" };
  await trace(env, item);
  await trace(env, { ...item, run_id: "abc" });
  assert.equal(closed, 2);
  assert.deepEqual(sent[0], { type: "auth", access_token: "test" });
  assert.deepEqual(sent[1], {
    id: 1,
    type: "trace/list",
    domain: "automation",
    item_id: "12345",
  });
  assert.deepEqual(sent[3], {
    id: 1,
    type: "trace/get",
    domain: "automation",
    item_id: "12345",
    run_id: "abc",
  });
});
