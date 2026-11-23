// DeepSeek peak-pricing schedule. Kept in one place so the plugin, its selftest and the
// README cannot drift apart.
//
// Peak is 01:00-04:00 and 06:00-10:00 UTC, Monday-Friday. Every other hour, including all
// weekend hours, is off-peak. This is the same window as
// agentic-ai-artifacts/hooks/deepseek-peak-guard.sh and deepseek-auto-toggle.js.

export const PEAK_WINDOWS = [
  [1, 4],
  [6, 10],
];

export const PEAK_TEXT = "01:00-04:00 and 06:00-10:00 UTC, Mon-Fri";

export function isPeak(now = new Date()) {
  const dow = now.getUTCDay(); // 0=Sun ... 6=Sat
  if (dow === 0 || dow === 6) return false;
  const hour = now.getUTCHours();
  return PEAK_WINDOWS.some(([start, end]) => hour >= start && hour < end);
}

// The next boundary is always a window edge on a weekday, so only those instants need
// checking. Scanning a full week also covers Friday 10:00 -> Monday 01:00.
export function nextTransition(now = new Date()) {
  const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let best = Infinity;
  for (let day = 0; day <= 7; day++) {
    const date = new Date(base + day * 86400000);
    const dow = date.getUTCDay();
    if (dow === 0 || dow === 6) continue;
    for (const [start, end] of PEAK_WINDOWS) {
      for (const hour of [start, end]) {
        const t = Date.UTC(
          date.getUTCFullYear(),
          date.getUTCMonth(),
          date.getUTCDate(),
          hour,
          0,
          0,
          0,
        );
        if (t > now.getTime() && t < best) best = t;
      }
    }
  }
  return new Date(best);
}

export function formatUtc(date) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date) + " UTC";
}

export function formatLocal(date) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(date);
}
