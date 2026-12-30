// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import net from 'node:net';
import { createGameServer } from '../../server/gameServer.mjs';

function connectWs(port: number): Promise<{
  send: (obj: unknown) => void;
  nextMsg: (predicate?: (msg: Record<string, unknown>) => boolean) => Promise<Record<string, unknown>>;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.connect(port, '127.0.0.1');
    const queue: Array<Record<string, unknown>> = [];
    const waiters: Array<(m: Record<string, unknown>) => void> = [];
    let buf = Buffer.alloc(0);
    let upgraded = false;

    const dispatch = (msg: Record<string, unknown>) => {
      const idx = waiters.findIndex((fn) => {
        // Waiter resolves itself if it accepts
        return true;
      });
      if (idx !== -1) {
        const w = waiters.shift()!;
        w(msg);
      } else {
        queue.push(msg);
      }
    };

    socket.on('connect', () => {
      socket.write(
        [
          'GET / HTTP/1.1',
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n')
      );
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const end = buf.indexOf('\r\n\r\n');
        if (end === -1) return;
        upgraded = true;
        buf = buf.subarray(end + 4);
        resolve({
          send(obj: unknown) {
            const payload = Buffer.from(JSON.stringify(obj), 'utf8');
            const mask = crypto.randomBytes(4);
            const hdr =
              payload.length < 126
                ? Buffer.from([0x81, 0x80 | payload.length])
                : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff]);
            const masked = Buffer.from(payload);
            for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
            socket.write(Buffer.concat([hdr, mask, masked]));
          },
          nextMsg(pred?: (m: Record<string, unknown>) => boolean) {
            return new Promise((res) => {
              const check = () => {
                for (let i = 0; i < queue.length; i++) {
                  const m = queue[i];
                  if (!pred || pred(m)) {
                    queue.splice(i, 1);
                    res(m);
                    return true;
                  }
                }
                return false;
              };
              if (check()) return;
              const onMsg = (m: Record<string, unknown>) => {
                if (!pred || pred(m)) {
                  res(m);
                } else {
                  queue.push(m);
                  waiters.push(onMsg);
                }
              };
              waiters.push(onMsg);
            });
          },
          close: () => socket.destroy(),
        });
      }
      while (buf.length >= 2) {
        const b1 = buf[1];
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        try {
          dispatch(JSON.parse(payload.toString('utf8')));
        } catch {
          // ignore
        }
      }
    });

    socket.on('error', reject);
  });
}

test('Authoritative GameServer syncs player state, validates movement, and runs /health', async () => {
  const server = createGameServer();
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const addr = server.address() as net.AddressInfo;

  const p1 = await connectWs(addr.port);
  const p2 = await connectWs(addr.port);

  const id1 = `test-p1-${Date.now()}`;
  const id2 = `test-p2-${Date.now()}`;

  try {
    p1.send({
      type: 'auth',
      playerId: id1,
      profile: { name: 'ASH', archetype: 'ace', gender: 'boy' },
      initialState: { money: 1000, bag: { items: {}, capsules: {} }, party: [{ hp: 10, maxHp: 20, status: 'psn', sleepTurns: 0, moves: [{ pp: 2, maxPp: 10 }] }] },
    });
    const auth1 = await p1.nextMsg((m) => m.type === 'auth_ok');
    assert.equal(auth1.playerId, id1);

    p2.send({
      type: 'auth',
      playerId: id2,
      profile: { name: 'MISTY', archetype: 'ranger', gender: 'girl' },
    });
    const auth2 = await p2.nextMsg((m) => m.type === 'auth_ok');
    assert.ok(Array.isArray(auth2.peers) && auth2.peers.length === 1);

    // Server-validated buy_item + heal_party
    p1.send({ type: 'buy_item', slug: 'poke_ball', qty: 2 });
    const buyRes = await p1.nextMsg((m) => m.type === 'state_sync');
    assert.equal((buyRes.state as { money: number }).money, 600);

    p1.send({ type: 'heal_party' });
    const healRes = await p1.nextMsg((m) => m.type === 'state_sync');
    assert.equal((healRes.state as { party: Array<{ hp: number }> }).party[0].hp, 20);

    // Reject illegal out-of-bounds move
    p1.send({ type: 'move', row: 9999, col: 9999, facing: 'up' });
    const corr = await p1.nextMsg((m) => m.type === 'pos_correct');
    assert.equal(corr.type, 'pos_correct');

    // /health check
    const health = await new Promise<{ ok: boolean; playersOnline: number }>((res, rej) => {
      http.get(`http://127.0.0.1:${addr.port}/health`, (r) => {
        let body = '';
        r.on('data', (c) => (body += c));
        r.on('end', () => res(JSON.parse(body)));
      }).on('error', rej);
    });
    assert.equal(health.ok, true);
    assert.equal(health.playersOnline, 2);
  } finally {
    p1.close();
    p2.close();
    server.close();
  }
});
