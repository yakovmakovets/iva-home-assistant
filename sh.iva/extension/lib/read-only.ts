import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { socketRequest, type Api } from "./api.ts";
import { fail, object, type Env, type Input } from "./settings.ts";

const entityId = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const registryId = /^[a-f0-9]{32}$/;
type Rule = { entity_id?: string; device_id?: string; reason: string };

function invalid(): never {
  fail(
    "read_only_config",
    "Проверь readOnly в home-assistant.config.json. Для каждого правила укажи entity_id или device_id и непустую причину reason.",
  );
}

export async function rules(dir: string, env: Env): Promise<Rule[]> {
  const required = env.HA_READ_ONLY_REQUIRED;
  if (required !== undefined && !["true", "false", ""].includes(required))
    invalid();
  let json: unknown;
  try {
    json = JSON.parse(
      await readFile(
        join(dir, "custom", "plugins", "home-assistant.config.json"),
        "utf8",
      ),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" && required !== "true")
      return [];
    fail(
      "read_only_config",
      "Не удалось прочитать home-assistant.config.json. Проверь файл правил и права IVA.",
    );
  }
  if (object(json) && Object.keys(json).length === 0 && required !== "true")
    return [];
  if (
    !object(json) ||
    !Array.isArray(json.readOnly) ||
    (required === "true" && !json.readOnly.length)
  )
    invalid();
  return json.readOnly.map((entry: unknown) => {
    if (
      !object(entry) ||
      typeof entry.reason !== "string" ||
      !entry.reason.trim() ||
      Object.keys(entry).some(
        (key) => !["entity_id", "device_id", "reason"].includes(key),
      )
    )
      invalid();
    const reason = entry.reason.trim();
    if (
      typeof entry.device_id === "string" &&
      registryId.test(entry.device_id) &&
      entry.entity_id === undefined
    )
      return { device_id: entry.device_id, reason };
    if (
      typeof entry.entity_id === "string" &&
      entityId.test(entry.entity_id) &&
      entry.device_id === undefined
    )
      return { entity_id: entry.entity_id, reason };
    return invalid();
  });
}

function uncertain(reason: string): never {
  fail(
    "unverified_target",
    "Не удалось исключить изменение защищённого устройства. " + reason,
  );
}

// The registry maps physical devices and opaque IDs used by the visual editor
// to the same entity IDs as the REST API. Resolve again for each invocation.
export async function resolvePolicy(
  api: Api,
  rules: Rule[],
  registry: unknown,
  states: unknown,
) {
  if (!Array.isArray(registry) || !Array.isArray(states)) invalid();
  const aliases = new Map<string, string>();
  const devices = new Map<string, string[]>();
  const deviceOf = new Map<string, string>();
  const entities = new Map<string, Input>();
  const blocked = new Map<string, string>();
  const blockedDevices = new Map<string, string>();
  for (const row of states) {
    if (!object(row) || typeof row.entity_id !== "string") invalid();
    entities.set(row.entity_id, object(row.attributes) ? row.attributes : {});
  }
  for (const row of registry) {
    if (!object(row) || typeof row.entity_id !== "string") invalid();
    if (typeof row.id === "string") aliases.set(row.id, row.entity_id);
    if (typeof row.device_id === "string") {
      deviceOf.set(row.entity_id, row.device_id);
      const ids = devices.get(row.device_id) ?? [];
      ids.push(row.entity_id);
      devices.set(row.device_id, ids);
    }
  }
  const readOnly = rules.map((rule) => {
    const ids = rule.device_id
      ? devices.get(rule.device_id)
      : [rule.entity_id!];
    if (
      !ids?.length ||
      (!rule.device_id && !entities.has(ids[0]) && !deviceOf.has(ids[0]))
    )
      fail(
        "read_only_config",
        "В HA не найден объект из readOnly. Проверь " +
          (rule.device_id ?? rule.entity_id) +
          ". " +
          rule.reason,
      );
    for (const id of ids) {
      blocked.set(id, rule.reason);
      const device = deviceOf.get(id);
      if (device) blockedDevices.set(device, rule.reason);
    }
    return { ...rule, entities: ids };
  });
  // Protect group actions without blocking reads of the group or its members.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, attr] of entities) {
      if (blocked.has(id) || !Array.isArray(attr.entity_id)) continue;
      const member = attr.entity_id.find((x) => blocked.has(x));
      if (member) {
        blocked.set(id, blocked.get(member)!);
        changed = true;
      }
    }
  }
  const domains = new Set([...blocked.keys()].map((id) => id.split(".")[0]));
  function check(raw: string) {
    const id = aliases.get(raw) ?? raw;
    const reason = blocked.get(id) ?? blockedDevices.get(id);
    if (reason)
      fail("read_only", id + " доступен только для чтения. " + reason);
    return id;
  }
  function describe(id: string) {
    const reason = blocked.get(id);
    return {
      ...(deviceOf.has(id) ? { device_id: deviceOf.get(id) } : {}),
      ...(reason ? { read_only: true, read_only_reason: reason } : {}),
    };
  }
  function checkEditorId(kind: string, id: string) {
    if (kind === "script") check("script." + id);
    else
      for (const [name, attr] of entities)
        if (name.startsWith("automation.") && attr.id === id) check(name);
  }
  const inspected = new Set<string>();
  async function inspectRun(entity: string) {
    const id = check(entity);
    if (inspected.has(id)) return;
    if (inspected.size >= 32) uncertain("Слишком много вложенных сценариев.");
    inspected.add(id);
    const [kind, key] = id.split(".");
    const configId = kind === "automation" ? entities.get(id)?.id : key;
    if (
      !["script", "automation"].includes(kind) ||
      typeof configId !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(configId)
    )
      uncertain("Проверь ID запускаемого сценария.");
    let current: unknown;
    try {
      current = await api.request("config/" + kind + "/config/" + configId);
    } catch {
      uncertain("Не удалось прочитать сценарий " + id + ".");
    }
    if (!object(current))
      uncertain("Не удалось проверить сценарий " + id + ".");
    try {
      await inspectConfig(current);
    } catch (error) {
      inspected.delete(id);
      throw error;
    }
  }
  function targets(step: Input, repeatItems: unknown) {
    const ids: string[] = [];
    for (const scope of [step, step.target, step.data, step.data_template]) {
      if (scope === undefined) continue;
      if (!object(scope)) uncertain("Нужны явные цели действий.");
      for (const key of ["area_id", "label_id", "floor_id"])
        if (key in scope)
          uncertain("Укажи конкретную сущность вместо области или метки.");
      for (const key of ["entity_id", "device_id"]) {
        const raw = scope[key];
        if (raw === undefined) continue;
        const concrete = (Array.isArray(raw) ? raw : [raw]).flatMap(
          (value: unknown) => {
            if (
              typeof value === "string" &&
              /^\s*\{\{\s*repeat\.item\s*\}\}\s*$/.test(value) &&
              Array.isArray(repeatItems)
            )
              return repeatItems;
            return [value];
          },
        );
        for (const value of concrete) {
          if (typeof value !== "string") uncertain("Проверь цель действия.");
          for (const part of value.split(",")) {
            const id = check(part.trim().toLowerCase());
            if (!entityId.test(id) && !devices.has(id))
              uncertain("Укажи конкретную цель вместо шаблона или all.");
            ids.push(id);
          }
        }
      }
    }
    if (!ids.length) uncertain("Не указана точная цель действия.");
    return ids;
  }
  async function inspectSteps(
    value: unknown,
    repeatItems?: unknown,
  ): Promise<void> {
    if (Array.isArray(value)) {
      for (const step of value) await inspectSteps(step, repeatItems);
      return;
    }
    if (!object(value)) return;
    const op = value.action ?? value.service ?? value.service_template;
    if (typeof op === "string") {
      const name = op.trim().toLowerCase();
      if (!entityId.test(name)) uncertain("Имя действия задано шаблоном.");
      const [domain, verb] = name.split(".");
      if (
        name === "script.turn_on" ||
        name === "script.toggle" ||
        name === "automation.trigger" ||
        name === "automation.turn_on" ||
        name === "automation.toggle"
      ) {
        for (const id of targets(value, repeatItems)) await inspectRun(id);
      } else if (
        domain === "script" &&
        !["turn_off", "toggle", "reload"].includes(verb)
      ) {
        await inspectRun(name);
      } else if (name === "scene.apply" || name === "scene.create") {
        if (!object(value.data) || !object(value.data.entities))
          uncertain("Нужны явные цели сцены.");
        for (const key of Object.keys(value.data.entities)) {
          const id = check(key.trim().toLowerCase());
          if (!entityId.test(id)) uncertain("Проверь цель сцены.");
        }
      } else if (
        domains.has(domain) ||
        domain === "homeassistant" ||
        domain === "group" ||
        [value, value.target, value.data].some(
          (scope) => object(scope) && "device_id" in scope,
        )
      ) {
        targets(value, repeatItems);
      }
    } else if (value.device_id !== undefined && !("condition" in value)) {
      targets(value, repeatItems);
    }
    for (const key of [
      "sequence",
      "then",
      "else",
      "parallel",
      "choose",
      "default",
    ])
      if (key in value) await inspectSteps(value[key], repeatItems);
    if (object(value.repeat))
      await inspectSteps(value.repeat.sequence, value.repeat.for_each);
  }
  async function inspectConfig(config: Input) {
    if (config.use_blueprint)
      uncertain("Нельзя проверить действия внутри blueprint.");
    // Conditions, triggers and templates that only read states stay legal.
    for (const key of ["sequence", "actions", "action"])
      await inspectSteps(config[key]);
  }
  return {
    readOnly,
    describe,
    check,
    checkEditorId,
    inspectConfig,
    inspectRun,
  };
}
export type Policy = Awaited<ReturnType<typeof resolvePolicy>>;

export async function loadPolicy(
  dir: string,
  env: Env,
  api: Api,
  signal?: AbortSignal,
) {
  const entries = await rules(dir, env);
  if (!entries.length) return;
  const [registry, states] = await Promise.all([
    socketRequest(env, { type: "config/entity_registry/list" }, signal),
    api.request("states"),
  ]);
  return resolvePolicy(api, entries, registry, states);
}
