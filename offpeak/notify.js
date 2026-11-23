// Best-effort desktop notifications. macOS uses osascript, matching keepawake.js; Linux
// falls back to notify-send. Windows notifications stay in agentic-ai-artifacts' PowerShell
// script, so this package intentionally has no toast implementation.
import { spawn } from "node:child_process";

function quote(value) {
  return '"' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function fire(command, args) {
  const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

export function notify(title, text, options = {}) {
  if (options.notify === false) return;
  if (process.platform === "darwin") {
    const sound = options.sound ? ` sound name ${quote(options.sound)}` : "";
    fire("osascript", [
      "-e",
      `display notification ${quote(text)} with title ${quote(title)}${sound}`,
    ]);
    return;
  }
  if (process.platform === "linux") fire("notify-send", [title, text]);
}
