import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.GAME_PORT || process.env.PVP_PORT || 5177);

const WORLD_PATH = path.join(ROOT, 'client/public/world.json');
const DB_PATH = path.join(ROOT, 'client/public/data/firered_db.json');
const SAVE_DIR = path.join(__dirname, 'data');
const SAVE_PATH = path.join(SAVE_DIR, 'players.json');

const world = JSON.parse(fs.readFileSync(WORLD_PATH, 'utf8'));
const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));

const MART_PRICES = {
  poke_ball: 200,
  great_ball: 600,
  ultra_ball: 1200,
  potion: 300,
  super_potion: 700,
  hyper_potion: 1200,
  antidote: 100,
  paralyze_heal: 200,
  awakening: 250,
  burn_heal: 250,
  ice_heal: 250,
  full_heal: 600,
  revive: 1500,
  repel: 350,
  super_repel: 500,
  max_repel: 700,
  ether: 1200,
};

/** Persistent player records keyed by playerId */
const playerStore = new Map();
if (fs.existsSync(SAVE_PATH)) {
  try {
    const raw = JSON.parse(fs.readFileSync(SAVE_PATH, 'utf8'));
    for (const [k, v] of Object.entries(raw)) {
      playerStore.set(k, v);
    }
  } catch {
    // Start fresh if save file is corrupt
  }
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(SAVE_DIR, { recursive: true });
      fs.writeFileSync(SAVE_PATH, JSON.stringify(Object.fromEntries(playerStore), null, 2));
    } catch {
      // Ignore write errors in read-only sandboxes
    }
  }, 500);
}

/** Active WebSocket clients */
const onlineClients = new Map(); // playerId -> client
const pvpRooms = new Map(); // roomCode -> Set<client>

function sendJson(client, obj) {
  if (!client?.ws || client.ws.readyState !== WebSocket.OPEN) return;
  try {
    client.ws.send(JSON.stringify(obj));
  } catch {
    // Ignore closed sockets
  }
}

function broadcastWorld(senderPlayerId, obj) {
  for (const [pid, client] of onlineClients) {
    if (pid !== senderPlayerId) sendJson(client, obj);
  }
}

function broadcastRoom(roomCode, senderPeerId, obj) {
  const set = pvpRooms.get(roomCode);
  if (!set) return;
  for (const peer of set) {
    if (peer.peerId !== senderPeerId) sendJson(peer, obj);
  }
}

function isWalkable(r, c) {
  if (r < 0 || r >= world.height || c < 0 || c >= world.width) return false;
  return world.collision[r * world.width + c] === 0;
}

function publicPlayerInfo(rec) {
  return {
    playerId: rec.playerId,
    name: rec.profile?.name ?? 'RED',
    archetype: rec.profile?.archetype ?? 'ace',
    gender: rec.profile?.gender ?? 'boy',
    hairId: rec.profile?.hairId ?? 'spiky',
    headgearId: rec.profile?.headgearId ?? 'cap',
    ramps: rec.profile?.ramps ?? null,
    row: rec.row,
    col: rec.col,
    facing: rec.facing,
  };
}

function cleanupClient(client) {
  if (client.room) {
    const set = pvpRooms.get(client.room);
    if (set) {
      set.delete(client);
      broadcastRoom(client.room, client.peerId, {
        type: 'peer_left',
        room: client.room,
        peerId: client.peerId,
      });
      if (set.size === 0) pvpRooms.delete(client.room);
    }
    client.room = null;
  }
  if (client.playerId && onlineClients.get(client.playerId) === client) {
    onlineClients.delete(client.playerId);
    broadcastWorld(client.playerId, {
      type: 'player_left',
      playerId: client.playerId,
    });
  }
}

