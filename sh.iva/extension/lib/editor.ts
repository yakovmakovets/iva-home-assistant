import type { Policy } from "./read-only.ts";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Api } from "./api.ts";
import {
  exclusive,
  fail,
  field,
  mode,
  object,
  Problem,
  type Env,
  type Input,
} from "./settings.ts";

// Reject explicit system operations even when nested inside a choose/sequence.
function checkActions(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(checkActions);
    return;
  }
  if (!object(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (
      ["action", "service", "service_template"].includes(key) &&
      typeof entry === "string" &&
      /^(?:homeassistant[.](?:restart|stop)|hassio[.](?:host_reboot|host_shutdown|host_update|homeassistant_update)|update[.]install)$/i.test(
        entry.trim(),
      )
    )
      fail(
        "system_action",
        "Сохранение сценария с командой установки обновления, остановки или перезапуска системы запрещено.",
      );
    checkActions(entry);
  }
}

function revision(value: Input) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function load(api: Api, path: string) {
  try {
    const current = await api.request(path);
    if (!object(current))
      fail("protocol", "Редактор вернул некорректную конфигурацию.");
    return current;
  } catch (error) {
    if (error instanceof Problem && error.code === "not_found") return null;
    throw error;
  }
}

export async function config(
  api: Api,
  env: Env,
  data: string,
  args: Input,
  policy?: Policy,
) {
  const kind = field(args.kind, /^(script|automation)$/, "kind");
  const op = field(args.operation, /^(get|create|edit)$/, "operation");
  const allowed = mode(env, kind);
  if (allowed === "off" || (op !== "get" && allowed !== "write"))
    fail(
      "disabled",
      "Запрошенный доступ отключён. Проверь настройку " +
        (kind === "script" ? "«Скрипты»." : "«Автоматизации»."),
    );
  const id = field(
    args.id,
    kind === "script" ? /^[a-z0-9_]{1,128}$/ : /^[a-zA-Z0-9_-]{1,128}$/,
    "id",
  );
  const path = "config/" + kind + "/config/" + id;
  return exclusive(path, async () => {
    const current = await load(api, path);
    if (op === "create" && current)
      fail(
        "exists",
        "Такой ID занят. Создание не перезаписывает существующий объект.",
      );
    if (op !== "create" && !current)
      fail(
        "not_found",
        "ID не найден в редакторе HA. Проверь ID и способ хранения конфигурации.",
      );
    if (op === "get" && current)
      return {
        kind,
        id,
        config: current,
        revision: revision(current),
        readOnly: policy?.readOnly,
      };
    if (current && revision(current) !== args.revision)
      fail(
        "conflict",
        "Конфигурация изменилась или не указана revision. Снова прочитай объект и сравни изменения.",
      );
    const config = args.config;
    if (!object(config) || (config.id !== undefined && config.id !== id))
      fail("invalid_input", "Передай полную конфигурацию объекта с тем же ID.");
    checkActions(config);
    policy?.checkEditorId(kind, id);
    await policy?.inspectConfig(config);
    if (!object(config.use_blueprint)) {
      const actions =
        kind === "script" ? config.sequence : (config.actions ?? config.action);
      if (!Array.isArray(actions) && !object(actions))
        fail(
          "invalid_input",
          "Для скрипта нужна sequence, для автоматизации нужны actions.",
        );
      if (
        kind === "automation" &&
        !("triggers" in config || "trigger" in config)
      )
        fail("invalid_input", "Укажи triggers автоматизации.");
    }
    let backup: string | undefined;
    if (current) {
      if (isDeepStrictEqual(current, config))
        return { kind, id, changed: false, revision: revision(current) };
      backup =
        kind + "-" + id + "-" + Date.now() + "-" + randomUUID() + ".json";
      const dir = join(data, "backups");
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(
          join(dir, backup),
          JSON.stringify(current, null, 2) + "\n",
          { mode: 0o600, flag: "wx" },
        );
      } catch {
        fail(
          "backup",
          "Не удалось сохранить резервную копию. Запись отменена.",
        );
      }
    }
    const backupInfo = backup ? " Резервная копия " + backup : "";
    const result = await api.request(path, config, 25000).catch((error) => {
      if (error instanceof Problem)
        fail(
          error.code,
          "Ошибка сохранения в редакторе HA. " + error.message + backupInfo,
        );
      throw error;
    });
    if (!object(result) || result.result !== "ok")
      fail(
        "unconfirmed",
        "Редактор не подтвердил сохранение. Проверь объект до повтора." +
          backupInfo,
      );
    const saved = await load(api, path).catch((error) => {
      if (error instanceof Problem)
        fail(
          error.code,
          "HA принял запись, но повторное чтение завершилось ошибкой. " +
            error.message +
            backupInfo,
        );
      throw error;
    });
    if (
      !saved ||
      !Object.entries(config).every(([k, v]) => isDeepStrictEqual(saved[k], v))
    ) {
      return fail(
        "verify",
        "HA принял запись, но перечитанные данные не подтверждают результат. Проверь конфигурацию." +
          backupInfo,
      );
    }
    return {
      kind,
      id,
      changed: true,
      verified: true,
      revision: revision(saved),
      backup,
    };
  });
}
