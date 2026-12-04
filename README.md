# Video Sync

A real-time video synchronization system where a Controller manages playback across multiple Display clients. Built for the BrandContext Dual-App Video Sync Challenge.

## What It Does

- **Controller** — Pick a video, play/pause/seek/restart, see all connected displays with their sync status
- **Displays** — Load the video, stay in sync with the controller, show debug info (position, drift, clock offset)
- **Server** — Single source of truth for playback state, calculates drift, auto-corrects displays that fall out of sync

## Quick Start

```bash
npm install
npm start
```

Then open in your browser:
- **Controller:** `http://localhost:3000/controller.html`
- **Display #1:** `http://localhost:3000/display.html` (new tab)
- **Display #2:** `http://localhost:3000/display.html` (another tab)

Click **Play** on the controller — both displays start playing in sync.

## How It Works

### Server Authority
The server owns the playback state:
```js
{
  videoId: 'big-buck-bunny',
  status: 'playing',        // or 'paused'
  basePositionMs: 45000,    // position at baseServerTimeMs
  baseServerTimeMs: 1700000000000,
  version: 42               // increments on every command
}
```

**Expected position** = `basePositionMs + (now - baseServerTimeMs)` when playing, frozen when paused.

Every controller command (play, pause, seek, restart, select video) updates the base position/time, bumps the version, and broadcasts to all clients.

### Clock Sync (NTP-style)
Displays ping the server every second. Server responds with timestamps. Display calculates clock offset:
```
offset = serverReceiveTime + (roundTrip - serverProcessing)/2 - clientSendTime
```
Smoothed with exponential moving average (α=0.2). This lets displays compute expected position locally without waiting for server messages.

### Drift Detection & Correction
Displays send status every 500ms: position, state, version. Server computes drift = reportedPosition - expectedPosition.

| Drift | Action |
|-------|--------|
| < 150ms | Ignore (below perception threshold) |
| 150–1000ms | Rate nudge (0.95x or 1.05x) for up to 2s |
| > 1000ms | Hard seek to expected position |

2-second cooldown prevents oscillation. Corrections skipped while buffering.

## Deploy

Any Node host with WebSocket support (Render, Railway, Fly.io):

1. Push to GitHub
2. Connect repo to Render
3. Build: `npm install` | Start: `node server.js` | Port: `10000` (or `$PORT`)

## Trade-offs

| Choice | Why | Downside |
|--------|-----|----------|
| Single Node + Socket.IO | Simple, one deploy | No horizontal scaling |
| NTP clock sync | Works on LAN | Higher variance over internet |
| Server-initiated correction | Single source of truth | Adds 1 RTT latency |
| Fixed rate nudge (0.95/1.05) | Simple | Could use PID for smoother convergence |
| Static CDN videos | No transcoding needed | Limited to predefined list |

## What's Not Done (Future Work)

- Redis-backed state for horizontal scaling
- Adaptive thresholds per client
- PID controller for rate adjustment
- Reconnection resilience (persist state across reloads)
- Historical drift metrics dashboard
- Authentication / video upload

## License

MIT