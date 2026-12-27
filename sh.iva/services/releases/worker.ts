import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { client } from "../../extension/lib/api.ts";
import {
  checkReleases,
  readPublic,
  type ReadPublic,
} from "../../extension/lib/releases.ts";
import {
  failure,
  fail,
  releaseHours,
  settings,
} from "../../extension/lib/settings.ts";
import { loadState, saveState } from "../../extension/lib/watch-state.ts";

type Notify = (key: string, message: string) => Promise<void>;
const execute = promisify(execFile);

export const signalOwner: Notify = async (key, message) => {
  try {
    // IVA routes signals to its owner, not to the shared digest chat.
    await execute(
      "iva",
      [
        "signal",
        "home-assistant",
        message.slice(0, 990),
        "--key",
        "ha-release:" + key,
      ],
      {
        timeout: 20000,
        maxBuffer: 65536,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          ASSISTANT_DATA_DIR: process.env.IVA_DATA_DIR,
        },
      },
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT")
      fail("iva_cli", "Команда iva не найдена в PATH службы мониторинга.");
    fail(
      "delivery",
      "Не удалось передать уведомление через iva signal. Проверь CLI и очередь уведомлений IVA.",
    );
  }
};

export async function tick(
  dataDir: string,
  now = Date.now(),
  read: ReadPublic = readPublic,
  notify: Notify = signalOwner,
) {
  const { env, data } = await settings(dataDir);
  if (env.HA_RELEASE_WATCH !== "true") return;
  const state = await loadState(data);
  const hours = releaseHours(env);
  const interval = state.error ? 3600000 : hours * 3600000;
  if (state.checked && state.checked <= now && now - state.checked < interval)
    return;
  const deliver: Notify = async (key, message) => {
    const fresh = await settings(dataDir);
    if (
      fresh.env.HA_RELEASE_WATCH !== "true" ||
      fresh.env.HA_URL !== env.HA_URL ||
      fresh.env.HA_TOKEN !== env.HA_TOKEN
    )
      fail("changed", "Настройки мониторинга изменены. Уведомление отменено.");
    await notify(key, message);
  };
  try {
    const report = await checkReleases(
      client(env),
      env,
      undefined,
      read,
      state.sent,
    );
    state.latest = report.latest;
    if (report.available && state.sent !== report.latest) {
      await deliver(report.latest, report.summary);
      state.sent = report.latest;
    }
    delete state.error;
    delete state.reportedError;
  } catch (error) {
    const issue = failure(error, "проверки релизов");
    if (["changed", "untrusted"].includes(issue.code)) return;
    state.error = issue.message;
    if (
      issue.code !== "delivery" &&
      issue.code !== "iva_cli" &&
      state.reportedError !== issue.code
    ) {
      try {
        await deliver(
          "error-" + issue.code,
          "Проверка релизов Home Assistant не выполнена. " + issue.message,
        );
        state.reportedError = issue.code;
      } catch (sendError) {
        state.error =
          issue.message + " " + failure(sendError, "оповещения").message;
      }
    }
  }
  state.checked = now;
  await saveState(data, state);
  return state;
}

if (import.meta.main) {
  const dir = process.env.IVA_DATA_DIR;
  if (!dir) fail("settings", "Служба требует IVA_DATA_DIR.");
  for (;;) {
    try {
      const result = await tick(dir);
      if (result?.error) console.error(result.error);
    } catch (error) {
      console.error(failure(error, "мониторинга").message);
    }
    await sleep(60000);
  }
}
