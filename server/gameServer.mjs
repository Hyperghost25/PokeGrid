import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.GAME_PORT || process.env.PVP_PORT || 5177);
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const WORLD_PATH = path.join(ROOT, 'client/public/world.json');
const DB_PATH = path.join(ROOT, 'client/public/data/firered_db.json');
const SAVE_DIR = path.join(__dirname, 'data');
const SAVE_PATH = path.join(SAVE_DIR, 'players.json');

const world = JSON.parse(fs.readFileSync(WORLD_PATH, 'utf8'));
const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));

const SEM_TALL_GRASS = 1;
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

const WILD_POOL = [
  { species: 'pidgey', minLv: 2, maxLv: 5, weight: 32 },
  { species: 'rattata', minLv: 2, maxLv: 5, weight: 30 },
  { species: 'caterpie', minLv: 3, maxLv: 5, weight: 15 },
  { species: 'weedle', minLv: 3, maxLv: 5, weight: 15 },
  { species: 'pikachu', minLv: 4, maxLv: 6, weight: 8 },
];

function rollWildEncounterServer(party, repelSteps) {
  const totalWeight = WILD_POOL.reduce((s, e) => s + e.weight, 0);
  let r = crypto.randomInt(0, totalWeight);
  let chosen = WILD_POOL[0];
  for (const entry of WILD_POOL) {
    if (r < entry.weight) {
      chosen = entry;
      break;
    }
    r -= entry.weight;
  }
  const level = crypto.randomInt(chosen.minLv, chosen.maxLv + 1);
  if (repelSteps > 0 && Array.isArray(party)) {
    const lead = party.find((m) => m.hp > 0);
    if (lead && level < lead.level) return null;
  }
  const sp = db.species[chosen.species];
  const learnset = sp?.learnset ?? [];
  const moves = learnset
    .filter((l) => l.level <= level)
    .slice(-4)
    .map((l) => db.moves[l.move]?.id ?? 33);
  if (moves.length === 0) moves.push(33); // Tackle

  return {
    encounterId: crypto.randomUUID(),
    species: chosen.species,
    speciesId: sp?.id ?? 16,
    level,
    moves,
    seed: crypto.randomInt(1, 0x7fffffff),
    terrain: 'grass',
  };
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
      playerId: null,
      room: null,
      grassSteps: 0,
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
          socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
          continue;
        }
        if (opcode !== 0x1) continue;

        if (mask) {
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        }

        let msg;
        try {
          msg = JSON.parse(payload.toString('utf8'));
        } catch {
          continue;
        }

        // 1. Player Authentication & Authoritative State Hydration
        if (msg.type === 'auth' && typeof msg.playerId === 'string') {
          const pid = msg.playerId.trim().slice(0, 48);
          if (!pid) continue;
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
          for (const [otherId, otherClient] of onlineClients) {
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
          continue;
        }

        // 2. Authoritative Overworld Movement + Server RNG Wild Encounter Roll
        if (msg.type === 'move' && client.playerId) {
          const rec = playerStore.get(client.playerId);
          if (!rec) continue;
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

            // Server-side tall grass encounter check (every 5th tall-grass step)
            const sem = world.grid[nr * world.width + nc];
            if (sem === SEM_TALL_GRASS) {
              client.grassSteps = (client.grassSteps + 1) % 5;
              if (client.grassSteps === 0) {
                const enc = rollWildEncounterServer(rec.state?.party, rec.state?.repelSteps ?? 0);
                if (enc) {
                  sendJson(client, { type: 'wild_encounter', encounter: enc });
                }
              }
            }
          } else {
            // Snap client back to authoritative position
            sendJson(client, {
              type: 'pos_correct',
              row: rec.row,
              col: rec.col,
              facing: rec.facing,
            });
          }
          continue;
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
          continue;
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
          continue;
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
          continue;
        }

        if (msg.type === 'sync_state' && client.playerId && msg.state) {
          const rec = playerStore.get(client.playerId);
          if (rec) {
            rec.state = msg.state;
            scheduleSave();
          }
          continue;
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
          continue;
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
            continue;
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
          continue;
        }

        if (client.room) {
          broadcastRoom(client.room, client.peerId, {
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

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createGameServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[PokeGrid GameServer] authoritative WS+HTTP listening on port ${PORT}`);
  });
}