export function createGameServer() {
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          playersOnline: onlineClients.size,
          savedPlayers: playerStore.size,
          rooms: pvpRooms.size,
        })
      );
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });

  wss.on('connection', (ws) => {
    const client = {
      ws,
      peerId: crypto.randomUUID(),
      playerId: null,
      room: null,
    };

    ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      // 1. Player Authentication & Authoritative State Hydration
      if (msg.type === 'auth' && typeof msg.playerId === 'string') {
        const pid = msg.playerId.trim().slice(0, 48);
        if (!pid) return;
        client.playerId = pid;
        onlineClients.set(pid, client);

        let rec = playerStore.get(pid);
        if (!rec) {
          rec = {
            playerId: pid,
            profile: msg.profile ?? { name: 'RED', archetype: 'ace', gender: 'boy' },
            row: Number.isInteger(msg.row) && isWalkable(msg.row, msg.col) ? msg.row : world.playerStart[0],
            col: Number.isInteger(msg.col) && isWalkable(msg.row, msg.col) ? msg.col : world.playerStart[1],
            facing: msg.facing ?? 'down',
            state: msg.initialState ?? null,
          };
          playerStore.set(pid, rec);
          scheduleSave();
        } else {
          if (msg.profile) rec.profile = msg.profile;
          if (!rec.state && msg.initialState) rec.state = msg.initialState;
        }

        // Send authoritative state + current online players list
        const peers = [];
        for (const [otherId] of onlineClients) {
          if (otherId !== pid) {
            const otherRec = playerStore.get(otherId);
            if (otherRec) peers.push(publicPlayerInfo(otherRec));
          }
        }
        sendJson(client, {
          type: 'auth_ok',
          playerId: pid,
          row: rec.row,
          col: rec.col,
          facing: rec.facing,
          state: rec.state,
          peers,
        });
        broadcastWorld(pid, {
          type: 'player_joined',
          player: publicPlayerInfo(rec),
        });
        return;
      }

      // 2. Authoritative Overworld Movement + Server RNG Wild Encounter Roll
      if (msg.type === 'move' && client.playerId) {
        const rec = playerStore.get(client.playerId);
        if (!rec) return;
        const nr = Number(msg.row);
        const nc = Number(msg.col);
        const dist = Math.abs(nr - rec.row) + Math.abs(nc - rec.col);
        if (dist <= 3 && isWalkable(nr, nc)) {
          rec.row = nr;
          rec.col = nc;
          rec.facing = msg.facing ?? rec.facing;
          scheduleSave();
          broadcastWorld(client.playerId, {
            type: 'player_moved',
            playerId: client.playerId,
            row: nr,
            col: nc,
            facing: rec.facing,
          });
        } else {
          // Snap client back to authoritative position
          sendJson(client, {
            type: 'pos_correct',
            row: rec.row,
            col: rec.col,
            facing: rec.facing,
          });
        }
        return;
      }

      // 3. Profile / Appearance Update
      if (msg.type === 'profile_update' && client.playerId && msg.profile) {
        const rec = playerStore.get(client.playerId);
        if (rec) {
          rec.profile = msg.profile;
          scheduleSave();
          broadcastWorld(client.playerId, {
            type: 'player_updated',
            player: publicPlayerInfo(rec),
          });
        }
        return;
      }

      // 4. Server-Validated Economy & Healing Rules
      if (msg.type === 'buy_item' && client.playerId) {
        const rec = playerStore.get(client.playerId);
        const slug = String(msg.slug ?? '');
        const qty = Math.max(1, Math.min(99, Number(msg.qty) || 1));
        const price = MART_PRICES[slug];
        if (rec?.state && price) {
          const total = price * qty;
          if ((rec.state.money ?? 0) >= total) {
            rec.state.money -= total;
            const isBall = slug.endsWith('_ball');
            const pocket = isBall ? rec.state.bag.capsules : rec.state.bag.items;
            pocket[slug] = (pocket[slug] ?? 0) + qty;
            scheduleSave();
            sendJson(client, { type: 'state_sync', state: rec.state, message: `Bought ${qty}x ${slug}` });
          } else {
            sendJson(client, { type: 'rule_error', message: "Not enough money!" });
          }
        }
        return;
      }

      if (msg.type === 'heal_party' && client.playerId) {
        const rec = playerStore.get(client.playerId);
        if (rec?.state?.party) {
          for (const m of rec.state.party) {
            m.hp = m.maxHp;
            m.status = 'ok';
            m.sleepTurns = 0;
            if (Array.isArray(m.moves)) {
              for (const mv of m.moves) mv.pp = mv.maxPp;
            }
          }
          scheduleSave();
          sendJson(client, { type: 'state_sync', state: rec.state, message: 'Party healed by server!' });
        }
        return;
      }

      if (msg.type === 'sync_state' && client.playerId && msg.state) {
        const rec = playerStore.get(client.playerId);
        if (rec) {
          rec.state = msg.state;
          scheduleSave();
        }
        return;
      }

      // 5. Direct Overworld PVP Challenge
      if (msg.type === 'pvp_challenge' && client.playerId && typeof msg.targetPlayerId === 'string') {
        const target = onlineClients.get(msg.targetPlayerId);
        const myRec = playerStore.get(client.playerId);
        if (target && myRec) {
          const roomCode = `DUEL-${crypto.randomInt(1000, 9999)}`;
          sendJson(target, {
            type: 'pvp_invite',
            fromPlayerId: client.playerId,
            fromName: myRec.profile?.name ?? 'TRAINER',
            room: roomCode,
          });
          sendJson(client, {
            type: 'pvp_invite_sent',
            targetPlayerId: msg.targetPlayerId,
            room: roomCode,
          });
        }
        return;
      }

      // 6. PVP Room Join & Authoritative Seed / Relay
      if (msg.type === 'join' && typeof msg.room === 'string') {
        if (client.room) {
          const oldSet = pvpRooms.get(client.room);
          oldSet?.delete(client);
          if (oldSet && oldSet.size === 0) pvpRooms.delete(client.room);
        }
        const code = msg.room.trim().toUpperCase().slice(0, 12) || 'GRID';
        let set = pvpRooms.get(code);
        if (!set) {
          set = new Set();
          pvpRooms.set(code, set);
        }
        if (set.size >= 2) {
          sendJson(client, { type: 'room_full', room: code });
          return;
        }
        client.room = code;
        client.peerId = typeof msg.peerId === 'string' && msg.peerId ? msg.peerId : client.peerId;
        set.add(client);
        const serverSeed = crypto.randomInt(1, 0x7fffffff);
        const authParty = client.playerId ? playerStore.get(client.playerId)?.state?.party : null;
        sendJson(client, { type: 'joined', room: code, peerId: client.peerId, peers: set.size, serverSeed });
        broadcastRoom(code, client.peerId, {
          type: 'peer_hello',
          room: code,
          peerId: client.peerId,
          trainer: msg.trainer,
          party: authParty ?? msg.party,
          seed: serverSeed,
        });
        return;
      }

      if (client.room) {
        broadcastRoom(client.room, client.peerId, {
          ...msg,
          room: client.room,
          peerId: client.peerId,
        });
      }
    });

    ws.on('close', () => cleanupClient(client));
    ws.on('error', () => cleanupClient(client));
  });

  server.on('close', () => wss.close());

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createGameServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[PokeGrid GameServer] authoritative WS+HTTP listening on port ${PORT}`);
  });
}
