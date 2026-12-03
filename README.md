# Meet Copilot

A Chrome extension that watches your active Google Meet call and pings you when it's your turn to speak. It works like Cluely, but for meetings. No bot joins the call. It reads Meet's own live captions in your browser, sends the recent transcript to Claude, and shows a floating card with a suggested reply.

## How it works

| Piece | File | Job |
|---|---|---|
| Content script | `src/content.ts` | Detects an active call, turns captions on, reads caption blocks, spots triggers |
| Transcript logic | `src/lib/transcript.ts` | Merges Meet's rewritten captions into utterances; finds mentions and questions |
| Overlay | `src/overlay.ts` | Draggable glass card in a closed shadow DOM |
| Service worker | `src/background.ts` | Calls the Claude API, sends system notifications, handles hotkeys |
| Options | `src/options.ts`, `static/options.html` | API key, your names, meeting context, model, toggles |

Claude is asked at four moments:

- **Mention:** someone says one of your names. You get a ping right away, then a suggestion.
- **Question:** someone pauses after a question. Claude decides whether it's for you and pings only if so.
- **Periodic:** a quiet coaching check every 90 seconds by default. It shows a card only if it has something useful.
- **Manual:** press ⌘/Ctrl+Enter in the Meet tab, or Alt+Shift+A anywhere in Chrome.

A ping is a chime, a glowing card and, if the Meet tab isn't focused, a system notification. Clicking the notification brings the Meet tab back.

## Setup

```sh
npm install
npm run build        # outputs dist/
npm test             # transcript unit tests
```

1. Open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick `dist/`.
2. Click the extension icon to open settings.
3. Add an Anthropic API key from https://platform.claude.com/settings/keys, your names, and some context about you.
4. Join a Meet call. The overlay appears at the top of the tab.

## Known limits

- **Captions must be on.** The extension turns them on automatically. You can hide Meet's caption bar in options and they're still read.
- **English Meet UI only.** It finds the call and captions by English ARIA labels ("Leave call", "Captions").
- **Visible when sharing your whole screen.** The overlay is part of the Meet page, so sharing another tab or window is fine. Cluely hides from screen capture with a native window. That needs a desktop companion app, which is the natural v2.
- **The API key lives in browser storage.** That's fine for personal use. To sell this, put a small backend in front of the API.
- **Caption quality caps answer quality.** Meet's captions drop and mishear words.
