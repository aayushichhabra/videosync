const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// Predefined video list
const VIDEOS = [
  { id: 'big-buck-bunny', title: 'Big Buck Bunny', src: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4' },
  { id: 'elephants-dream', title: 'Elephants Dream', src: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4' },
  { id: 'for-bigger-blazes', title: 'For Bigger Blazes', src: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4' },
  { id: 'for-bigger-escape', title: 'For Bigger Escape', src: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscape.mp4' },
];

// Authoritative session state
let sessionState = {
  videoId: VIDEOS[0].id,
  status: 'paused', // 'playing' | 'paused' | 'loading'
  basePositionMs: 0,
  baseServerTimeMs: Date.now(),
  version: 0,
  videoDurationMs: 0,
};

// Connected clients
const clients = new Map(); // socketId -> { id, displayId, socket, lastReport, clockOffsetMs, lastPing }

// Settings
const STATUS_INTERVAL_MS = 500;
const HEARTBEAT_TIMEOUT_MS = 30000;  // 30s instead of 5s
const DRIFT_SMALL_THRESHOLD_MS = 150;
const DRIFT_LARGE_THRESHOLD_MS = 1000;
const CORRECTION_COOLDOWN_MS = 2000;

// Helper: calculate expected position at a given server time
function getExpectedPosition(serverTimeMs = Date.now()) {
  if (sessionState.status === 'playing') {
    return sessionState.basePositionMs + (serverTimeMs - sessionState.baseServerTimeMs);
  }
  return sessionState.basePositionMs;
}

// Helper: broadcast state to all controllers
function broadcastStateToControllers() {
  const clientList = Array.from(clients.values()).map(c => ({
    displayId: c.displayId,
    socketId: c.socket.id,
    connected: c.socket.connected,
    joinedAt: c.joinedAt,
    lastReport: c.lastReport,
    clockOffsetMs: c.clockOffsetMs,
  }));
  io.to('controller').emit('state', {
    ...sessionState,
    expectedPositionMs: getExpectedPosition(),
    clients: clientList,
    videos: VIDEOS,
  });
}

// Helper: broadcast state to a specific display
function sendStateToDisplay(socket) {
  const expectedPositionMs = getExpectedPosition();
  socket.emit('state', {
    ...sessionState,
    expectedPositionMs,
    serverTimeMs: Date.now(),
    videos: VIDEOS,
  });
}

// Update session state and broadcast
function updateSessionState(updates) {
  const now = Date.now();
  const expectedNow = getExpectedPosition(now);
  
  sessionState = {
    ...sessionState,
    ...updates,
    basePositionMs: updates.basePositionMs ?? expectedNow,
    baseServerTimeMs: now,
    version: sessionState.version + 1,
  };
  
  broadcastStateToControllers();
  io.to('display').emit('state', {
    ...sessionState,
    expectedPositionMs: getExpectedPosition(),
    serverTimeMs: now,
    videos: VIDEOS,
  });
}

// Clock sync: handle ping/pong for NTP-style offset calculation
function handlePing(socket, clientSendTime) {
  const serverReceiveTime = Date.now();
  const serverSendTime = Date.now();
  socket.emit('pong', { clientSendTime, serverReceiveTime, serverSendTime });
}

// Periodic cleanup of stale clients
setInterval(() => {
  const now = Date.now();
  for (const [socketId, client] of clients.entries()) {
    const lastActivity = client.lastReport?.timestamp ?? client.lastPing ?? client.joinedAt ?? client.socket.handshake.time;
    if (now - lastActivity > HEARTBEAT_TIMEOUT_MS) {
      console.log(`Disconnecting stale client: ${client.displayId} (inactive ${now - lastActivity}ms)`);
      client.socket.disconnect(true);
    }
  }
}, HEARTBEAT_TIMEOUT_MS);

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`);
  
  // Join room based on role
  socket.on('join', ({ role, displayId }) => {
    if (role === 'controller') {
      socket.join('controller');
      broadcastStateToControllers();
    } else if (role === 'display') {
      socket.join('display');
      const clientDisplayId = displayId || `display-${socket.id.slice(0, 6)}`;
      
      clients.set(socket.id, {
        id: socket.id,
        displayId: clientDisplayId,
        socket,
        lastReport: null,
        clockOffsetMs: 0,
        lastPing: 0,
        correctionCooldownUntil: 0,
        joinedAt: Date.now(),
      });
      
      // Send initial state
      sendStateToDisplay(socket);
      broadcastStateToControllers();
      
      // Start clock sync
      const syncInterval = setInterval(() => {
        if (socket.connected) {
          handlePing(socket, Date.now());
        } else {
          clearInterval(syncInterval);
        }
      }, 1000);
      
      socket.on('disconnect', () => {
        clearInterval(syncInterval);
      });
    }
  });
  
  // Controller commands
  socket.on('command', ({ action, payload }) => {
    if (!socket.rooms.has('controller')) return;
    
    switch (action) {
      case 'play':
        updateSessionState({ status: 'playing' });
        break;
      case 'pause':
        updateSessionState({ status: 'paused' });
        break;
      case 'seek':
        updateSessionState({ 
          status: 'playing',
          basePositionMs: Math.max(0, payload.positionMs),
        });
        break;
      case 'restart':
        updateSessionState({ 
          status: 'playing',
          basePositionMs: 0,
        });
        break;
      case 'selectVideo':
        const video = VIDEOS.find(v => v.id === payload.videoId);
        if (video) {
          updateSessionState({ 
            videoId: video.id,
            status: 'playing',
            basePositionMs: 0,
          });
        }
        break;
    }
  });
  
  // Display status reports
  socket.on('status', (report) => {
    const client = clients.get(socket.id);
    if (!client) return;
    
    const serverTimeMs = Date.now();
    const expectedPos = getExpectedPosition(serverTimeMs);
    const driftMs = report.positionMs - expectedPos;
    
    // Track video duration from displays
    if (report.durationMs && report.durationMs > sessionState.videoDurationMs) {
      sessionState.videoDurationMs = report.durationMs;
    }
    
    client.lastReport = {
      ...report,
      timestamp: serverTimeMs,
      driftMs,
      expectedPositionMs: expectedPos,
    };
    
    // Drift correction logic (server tells display what to do)
    if (report.state === 'playing' && Math.abs(driftMs) > DRIFT_SMALL_THRESHOLD_MS) {
      const now = Date.now();
      if (now > (client.correctionCooldownUntil || 0)) {
        if (Math.abs(driftMs) > DRIFT_LARGE_THRESHOLD_MS) {
          // Hard seek
          socket.emit('correct', { type: 'seek', positionMs: expectedPos });
          client.correctionCooldownUntil = now + CORRECTION_COOLDOWN_MS;
        } else {
          // Rate nudge
          const rate = driftMs > 0 ? 0.95 : 1.05;
          socket.emit('correct', { type: 'rate', rate, durationMs: Math.min(2000, Math.abs(driftMs) * 2) });
        }
      }
    }
    
    broadcastStateToControllers();
  });
  
  // Clock sync pong response
  socket.on('pong', ({ clientSendTime, serverReceiveTime, serverSendTime, clientReceiveTime }) => {
    const client = clients.get(socket.id);
    if (!client) return;
    
    // NTP offset calculation
    const roundTrip = clientReceiveTime - clientSendTime;
    const serverProcessing = serverSendTime - serverReceiveTime;
    const networkDelay = (roundTrip - serverProcessing) / 2;
    const offset = serverReceiveTime + networkDelay - clientSendTime;
    
    // Smooth the offset with exponential moving average
    client.clockOffsetMs = client.clockOffsetMs * 0.8 + offset * 0.2;
    client.lastPing = Date.now();  // Track activity
  });
  
  socket.on('disconnect', (reason) => {
    console.log(`Client disconnected: ${socket.id}, reason: ${reason}`);
    clients.delete(socket.id);
    broadcastStateToControllers();
  });
});

const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log(`Controller: http://localhost:${PORT}/controller.html`);
  console.log(`Display: http://localhost:${PORT}/display.html`);
});