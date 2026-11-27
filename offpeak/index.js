// OpenCode plugin: pause DeepSeek-backed sessions during peak-pricing hours and post a
// desktop notification on every peak <-> off-peak transition.
//
// The schedule matches agentic-ai-artifacts/hooks/deepseek-peak-guard.sh:
// 01:00-04:00 and 06:00-10:00 UTC, Monday-Friday.
//
// Load it from opencode.json(c):
//   { "plugins": [{ "package": "<this repo>/offpeak" }] }
//
// Options:
//   providers   provider ids that are price-guarded (default ["deepseek","opencode-go"]);
//               an empty array guards every provider
//   blockTools  also stop a turn that is already running when peak starts (default true)
//   notify      desktop notifications (default true)
//   sound       macOS notification sound (default "Glass"; "" for silent)
//   stateDir    where state.json and offpeak.log live
//               (default ~/.config/opencode/offpeak)
//   log         write offpeak.log (default true)
//
// Escape hatch while testing: OPENCODE_OFFPEAK_DISABLE=1.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatLocal, formatUtc, isPeak, nextTransition, PEAK_TEXT } from "./schedule.js";
import { notify } from "./notify.js";

const DEFAULT_PROVIDERS = ["deepseek", "opencode-go"];
const SESSION_TTL_MS = 30_000;
const BLOCK_NOTIFY_MS = 5 * 60_000;
const TICK_MS = 20_000;

