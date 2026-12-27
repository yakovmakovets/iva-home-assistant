import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { assistant, scratch } from "./server.ts";
import {
  action,
  client,
  states,
  history,
} from "../sh.iva/extension/lib/api.ts";
import { config } from "../sh.iva/extension/lib/editor.ts";
import { rules, resolvePolicy } from "../sh.iva/extension/lib/read-only.ts";
import type { Input } from "../sh.iva/extension/lib/settings.ts";

const device_id = "a".repeat(32),
  id = "b".repeat(32),
  entity_id = "switch.main";
const reason = "Ввод питания дома";
const registry = [
  { device_id, entity_id, id },
  { device_id, entity_id: "switch.lock" },
  { device_id, entity_id: "sensor.power" },
];
const rows = [
  { entity_id },
  { entity_id: "switch.lock" },
  { entity_id: "switch.room", attributes: { entity_id: ["switch.main"] } },
  { entity_id: "group.all", attributes: { entity_id: ["switch.room"] } },
  { entity_id: "light.test" },
  { entity_id: "automation.test", attributes: { id: "abc" } },
];
const reject = { code: "read_only", message: /Ввод питания/ };

test("файл правил · отсутствие, обязательность, ошибки и перечитывание", async (t) => {
  const dir = await scratch(t);
  const folder = join(dir, "custom", "plugins");
  await mkdir(folder, { recursive: true });
  const file = join(folder, "home-assistant.config.json");
  const env = { HA_READ_ONLY_REQUIRED: "true" };
  assert.deepEqual(await rules(dir, {}), []);
  await assert.rejects(rules(dir, env), { code: "read_only_config" });
  for (const bad of [
    "{",
    "{}",
    JSON.stringify({ readOnly: [] }),
    ...[
      { device_id, entity_id, reason },
      { entity_id, reason: " " },
      { device_id: "invalid", reason },
      { entity_id: "bad", reason },
      { entity_id, reason, typo: true },
    ].map((rule) => JSON.stringify({ readOnly: [rule] })),
  ]) {
    await writeFile(file, bad);
    await assert.rejects(rules(dir, env), { code: "read_only_config" });
  }
  for (const rule of [
    { entity_id, reason },
    { device_id, reason },
  ]) {
    await writeFile(file, JSON.stringify({ readOnly: [rule] }));
    assert.deepEqual(await rules(dir, env), [rule]);
  }
});

test("устройство · запрет всех его сущностей, групп, команд и внутренних ID без отправки в HA", async (t) => {
  const { env, requests } = await assistant(t);
  const api = client(env);
  const policy = await resolvePolicy(
    api,
    [{ device_id, reason }],
    registry,
    rows,
  );
  env.HA_ACTIONS = "switch.turn_on,switch.turn_off,switch.toggle";
  for (const target of [entity_id, "switch.lock", "switch.room"])
    for (const op of env.HA_ACTIONS.split(","))
      await assert.rejects(
        action(api, env, { entity_id: target, action: op }, policy),
        reject,
      );
  for (const raw of [id, device_id, "sensor.power", "group.all"])
    assert.throws(() => policy.check(raw), reject);
  assert.equal(policy.check("switch.other"), "switch.other");
  assert.equal(requests.length, 0);
  const renamed = await resolvePolicy(
    api,
    [{ device_id, reason }],
    [{ device_id, entity_id: "switch.renamed", id }],
    rows,
  );
  assert.throws(() => renamed.check("switch.renamed"), reject);
  await assert.rejects(resolvePolicy(api, [{ device_id, reason }], [], rows), {
    code: "read_only_config",
  });
});

