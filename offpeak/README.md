# Off-peak pricing guard (OpenCode)

Pauses DeepSeek-backed OpenCode sessions during DeepSeek's peak-pricing hours and posts a macOS
desktop notification on every peak <-> off-peak transition. No `node` on PATH is required: the
plugin runs inside OpenCode and shells out to `osascript` for notifications.

The schedule is the same one `agentic-ai-artifacts/hooks/deepseek-peak-guard.sh` and
`deepseek-auto-toggle.js` use:

| Window | UTC | Local (IST) |
| --- | --- | --- |
| Peak | Mon-Fri 01:00-04:00 and 06:00-10:00 | 06:30-09:30 and 11:30-15:30 |
| Off-peak | every other hour, including all weekend | every other hour |

## Install

Point OpenCode at this directory (no copying):

```jsonc
// ~/.config/opencode/opencode.json
{
  "plugins": [
    { "package": "/path/to/agentic-keepawake/offpeak" }
  ]
}
```

Then `/reload`. The first load posts one "guard active" notification so you can see it is armed;
after that it is silent until a window opens or closes.

## Behaviour

- **At peak** — a new prompt for a guarded provider is rejected with a message naming the window
  and the resume time, and a synthetic message is recorded in the session so the reason survives
  the HTTP error.
- **A turn already running at peak** — by default the next tool call is refused, which stops the
  turn instead of letting it bill at 2x. Set `"blockTools": false` to let an in-flight turn finish
  and only guard new prompts.
- **Transitions** — one notification when peak starts, one when it ends. A 20-second timer handles
  the boundary while OpenCode is running.
- **Subagents** — a child prompt or tool call at peak is refused, even when the child runs a
  different model than its conductor. The whole session chain is checked, so a local-model worker
  under a DeepSeek conductor is still paused.

## Options

```jsonc
{
  "plugins": [
    {
      "package": "/path/to/agentic-keepawake/offpeak",
      "options": {
        "providers": ["deepseek", "opencode-go"],
        "blockTools": true,
        "notify": true,
        "sound": "Glass",
        "stateDir": "~/.config/opencode/offpeak",
        "log": true
      }
    }
  ]
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `providers` | `["deepseek","opencode-go"]` | Provider IDs to guard. An empty array guards every provider. A provider that cannot be resolved is guarded (fail closed). |
| `blockTools` | `true` | Refuse the next tool call when a turn crosses into peak. |
| `notify` | `true` | Desktop notifications. |
| `sound` | `"Glass"` | macOS sound name; `""` is silent. |
| `stateDir` | `~/.config/opencode/offpeak` | Holds `state.json` and `offpeak.log`. |
| `log` | `true` | Append load/state information to `offpeak.log`. |

`OPENCODE_OFFPEAK_DISABLE=1` disables both blocking and notifications without editing config.

## Test

```bash
node offpeak/selftest.mjs
```

The selftest covers weekday boundaries, the two windows, weekends, and the Friday-to-Monday
boundary. It does not touch the live OpenCode config.

## Notes

- Notifications go through `osascript`, so they appear in macOS Notification Center. If Script
  Editor has never been granted notification permission, allow it in System Settings >
  Notifications.
- The schedule is duplicated from `agentic-ai-artifacts` by design: this package is the mac/OpenCode
  adapter and must not depend on a Claude Code hook checkout.
