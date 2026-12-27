import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fail, object } from "./settings.ts";

export type WatchState = {
  checked?: number;
  latest?: string;
  sent?: string;
  error?: string;
  reportedError?: string;
};
const path = (dir: string) => join(dir, "release-watch.json");
export async function loadState(dir: string): Promise<WatchState> {
  try {
    const state = JSON.parse(await readFile(path(dir), "utf8"));
    if (
      object(state) &&
      ["latest", "sent", "error", "reportedError"].every(
        (key) => state[key] === undefined || typeof state[key] === "string",
      ) &&
      (state.checked === undefined || typeof state.checked === "number")
    )
      return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
  }
  return fail(
    "watch_state",
    "Не удалось прочитать release-watch.json. Проверь файл состояния и права IVA.",
  );
}

export async function saveState(dir: string, state: WatchState) {
  const target = path(dir);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(target + ".tmp", JSON.stringify(state) + "\n", {
      mode: 0o600,
    });
    await rename(target + ".tmp", target);
  } catch {
    fail(
      "watch_state",
      "Не удалось сохранить release-watch.json. Проверь права IVA на каталог данных плагина.",
    );
  }
}