test("одно правило на сущность · чтение и история с пояснением, соседняя сущность доступна", async (t) => {
  const { env, requests } = await assistant(t);
  const api = client(env);
  const policy = await resolvePolicy(
    api,
    [
      { entity_id: "light.test", reason },
      { entity_id, reason },
    ],
    registry,
    rows,
  );
  env.HA_HISTORY = "true";
  env.HA_ACTIONS = "light.turn_on";
  assert.equal(policy.check("switch.lock"), "switch.lock");
  assert.throws(() => policy.check(device_id), reject);
  const target = { entity_id: "light.test" };
  assert.equal(
    ((await states(api, env, target, policy)) as Input).read_only_reason,
    reason,
  );
  const list = await states(api, env, {}, policy);
  assert.ok("items" in list && list.items?.[0].read_only);
  assert.equal(
    (await history(api, env, target, policy)).read_only_reason,
    reason,
  );
  await assert.rejects(
    action(api, env, { ...target, action: "light.turn_on" }, policy),
    reject,
  );
  assert.ok(requests.every((r) => r.method === "GET"));
});

test("редактор · блокирует цели и вложенные действия, разрешает чтение в триггере и условиях", async (t) => {
  const { env, requests } = await assistant(t);
  const api = client(env);
  const policy = await resolvePolicy(
    api,
    [{ device_id, reason }],
    registry,
    rows,
  );
  env.HA_AUTOMATIONS = "write";
  const dir = await scratch(t);
  const save = (step: Input) =>
    config(
      api,
      env,
      dir,
      {
        kind: "automation",
        operation: "create",
        id: "demo",
        config: {
          triggers: [{ trigger: "state", entity_id }],
          conditions: [{ condition: "device", device_id, entity_id: id }],
          actions: [
            {
              choose: [
                {
                  conditions: [{ condition: "state", entity_id, state: "on" }],
                  sequence: [step],
                },
              ],
            },
          ],
        },
      },
      policy,
    );
  const loop = (for_each: unknown) => ({
    repeat: {
      for_each,
      sequence: [
        {
          action: "switch.turn_off",
          target: { entity_id: "{{ repeat.item }}" },
        },
      ],
    },
  });
  await policy.inspectConfig({
    sequence: [loop(["switch.other", "switch.safe"])],
  });
  await assert.rejects(save(loop("{{ unsafe_list }}")), {
    code: "unverified_target",
  });
  for (const step of [
    loop(["switch.other", entity_id]),
    {
      action: "switch.toggle",
      target: { entity_id: ["switch.other", entity_id] },
    },
    {
      service: "homeassistant.turn_off",
      data: { entity_id: "switch.other, SWITCH.MAIN" },
    },
    { action: "switch.turn_on", target: { device_id } },
    { domain: "switch", type: "turn_off", device_id, entity_id: id },
    {
      parallel: [
        {
          repeat: {
            sequence: [{ action: "switch.toggle", target: { entity_id: id } }],
          },
        },
      ],
    },
    { action: "homeassistant.turn_off", target: { entity_id: "group.all" } },
  ])
    await assert.rejects(save(step), reject);
  for (const target of [
    { entity_id: "all" },
    { entity_id: "{{ target }}" },
    { area_id: "house" },
    {},
  ])
    await assert.rejects(save({ action: "switch.turn_off", target }), {
      code: "unverified_target",
    });
  assert.ok(requests.every((x) => x.method === "GET"));
  const result = await save({
    action: "switch.turn_on",
    target: { entity_id: "switch.other" },
    data: { value: "{{ states('switch.main') }}" },
  });
  assert.equal(result.verified, true);
});

test("запуск ранее созданных сценариев проверяет цепочку целей до POST", async (t) => {
  const { env, requests, configs } = await assistant(t);
  const api = client(env);
  const policy = await resolvePolicy(
    api,
    [{ device_id, reason }],
    registry,
    rows,
  );
  env.HA_ACTIONS = "automation.trigger";
  configs.set("/api/config/automation/config/abc", {
    actions: [{ action: "script.nested" }],
  });
  configs.set("/api/config/script/config/nested", {
    sequence: [{ action: "switch.turn_off", target: { entity_id } }],
  });
  await assert.rejects(
    action(
      api,
      env,
      { action: "automation.trigger", entity_id: "automation.test" },
      policy,
    ),
    reject,
  );
  assert.ok(requests.every((x) => x.method === "GET"));
});
