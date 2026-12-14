import os from "node:os";
import path from "node:path";

export const PROJECT_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function configuredHome() {
  if (process.env.TURNWEAVE_HOME) return path.resolve(process.env.TURNWEAVE_HOME);
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "turnweave");
  return path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "turnweave");
}

export function storageHome() {
  return configuredHome();
}

export function registryPath() {
  return path.join(storageHome(), "projects.json");
}

export function legacyTurnweaveDir(projectDir) {
  return path.join(path.resolve(projectDir), ".turnweave");
}
