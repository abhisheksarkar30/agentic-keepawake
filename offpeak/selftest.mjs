import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import plugin from "./index.js";
import { formatLocal, formatUtc, isPeak, nextTransition } from "./schedule.js";

const at = (value) => new Date(value);

// Weekday boundaries.
assert.equal(isPeak(at("2026-11-23T00:59:00Z")), false, "before first window");
assert.equal(isPeak(at("2026-11-23T01:00:00Z")), true, "first window start");
assert.equal(isPeak(at("2026-11-23T03:59:59Z")), true, "inside first window");
assert.equal(isPeak(at("2026-11-23T04:00:00Z")), false, "first window end");
assert.equal(isPeak(at("2026-11-23T05:59:00Z")), false, "between windows");
assert.equal(isPeak(at("2026-11-23T06:00:00Z")), true, "second window start");
assert.equal(isPeak(at("2026-11-23T09:59:59Z")), true, "inside second window");
assert.equal(isPeak(at("2026-11-23T10:00:00Z")), false, "second window end");

// Weekends never peak, even inside a window hour.
assert.equal(isPeak(at("2026-11-28T02:00:00Z")), false, "Saturday");
assert.equal(isPeak(at("2026-11-29T07:00:00Z")), false, "Sunday");

// Next boundary: forward only, never the boundary just passed.
assert.equal(nextTransition(at("2026-11-23T00:30:00Z")).toISOString(), "2026-11-23T01:00:00.000Z");
assert.equal(nextTransition(at("2026-11-23T01:00:00Z")).toISOString(), "2026-11-23T04:00:00.000Z");
assert.equal(nextTransition(at("2026-11-23T03:59:00Z")).toISOString(), "2026-11-23T04:00:00.000Z");
assert.equal(nextTransition(at("2026-11-23T10:00:00Z")).toISOString(), "2026-11-24T01:00:00.000Z");

// Friday after the last window -> Monday 01:00, skipping the weekend.
assert.equal(nextTransition(at("2026-11-27T10:00:00Z")).toISOString(), "2026-11-30T01:00:00.000Z");
assert.equal(nextTransition(at("2026-11-28T12:00:00Z")).toISOString(), "2026-11-30T01:00:00.000Z");

// Formatting stays explicit about UTC so a notification is never ambiguous.
assert.match(formatUtc(at("2026-11-24T01:00:00Z")), /01:00 UTC$/);
assert.ok(formatLocal(at("2026-11-24T01:00:00Z")).length > 0);

// Plugin behaviour with a stubbed OpenCode context. Notifications and logging are off and the
// state lives in a temp dir, so this neither posts a notification nor touches the real config.
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "offpeak-selftest-"));
const hooks = {};
const synthetic = [];
const sessions = {
  "s-off": { model: { providerID: "opencode-go" } },
  "s-peak": { model: { providerID: "opencode-go" } },
  "s-local": { model: { providerID: "mac" } },
  // A subagent that runs a local model under a guarded conductor: the chain decides.
  "s-child-mixed": { model: { providerID: "mac" }, parentID: "s-peak" },
  // A subagent of a local session must keep working.
  "s-child-local": { model: { providerID: "mac" }, parentID: "s-local" },
};

const ctx = {
  options: { stateDir, notify: false, log: false },
  session: {
    hook: async (name, handler) => { hooks[name] = handler; },
    get: async ({ sessionID }) => sessions[sessionID] || null,
    synthetic: async (value) => { synthetic.push(value); },
  },
  tool: {
    hook: async (name, handler) => { hooks[name] = handler; },
  },
};

process.env.OFFPEAK_NOW = "2026-11-23T10:05:00Z"; // Monday, off-peak
const cleanup = await plugin.setup(ctx);
await hooks.prompt({ sessionID: "s-off" });
assert.equal(synthetic.length, 0, "off-peak prompt was blocked");

process.env.OFFPEAK_NOW = "2026-11-23T02:00:00Z"; // Monday, inside the first peak window
await assert.rejects(() => hooks.prompt({ sessionID: "s-peak" }), /peak pricing is active/);
assert.equal(synthetic.length, 1, "blocked prompt did not record a synthetic message");
assert.match(synthetic[0].text, /04:00 UTC/);
await assert.rejects(() => hooks["execute.before"]({ sessionID: "s-peak" }), /peak pricing is active/);

// The unguarded local provider must keep working at peak.
await hooks.prompt({ sessionID: "s-local" });
await hooks["execute.before"]({ sessionID: "s-local" });
await hooks.prompt({ sessionID: "s-child-local" });

// A subagent is paused even when its own model differs: its conductor is guarded.
await assert.rejects(
  () => hooks.prompt({ sessionID: "s-child-mixed" }),
  /peak pricing is active/,
  "subagent prompt was not blocked",
);
await assert.rejects(
  () => hooks["execute.before"]({ sessionID: "s-child-mixed" }),
  /peak pricing is active/,
  "subagent tool call was not blocked",
);

// An unknown session fails closed at peak.
await assert.rejects(() => hooks.prompt({ sessionID: "s-unknown" }), /peak pricing is active/);

cleanup();
delete process.env.OFFPEAK_NOW;
fs.rmSync(stateDir, { recursive: true, force: true });

console.log("offpeak selftest: ok");
