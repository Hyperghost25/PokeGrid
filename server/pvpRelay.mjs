import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PVP_PORT || 5177);
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** Map<roomCode, Set<{ socket, peerId }>> */
const rooms = new Map();

function encodeWsText(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendJson(client, obj) {
  if (!client?.socket || client.socket.destroyed) return;
  try {
    client.socket.write(encodeWsText(JSON.stringify(obj)));
  } catch {
    // Ignore closed sockets
  }
}

function broadcastToRoom(roomCode, senderPeerId, obj) {
  const set = rooms.get(roomCode);
  if (!set) return;
  for (const peer of set) {
    if (peer.peerId !== senderPeerId) {
      sendJson(peer, obj);
    }
  }
}

function cleanupClient(client) {
  if (!client.room) return;
  const set = rooms.get(client.room);
  if (!set) return;
  set.delete(client);
  broadcastToRoom(client.room, client.peerId, {
    type: 'peer_left',
    room: client.room,
    peerId: client.peerId,
  });
  if (set.size === 0) rooms.delete(client.room);
  client.room = null;
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '',
      '',
    ].join('\r\n')
  );

  const client = {
    socket,
    peerId: crypto.randomUUID(),
    room: null,
  };

  let buf = Buffer.alloc(0);

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;

      const mask = masked ? buf.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
      buf = buf.subarray(offset + maskLen + len);

      if (opcode === 0x8) {
        socket.end();
        cleanupClient(client);
        return;
      }
      if (opcode === 0x9) {
        // Pong
        const pong = Buffer.concat([Buffer.from([0x8a, payload.length]), payload]);
        socket.write(pong);
        continue;
      }
      if (opcode !== 0x1) continue;

      if (mask) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= mask[i % 4];
        }
      }

      let msg;
      try {
        msg = JSON.parse(payload.toString('utf8'));
      } catch {
        continue;
      }

      if (msg.type === 'join' && typeof msg.room === 'string') {
        cleanupClient(client);
        const code = msg.room.trim().toUpperCase().slice(0, 8) || 'GRID';
        let set = rooms.get(code);
        if (!set) {
          set = new Set();
          rooms.set(code, set);
        }
        if (set.size >= 2) {
          sendJson(client, { type: 'room_full', room: code });
          continue;
        }
        client.room = code;
        client.peerId = typeof msg.peerId === 'string' && msg.peerId ? msg.peerId : client.peerId;
        set.add(client);
        sendJson(client, { type: 'joined', room: code, peerId: client.peerId, peers: set.size });
        broadcastToRoom(code, client.peerId, {
          type: 'peer_hello',
          room: code,
          peerId: client.peerId,
          trainer: msg.trainer,
          party: msg.party,
          seed: msg.seed,
        });
      } else if (client.room) {
        broadcastToRoom(client.room, client.peerId, {
          ...msg,
          room: client.room,
          peerId: client.peerId,
        });
      }
    }
  });

  socket.on('close', () => cleanupClient(client));
  socket.on('error', () => cleanupClient(client));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[PokeGrid PVP Relay] listening on ws://0.0.0.0:${PORT}`);
});
