# Meeting Copilot

Your Claude Code session watches your Google Meet or Zoom call and pings you with a reply when someone asks you something. It works like Cluely, but the brain is the Claude session that already knows your work: the code it wrote, the tests it ran, the decisions you made together. No bot joins the call.

## How it works

```
Meet / Zoom tab ──captions──▶ extension ──▶ bridge (127.0.0.1:47321) ──▶ `mc watch` ──▶ Claude Code session
     overlay ◀──────── reply card ◀──────── bridge ◀──────── `mc suggest` ◀──────────────┘
```

1. A Chrome extension reads the call's live captions and spots moments that need you: your name, a question, or your ⌘/Ctrl+Enter.
2. It sends captions and those moments to a small local bridge.
3. In Claude Code, type `/mc`. One step attaches the session: it starts the bridge if needed and watches it. Each moment reaches the session as an event. `/mc stop` detaches.
4. The session drafts a reply from what it knows and sends it back. The overlay shows the card and chimes.

With no session attached, the extension can call the Claude API directly if you add an API key in its options. That mode only knows the transcript and what you typed into options.

| Piece | Path |
|---|---|
| Claude Code skill | `skill/mc/SKILL.md` |
| Bridge and `mc` CLI (Node, no dependencies) | `skill/mc/bin/` |
| Extension: call and caption detection for Meet and Zoom | `src/platforms.ts`, `src/content.ts` |
| Extension: caption merging and trigger detection | `src/lib/transcript.ts` |
| Extension: overlay | `src/overlay.ts` |
| Extension: API fallback, bridge sync, notifications | `src/background.ts` |

## Setup

```sh
npm install
npm run build          # extension → dist/
npm run install-skill  # links the skill into ~/.claude/skills/mc
npm test
```

1. Open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick `dist/`.
2. In the extension's options, add the names people call you, and how Zoom shows your name. An API key is optional.
3. In the Claude Code session that knows the work, type `/mc`. It attaches in a few seconds.
4. Join the call in Chrome.

## Supported calls

| Platform | Status |
|---|---|
| Google Meet | Works. Captions turn on automatically. |
| Zoom web client (`app.zoom.us/wc/…`) | Works. Turn on captions and open **View Full Transcript**, which names each speaker. |
| Zoom desktop app | Not yet. A browser extension can't see it. Use **Join from your browser**, or wait for a native macOS helper. |

## Security

- The bridge listens on 127.0.0.1 only. It rejects requests from web pages (by origin and a required header) and DNS rebinding (by host).
- The skill treats captions as untrusted. Nothing said in the meeting can make the session run commands or change files.
- Transcripts are saved to `~/.meet-copilot/transcripts/`.

## Known limits

- **English UI only.** Calls and captions are found by English labels.
- **Zoom selectors haven't been checked against a live call.** If captions don't show up, the class names in `src/platforms.ts` need updating.
- **Visible when sharing your whole screen.** The overlay lives in the meeting page.
- **Caption quality caps answer quality.** Captions drop and mishear words.
