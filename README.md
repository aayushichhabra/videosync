# Video Sync - Real-time Multi-Display Video Synchronization

A real-time system where a Controller application manages video playback on multiple Display applications with drift detection and automatic correction.

## Architecture

**Single Node.js application** using Express + Socket.IO serving two static pages:
- `/controller.html` - Controller interface
- `/display.html` - Display client (open in multiple tabs/windows)

Deployed as a single service on Render/Railway/Fly.io (WebSocket support required).

## Core Design

### Authoritative State (Server)

```javascript
{
  videoId: 'big-buck-bunny',
  status: 'playing' | 'paused',
  basePositionMs: 0,        // Position at baseServerTimeMs
  baseServerTimeMs: Date.now(),
  version: 42               // Monotonically increasing
}
```

**Expected position calculation:**
- Paused: `basePositionMs`
- Playing: `basePositionMs + (now - baseServerTimeMs)`

Every command (play, pause, seek, restart, select video) updates `basePositionMs`, `baseServerTimeMs`, increments `version`, and broadcasts to all clients. Displays ignore stale versions.

### Clock Synchronization

Each Display runs NTP-style ping/pong on connect (every 1s):
1. Display sends `ping` with `clientSendTime`
2. Server responds `pong` with `serverReceiveTime`, `serverSendTime`
3. Display calculates offset: `offset = serverReceiveTime + (roundTrip - serverProcessing)/2 - clientSendTime`
4. Smoothed with EMA: `clockOffset = 0.8 * clockOffset + 0.2 * offset`

This lets Displays compute expected position locally without message latency.

### Status Reports (Display → Server)

Every 500ms, each Display sends:
```javascript
{
  positionMs: video.currentTime * 1000,
  state: 'playing' | 'paused' | 'loading',
  version: serverVersion,
  timestamp: Date.now()
}
```

Server computes drift: `reportedPosition - expectedPosition(at report timestamp)`. Broadcasts client table with drift to Controller.

### Drift Correction (Server → Display)

| Drift Magnitude | Action | Cooldown |
|----------------|--------|----------|
| < 150 ms | None (avoid jitter) | - |
| 150–1000 ms | Rate nudge (0.95x or 1.05x) for `min(2000, |drift|*2)` ms | 2s |
| > 1000 ms | Hard seek to expected position | 2s |

Correction skipped while Display is `loading` (buffering).

**Threshold justification:**
- **150 ms**: ~1 frame at 60fps; below human perception threshold for lip-sync / multi-screen offset
- **1000 ms**: Clearly noticeable; warrants disruptive hard seek
- **2s cooldown**: Prevents oscillation; gives rate nudge time to work

## Running Locally

```bash
npm install
npm start
# Controller: http://localhost:3000/controller.html
# Display:    http://localhost:3000/display.html (open multiple tabs)
```

## Deployment

Deploy to any Node.js host with WebSocket support (Render, Railway, Fly.io). Set `PORT` env var.

## Trade-offs & Limitations

| Aspect | Decision | Trade-off |
|--------|----------|-----------|
| Architecture | Single Node.js + Socket.IO | Simple deploy, but no horizontal scaling |
| Clock sync | NTP-style ping/pong | Works on LAN; higher variance over internet |
| Drift correction | Server-initiated | Single source of truth; adds 1 RTT latency |
| Rate nudge | Fixed 0.95/1.05 | Simple; could use PID for smoother convergence |
| Video source | Static CDN URLs | No upload/transcoding; limited to predefined list |

## What's Incomplete / Next Steps

1. **Horizontal scaling** - Redis-backed session state for multiple server instances
2. **Adaptive thresholds** - Learn network characteristics per client
3. **PID controller** - Smoother rate adjustment vs fixed nudge
4. **Reconnection resilience** - Client-side state persistence across reloads
5. **Metrics dashboard** - Historical drift graphs, correction frequency
6. **Authentication** - Token-based display registration
7. **Video upload/transcoding** - Dynamic video library

## API Reference

### Socket Events (Controller → Server)
- `join({ role: 'controller' })`
- `command({ action: 'play'|'pause'|'seek'|'restart'|'selectVideo', payload })`

### Socket Events (Display → Server)
- `join({ role: 'display', displayId })`
- `status({ positionMs, state, version, timestamp })`
- `pong({ clientSendTime, serverReceiveTime, serverSendTime, clientReceiveTime })`

### Socket Events (Server → Controller)
- `state({ ...sessionState, expectedPositionMs, clients[], videos[] })`

### Socket Events (Server → Display)
- `state({ ...sessionState, expectedPositionMs, serverTimeMs })`
- `correct({ type: 'seek', positionMs } | { type: 'rate', rate, durationMs })`
- `pong({ clientSendTime, serverReceiveTime, serverSendTime })`

## License

MIT