function nowDate() {
  const forced = process.env.OFFPEAK_NOW;
  if (forced) {
    const parsed = new Date(forced);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function normalizeOptions(raw) {
  const providers = Array.isArray(raw?.providers)
    ? raw.providers.map(String)
    : DEFAULT_PROVIDERS;
  const stateDir =
    typeof raw?.stateDir === "string" && raw.stateDir
      ? raw.stateDir
      : path.join(os.homedir(), ".config", "opencode", "offpeak");
  return {
    providers,
    blockTools: raw?.blockTools !== false,
    notifyEnabled: raw?.notify !== false,
    sound: raw?.sound === "" ? "" : typeof raw?.sound === "string" ? raw.sound : "Glass",
    stateDir,
    logEnabled: raw?.log !== false,
  };
}

export default {
  id: "agentic-offpeak",
  async setup(ctx) {
    const options = normalizeOptions(ctx.options);
    const stateFile = path.join(options.stateDir, "state.json");
    const logFile = path.join(options.stateDir, "offpeak.log");
    const disabled = process.env.OPENCODE_OFFPEAK_DISABLE === "1";

    const log = (message) => {
      if (!options.logEnabled) return;
      try {
        fs.mkdirSync(options.stateDir, { recursive: true });
        fs.appendFileSync(logFile, `${new Date().toISOString()} ${message}\n`);
      } catch {
        // Logging must never break the guard.
      }
    };

    const readState = () => {
      try {
        const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
        return parsed && typeof parsed.peak === "boolean" ? parsed : null;
      } catch {
        return null;
      }
    };

    const writeState = (peak) => {
      try {
        fs.mkdirSync(options.stateDir, { recursive: true });
        fs.writeFileSync(stateFile, JSON.stringify({ peak, at: new Date().toISOString() }));
      } catch {
        // A missing state file only costs a duplicate notification on the next load.
      }
    };

    const send = (title, text, sound) => {
      if (disabled) return;
      notify(title, text, { notify: options.notifyEnabled, sound: sound ?? options.sound });
    };

    // Announce transitions only. The first run announces itself so the user can see the
    // guard is armed; after that a repeated tick or a duplicate plugin load stays quiet.
    const checkTransition = () => {
      const now = nowDate();
      const peak = isPeak(now);
      const previous = readState();
      if (previous && previous.peak === peak) return;
      writeState(peak);
      const next = nextTransition(now);
      if (peak) {
        send(
          "DeepSeek peak pricing: ON",
          `2x rate. Session paused until ${formatUtc(next)} (${formatLocal(next)}).`,
          "Basso",
        );
      } else if (!previous) {
        send(
          "DeepSeek off-peak guard active",
          `Off-peak now. Next peak: ${formatUtc(next)} (${formatLocal(next)}).`,
        );
      } else {
        send("DeepSeek peak pricing: OFF", "Off-peak resumed. Session unpaused.");
      }
    };

    checkTransition();
    const timer = setInterval(checkTransition, TICK_MS);
    if (typeof timer.unref === "function") timer.unref();

    // Session model lookups are cheap but sit in front of every prompt and tool call.
    // Walk the whole parent chain: a subagent can run a different model than its conductor
    // (the cross-review agents do), and either one being price-guarded must pause the work.
    const sessions = new Map();
    const sessionInfo = async (sessionID) => {
      if (!sessionID) return null;
      const cached = sessions.get(sessionID);
      if (cached && Date.now() - cached.at < SESSION_TTL_MS) return cached.info;
      try {
        const session = await ctx.session.get({ sessionID });
        const providerIDs = new Set();
        let current = session;
        for (let depth = 0; current && depth < 8; depth++) {
          const provider = current?.model?.providerID || current?.providerID;
          if (provider) providerIDs.add(provider);
          const parentID = current?.parentID || current?.parent?.id;
          if (!parentID) break;
          try {
            current = await ctx.session.get({ sessionID: parentID });
          } catch {
            break;
          }
        }
        const info = {
          providerIDs: [...providerIDs],
          parentID: session?.parentID || session?.parent?.id,
        };
        sessions.set(sessionID, { at: Date.now(), info });
        return info;
      } catch {
        return null;
      }
    };

    const guarded = (info) => {
      if (!options.providers.length) return true;
      if (!info || !info.providerIDs.length) return true; // fail closed: an unknown model may be billed
      return info.providerIDs.some((id) => options.providers.includes(id));
    };

    let lastBlockNotify = 0;
    const notifyBlocked = (next) => {
      if (Date.now() - lastBlockNotify < BLOCK_NOTIFY_MS) return;
      lastBlockNotify = Date.now();
      send(
        "DeepSeek peak pricing: paused",
        `Session blocked until ${formatUtc(next)} (${formatLocal(next)}).`,
        "Basso",
      );
    };

    const blockReason = (next) =>
      `Paused: DeepSeek peak pricing is active (${PEAK_TEXT}), where API rates are 2x off-peak. ` +
      `This session resumes at ${formatUtc(next)} (${formatLocal(next)}). ` +
      `Set OPENCODE_OFFPEAK_DISABLE=1 to override.`;

    await ctx.session.hook("prompt", async (event) => {
      if (disabled) return;
      const sessionID = event?.sessionID || event?.session?.id;
      if (!sessionID) return;
      const now = nowDate();
      if (!isPeak(now)) return;
      const info = await sessionInfo(sessionID);
      // Subagents are guarded too. A child prompt at peak is refused, which stops the
      // conductor's dispatch instead of letting the worker run at 2x.
      if (!guarded(info)) return;
      const next = nextTransition(now);
      log(`blocked prompt session=${sessionID} providers=${info?.providerIDs.join(",") || "?"}`);
      notifyBlocked(next);
      try {
        await ctx.session.synthetic({
          sessionID,
          text: `Paused by off-peak guard: ${blockReason(next)}`,
        });
      } catch {
        // The thrown error below still reaches the caller.
      }
      throw new Error(blockReason(next));
    });

    if (options.blockTools) {
      await ctx.tool.hook("execute.before", async (event) => {
        if (disabled) return;
        const sessionID = event?.sessionID || event?.session?.id;
        if (!sessionID) return;
        const now = nowDate();
        if (!isPeak(now)) return;
        const info = await sessionInfo(sessionID);
        if (!guarded(info)) return;
        const next = nextTransition(now);
        log(`blocked tool session=${sessionID} providers=${info?.providerIDs.join(",") || "?"}`);
        notifyBlocked(next);
        throw new Error(blockReason(next));
      });
    }

    log(
      `loaded: state=${isPeak(nowDate()) ? "peak" : "offpeak"} providers=${options.providers.join(",") || "*"} ` +
        `blockTools=${options.blockTools} notify=${options.notifyEnabled} disabled=${disabled}`,
    );

    return () => {
      clearInterval(timer);
      sessions.clear();
    };
  },
};
