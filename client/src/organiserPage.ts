import * as THREE from 'three';
import { AdminEditor } from './adminEditor';
import { renderQrSvg } from './core/qrCode';
import { loadAllAssetTextures } from './textures';
import type { WorldData } from './types';
import { buildWorldScene } from './worldBuilder';

const ORG_PW_STORAGE_KEY = 'pokegrid-organiser-pw';

interface OrganiserPlayerRow {
  playerId: string;
  name: string;
  eventCode: string | null;
  badges: string[];
  badgeCount: number;
  level: number;
  lastPosition: { row: number; col: number; facing: string };
  lastSeen: number;
  online: boolean;
  mode: 'manual' | 'gps';
  modeExpiresAt: number | null;
  rejectedSaves: number;
  qualifiedAt: number | null;
  tutorialStep: number;
  lateJoiner: boolean;
  cooldowns: Array<{ gymId: string; until: number }>;
  inBattle: boolean;
}

interface OrganiserStats {
  ok: boolean;
  onlineCount: number;
  totalPlayers: number;
  badgeDistribution: Record<string, number>;
  gymStats: Array<{
    gymId: string;
    name: string;
    badgeId: string;
    code: string;
    battles: number;
    wins: number;
    losses: number;
    winRate: number;
  }>;
  errorsPerMinute: number;
  xpMultiplier: number;
  qualificationCutoff: string | null;
  released: boolean;
  releasedAt: number | null;
  paused: boolean;
  pauseReason: string | null;
  leaguePhase: string;
  rejectedSavesCount: number;
}

interface AuditRow {
  at: number;
  actor: string;
  action: string;
  targetId?: string | null;
  details: string;
}

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readStoredPassword(): string {
  try {
    return window.sessionStorage.getItem(ORG_PW_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveStoredPassword(pw: string): void {
  try {
    window.sessionStorage.setItem(ORG_PW_STORAGE_KEY, pw);
  } catch {
    // ignore storage failures
  }
}

function clearStoredPassword(): void {
  try {
    window.sessionStorage.removeItem(ORG_PW_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}

function authHeaders(pw: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${pw}`,
  };
}

function renderLoginGate(container: HTMLElement, title: string, onSuccess: (pw: string) => void, initialError = ''): void {
  container.innerHTML = `
    <div class="pg-org-shell">
      <form class="pg-org-login" id="pg-org-login-form" autocomplete="off">
        <h1>${esc(title)}</h1>
        <p>Enter the organiser password from the server environment (<code>ORGANISER_PASSWORD</code>).</p>
        <input id="pg-org-pw" type="password" class="pg-join-input" placeholder="Organiser password" required />
        <div id="pg-org-login-err" class="pg-join-error" role="alert">${esc(initialError)}</div>
        <button type="submit" class="pg-join-submit">SIGN IN</button>
      </form>
    </div>
  `;
  const form = container.querySelector<HTMLFormElement>('#pg-org-login-form')!;
  const pwInput = container.querySelector<HTMLInputElement>('#pg-org-pw')!;
  const errEl = container.querySelector<HTMLElement>('#pg-org-login-err')!;
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const pw = pwInput.value.trim();
    errEl.textContent = '';
    void fetch('/api/organiser/login', {
      method: 'POST',
      headers: authHeaders(pw),
    }).then((res) => {
      if (res.ok) {
        saveStoredPassword(pw);
        onSuccess(pw);
      } else {
        errEl.textContent = 'Invalid password or ORGANISER_PASSWORD not configured.';
      }
    }).catch(() => {
      errEl.textContent = 'Network error contacting server.';
    });
  });
}

export function mountOrganiserDashboard(container: HTMLElement): () => void {
  let pw = readStoredPassword();
  let closed = false;
  let searchQ = '';
  let stats: OrganiserStats | null = null;
  let players: OrganiserPlayerRow[] = [];
  let auditRows: AuditRow[] = [];
  let feedback = '';
  let refreshTimer: number | undefined;

  const authedFetch = async (url: string, init: RequestInit = {}): Promise<Response | null> => {
    const res = await fetch(url, {
      ...init,
      headers: { ...authHeaders(pw), ...(init.headers as Record<string, string> | undefined) },
    });
    if (res.status === 401) {
      clearStoredPassword();
      pw = '';
      renderLoginGate(container, 'POKEGRID ORGANISER', start, 'Session expired or invalid password.');
      return null;
    }
    return res;
  };

  const refresh = async () => {
    if (closed || !pw) return;
    const [sRes, pRes, aRes] = await Promise.all([
      authedFetch('/api/admin/stats'),
      authedFetch(`/api/admin/players?q=${encodeURIComponent(searchQ)}`),
      authedFetch('/api/admin/audit'),
    ]);
    if (!sRes || !pRes || !aRes || closed) return;
    if (sRes.ok) stats = (await sRes.json()) as OrganiserStats;
    if (pRes.ok) {
      const pd = (await pRes.json()) as { players?: OrganiserPlayerRow[] };
      players = pd.players ?? [];
    }
    if (aRes.ok) {
      const ad = (await aRes.json()) as { entries?: AuditRow[] };
      auditRows = ad.entries ?? [];
    }
    render();
  };

  const post = async (url: string, body: Record<string, unknown> = {}, okMsg = 'Saved.') => {
    const res = await authedFetch(url, { method: 'POST', body: JSON.stringify(body) });
    if (!res) return null;
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string; eventCode?: string };
    if (!res.ok || !data.ok) {
      feedback = `Error: ${data.message ?? data.error ?? res.status}`;
    } else {
      feedback = data.eventCode ? `${okMsg} New code: ${data.eventCode}` : okMsg;
    }
    await refresh();
    return data;
  };

  const render = () => {
    if (closed || !stats) return;
    const dist = stats.badgeDistribution;
    const gymOptions = stats.gymStats
      .map((g) => `<option value="${esc(g.gymId)}">${esc(g.name)} (${esc(g.code)})</option>`)
      .join('');

    container.innerHTML = `
      <div class="pg-org-shell">
        <header class="pg-org-head">
          <div>
            <h1>POKEGRID ORGANISER</h1>
            <div class="pg-org-sub">
              ${stats.released ? 'RELEASED' : 'PRE-RELEASE (HOLDING)'} ·
              ${stats.paused ? `PAUSED (${esc(stats.pauseReason ?? '')})` : 'LIVE'} ·
              League: ${esc(stats.leaguePhase.toUpperCase())}
            </div>
          </div>
          <nav class="pg-org-nav">
            <a class="fr-cmd-btn" href="/organiser/print" target="_blank" rel="noopener">PRINT SLIPS &amp; QR</a>
            <a class="fr-cmd-btn" href="/organiser/world">WORLD EDITOR</a>
            <a class="fr-cmd-btn" href="/league" target="_blank" rel="noopener">PROJECTOR</a>
            <a class="fr-cmd-btn" href="/league/admin" target="_blank" rel="noopener">LEAGUE ADMIN</a>
            <button type="button" class="fr-cmd-btn" id="pg-org-logout">SIGN OUT</button>
          </nav>
        </header>

        ${feedback ? `<div class="pg-org-feedback">${esc(feedback)}</div>` : ''}

        <section class="pg-org-card">
          <h2>LIVE PANEL</h2>
          <div class="pg-org-kpis">
            <div class="pg-org-kpi"><span>ONLINE</span><strong>${stats.onlineCount}</strong></div>
            <div class="pg-org-kpi"><span>TOTAL PLAYERS</span><strong>${stats.totalPlayers}</strong></div>
            <div class="pg-org-kpi"><span>0 / 1 / 2 / 3 / 4+ BADGES</span><strong>${dist['0'] ?? 0} / ${dist['1'] ?? 0} / ${dist['2'] ?? 0} / ${dist['3'] ?? 0} / ${dist['4+'] ?? 0}</strong></div>
            <div class="pg-org-kpi"><span>ERRORS / MIN</span><strong>${stats.errorsPerMinute}</strong></div>
            <div class="pg-org-kpi"><span>REJECTED SAVES</span><strong>${stats.rejectedSavesCount}</strong></div>
          </div>
          <div class="pg-org-inline-row">
            <label>XP Multiplier: <input id="pg-org-xp" type="number" min="1" max="20" value="${stats.xpMultiplier}" class="pg-org-input-sm" /></label>
            <button type="button" class="fr-cmd-btn primary" id="pg-org-xp-save">UPDATE XP</button>
          </div>
          <table class="pg-org-table">
            <thead><tr><th>Gym</th><th>Code</th><th>Battles</th><th>Wins</th><th>Losses</th><th>Win Rate</th><th>New Code</th></tr></thead>
            <tbody>
              ${stats.gymStats
                .map(
                  (g) => `<tr>
                    <td>${esc(g.name)}</td>
                    <td><code>${esc(g.code)}</code></td>
                    <td>${g.battles}</td>
                    <td>${g.wins}</td>
                    <td>${g.losses}</td>
                    <td class="${g.battles >= 3 && g.winRate < 35 ? 'pg-org-warn' : ''}">${g.winRate}%</td>
                    <td>
                      <button type="button" class="fr-cmd-btn" data-gym-code="${esc(g.gymId)}">CHANGE</button>
                    </td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </section>

        <section class="pg-org-card">
          <h2>EVENT CONTROLS</h2>
          <div class="pg-org-btn-row">
            <button type="button" class="fr-cmd-btn primary" id="pg-org-release">${stats.released ? 'RE-RELEASE WAITING' : 'RELEASE PLAYERS'}</button>
            <button type="button" class="fr-cmd-btn" id="pg-org-checkin">OPEN CHECK-IN</button>
            <button type="button" class="fr-cmd-btn" id="pg-org-start-round">START ROUND</button>
            <button type="button" class="fr-cmd-btn ${stats.paused ? 'primary' : 'pg-pvp-danger'}" id="pg-org-pause">${stats.paused ? 'RESUME EVENT' : 'PAUSE EVENT'}</button>
          </div>
          <div class="pg-org-inline-row">
            <label>Cutoff ISO: <input id="pg-org-cutoff" type="text" value="${esc(stats.qualificationCutoff ?? '')}" class="pg-org-input" /></label>
            <button type="button" class="fr-cmd-btn" id="pg-org-cutoff-save">EDIT CUTOFF</button>
          </div>
          <div class="pg-org-inline-row">
            <input id="pg-org-notice-text" type="text" placeholder="Broadcast notice to all players..." maxlength="280" class="pg-org-input" />
            <select id="pg-org-notice-level" class="pg-org-input-sm">
              <option value="info">info</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
            <button type="button" class="fr-cmd-btn primary" id="pg-org-notice-send">BROADCAST</button>
          </div>
        </section>

        <section class="pg-org-card">
          <h2>PLAYERS (${players.length})</h2>
          <form id="pg-org-search-form" class="pg-org-inline-row">
            <input id="pg-org-search" type="search" value="${esc(searchQ)}" placeholder="Search by name or slip code..." class="pg-org-input" />
            <button type="submit" class="fr-cmd-btn">SEARCH</button>
            <button type="button" class="fr-cmd-btn" id="pg-org-refresh">REFRESH</button>
          </form>
          <div class="pg-org-scroll">
            <table class="pg-org-table">
              <thead><tr><th>Name / Code</th><th>Badges</th><th>Lv</th><th>Pos</th><th>Last Seen</th><th>Mode</th><th>Rej</th><th>Actions</th></tr></thead>
              <tbody>
                ${players
                  .map(
                    (p) => `<tr>
                      <td>
                        <span class="pg-org-dot ${p.online ? 'on' : ''}"></span>
                        <strong>${esc(p.name)}</strong> ${p.qualifiedAt ? '<span class="pg-org-tag">QUAL</span>' : ''} ${p.inBattle ? '<span class="pg-org-tag warn">BATTLE</span>' : ''}
                        <div class="pg-org-meta"><code>${esc(p.eventCode ?? '-')}</code> · Step ${p.tutorialStep}${p.lateJoiner ? ' · LATE' : ''}</div>
                      </td>
                      <td>${p.badgeCount} <span class="pg-org-meta">${esc(p.badges.join(','))}</span></td>
                      <td>${p.level}</td>
                      <td>${p.lastPosition.row},${p.lastPosition.col}</td>
                      <td>${new Date(p.lastSeen).toLocaleTimeString()}</td>
                      <td>${esc(p.mode)}${p.modeExpiresAt ? ' (tmp)' : ''}</td>
                      <td>${p.rejectedSaves}</td>
                      <td class="pg-org-actions">
                        <button type="button" class="fr-cmd-btn" data-pact="move" data-pid="${esc(p.playerId)}">Move</button>
                        <button type="button" class="fr-cmd-btn" data-pact="heal" data-pid="${esc(p.playerId)}">Heal</button>
                        <button type="button" class="fr-cmd-btn" data-pact="badge-add" data-pid="${esc(p.playerId)}">+Badge</button>
                        <button type="button" class="fr-cmd-btn" data-pact="badge-rm" data-pid="${esc(p.playerId)}">-Badge</button>
                        <button type="button" class="fr-cmd-btn" data-pact="qual" data-pid="${esc(p.playerId)}" data-val="${p.qualifiedAt ? '0' : '1'}">${p.qualifiedAt ? 'Unqual' : 'Qualify'}</button>
                        <button type="button" class="fr-cmd-btn" data-pact="manual" data-pid="${esc(p.playerId)}">Manual</button>
                        <button type="button" class="fr-cmd-btn" data-pact="gps" data-pid="${esc(p.playerId)}">GPS</button>
                        <button type="button" class="fr-cmd-btn" data-pact="clear-cd" data-pid="${esc(p.playerId)}">Clear CD</button>
                        <button type="button" class="fr-cmd-btn" data-pact="unstick" data-pid="${esc(p.playerId)}">Unstick</button>
                        <button type="button" class="fr-cmd-btn" data-pact="new-code" data-pid="${esc(p.playerId)}">New Code</button>
                        <button type="button" class="fr-cmd-btn pg-pvp-danger" data-pact="remove" data-pid="${esc(p.playerId)}" data-name="${esc(p.name)}">Remove</button>
                      </td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
          <template id="pg-org-gym-options">${gymOptions}</template>
        </section>

        <section class="pg-org-card">
          <h2>AUDIT LOG</h2>
          <div class="pg-org-audit">
            ${auditRows
              .slice(0, 60)
              .map(
                (a) => `<div class="pg-lg-audit-row"><span>${new Date(a.at).toLocaleTimeString()}</span><strong>${esc(a.action)}</strong><span>${esc(a.details)}</span></div>`
              )
              .join('') || '<div class="pg-lg-empty">No actions logged yet.</div>'}
          </div>
        </section>
      </div>
    `;

    container.querySelector('#pg-org-logout')?.addEventListener('click', () => {
      clearStoredPassword();
      pw = '';
      renderLoginGate(container, 'POKEGRID ORGANISER', start);
    });
    container.querySelector('#pg-org-refresh')?.addEventListener('click', () => void refresh());
    container.querySelector('#pg-org-search-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      searchQ = container.querySelector<HTMLInputElement>('#pg-org-search')?.value ?? '';
      void refresh();
    });
    container.querySelector('#pg-org-xp-save')?.addEventListener('click', () => {
      const val = Number(container.querySelector<HTMLInputElement>('#pg-org-xp')?.value ?? 1);
      void post('/api/admin/event/xp-multiplier', { xpMultiplier: val }, `XP multiplier set to ${val}x.`);
    });
    container.querySelector('#pg-org-release')?.addEventListener('click', () => {
      void post('/api/admin/event/release', {}, 'Players released to GPS!');
    });
    container.querySelector('#pg-org-checkin')?.addEventListener('click', () => {
      void post('/api/admin/league/cutoff', {}, 'League check-in opened.');
    });
    container.querySelector('#pg-org-start-round')?.addEventListener('click', () => {
      void post('/api/admin/league/start-round', {}, 'League round started.');
    });
    container.querySelector('#pg-org-pause')?.addEventListener('click', () => {
      const nextPaused = !stats?.paused;
      const reason = nextPaused ? (window.prompt('Pause reason:', 'Safety briefing') ?? 'Paused by organiser') : '';
      void post('/api/admin/event/pause', { paused: nextPaused, reason }, nextPaused ? 'Event paused.' : 'Event resumed.');
    });
    container.querySelector('#pg-org-cutoff-save')?.addEventListener('click', () => {
      const cutoff = container.querySelector<HTMLInputElement>('#pg-org-cutoff')?.value.trim() ?? '';
      void post('/api/admin/event/cutoff', { qualificationCutoff: cutoff }, 'Cutoff updated.');
    });
    container.querySelector('#pg-org-notice-send')?.addEventListener('click', () => {
      const text = container.querySelector<HTMLInputElement>('#pg-org-notice-text')?.value.trim() ?? '';
      const level = container.querySelector<HTMLSelectElement>('#pg-org-notice-level')?.value ?? 'info';
      if (!text) return;
      void post('/api/admin/event/notice', { text, level }, 'Notice broadcast.');
    });
    container.querySelectorAll<HTMLButtonElement>('[data-gym-code]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gymId = btn.dataset.gymCode!;
        const code = window.prompt(`New code for ${gymId} gym (4-12 letters/digits):`);
        if (!code) return;
        void post('/api/admin/event/gym-code', { gymId, code }, `Updated ${gymId} gym code.`);
      });
    });
    container.querySelectorAll<HTMLButtonElement>('[data-pact]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.pact!;
        const playerId = btn.dataset.pid!;
        if (act === 'move') {
          const input = window.prompt('Target row,col (e.g. 50,50):');
          if (!input) return;
          const [r, c] = input.split(',').map((s) => Number(s.trim()));
          if (!Number.isFinite(r) || !Number.isFinite(c)) return;
          void post('/api/admin/player/move', { playerId, row: r, col: c }, 'Player moved.');
        } else if (act === 'heal') {
          void post('/api/admin/player/heal', { playerId }, 'Player healed.');
        } else if (act === 'badge-add') {
          const gymId = window.prompt('Gym ID to grant (rock/water/electric/grass/poison/psychic):');
          if (!gymId) return;
          void post('/api/admin/player/badge', { playerId, gymId, action: 'grant' }, `Granted ${gymId} badge.`);
        } else if (act === 'badge-rm') {
          const gymId = window.prompt('Gym ID to remove (rock/water/electric/grass/poison/psychic):');
          if (!gymId) return;
          void post('/api/admin/player/badge', { playerId, gymId, action: 'remove' }, `Removed ${gymId} badge.`);
        } else if (act === 'qual') {
          void post('/api/admin/player/qualified', { playerId, qualified: btn.dataset.val === '1' }, 'Qualification updated.');
        } else if (act === 'manual') {
          const sec = Number(window.prompt('Manual mode expiry seconds (0 for no expiry):', '900') ?? '0');
          void post('/api/admin/player/mode', { playerId, mode: 'manual', ...(sec > 0 ? { durationSec: sec } : {}) }, 'Granted manual mode.');
        } else if (act === 'gps') {
          void post('/api/admin/player/mode', { playerId, mode: 'gps' }, 'Switched player to GPS.');
        } else if (act === 'clear-cd') {
          void post('/api/admin/player/clear-cooldown', { playerId }, 'Cooldowns cleared.');
        } else if (act === 'unstick') {
          void post('/api/admin/player/unstick-battle', { playerId }, 'Battle cleared.');
        } else if (act === 'new-code') {
          void post('/api/admin/player/new-code', { playerId }, 'Rotated login code.');
        } else if (act === 'remove') {
          if (window.confirm(`Remove ${btn.dataset.name ?? 'player'} permanently?`)) {
            void post('/api/admin/player/remove', { playerId }, 'Player removed.');
          }
        }
      });
    });
  };

  const start = (nextPw: string) => {
    pw = nextPw;
    void refresh();
    if (refreshTimer !== undefined) window.clearInterval(refreshTimer);
    refreshTimer = window.setInterval(() => void refresh(), 5000);
  };

  if (pw) start(pw);
  else renderLoginGate(container, 'POKEGRID ORGANISER', start);

  return () => {
    closed = true;
    if (refreshTimer !== undefined) window.clearInterval(refreshTimer);
  };
}

export function mountOrganiserPrint(container: HTMLElement): () => void {
  let pw = readStoredPassword();
  let codes: string[] = [];
  let gyms: Array<{ gymId: string; name: string; code: string }> = [];

  const render = () => {
    const joinUrl = `${window.location.origin}/`;
    container.innerHTML = `
      <div class="pg-print-shell">
        <div class="pg-print-toolbar no-print">
          <h1>PRINTABLE JOIN SLIPS &amp; GYM QR POSTERS</h1>
          <div class="pg-org-inline-row">
            <label>New Slips: <input id="pg-print-count" type="number" min="1" max="200" value="12" class="pg-org-input-sm" /></label>
            <button type="button" class="fr-cmd-btn primary" id="pg-print-gen">GENERATE SLIPS</button>
            <button type="button" class="fr-cmd-btn" id="pg-print-btn">PRINT</button>
            <a class="fr-cmd-btn" href="/organiser">BACK</a>
          </div>
        </div>
        <section class="pg-print-section">
          <h2 class="no-print">JOIN SLIPS (${codes.length})</h2>
          <div class="pg-slip-grid">
            ${codes
              .map(
                (code) => `<div class="pg-join-slip">
                  <div class="pg-slip-title">POKEGRID CAMPUS</div>
                  <div class="pg-slip-url">${esc(joinUrl)}</div>
                  <div class="pg-slip-code">${esc(code)}</div>
                  <div class="pg-slip-hint">Open link in Chrome / Safari · Enter code + your name</div>
                </div>`
              )
              .join('') || '<p class="no-print">Click "Generate Slips" to create printable codes.</p>'}
          </div>
        </section>
        <section class="pg-print-section">
          <h2 class="no-print">GYM QR POSTERS (${gyms.length})</h2>
          <div class="pg-poster-grid">
            ${gyms
              .map((g) => {
                const payload = `pokegrid:gym:${g.code}`;
                return `<div class="pg-gym-poster">
                  <div class="pg-poster-title">${esc(g.name.toUpperCase())}</div>
                  <div class="pg-poster-qr">${renderQrSvg(payload, 240)}</div>
                  <div class="pg-poster-code">${esc(g.code)}</div>
                  <div class="pg-poster-sub">Scan QR or enter the code above in PokeGrid</div>
                </div>`;
              })
              .join('')}
          </div>
        </section>
      </div>
    `;

    container.querySelector('#pg-print-btn')?.addEventListener('click', () => window.print());
    container.querySelector('#pg-print-gen')?.addEventListener('click', () => {
      const count = Number(container.querySelector<HTMLInputElement>('#pg-print-count')?.value ?? 12);
      void fetch('/api/admin/codes/generate', {
        method: 'POST',
        headers: authHeaders(pw),
        body: JSON.stringify({ count }),
      })
        .then(async (res) => {
          if (res.status === 401) {
            clearStoredPassword();
            renderLoginGate(container, 'PRINTABLES SIGN IN', start);
            return;
          }
          const data = (await res.json()) as { ok?: boolean; codes?: string[] };
          if (data.ok && data.codes) {
            codes = [...codes, ...data.codes];
            render();
          }
        });
    });
  };

  const start = (nextPw: string) => {
    pw = nextPw;
    void fetch('/api/admin/gyms', { headers: authHeaders(pw) }).then(async (res) => {
      if (res.status === 401) {
        clearStoredPassword();
        renderLoginGate(container, 'PRINTABLES SIGN IN', start);
        return;
      }
      const data = (await res.json()) as { gyms?: typeof gyms };
      gyms = data.gyms ?? [];
      render();
    });
  };

  if (pw) start(pw);
  else renderLoginGate(container, 'PRINTABLES SIGN IN', start);

  return () => {};
}

export function mountOrganiserWorldEditor(container: HTMLElement): () => void {
  let pw = readStoredPassword();
  let disposed = false;

  const launch = async (nextPw: string) => {
    pw = nextPw;
    container.innerHTML = `<div class="pg-org-world-bar"><a class="fr-cmd-btn" href="/organiser">← Organiser</a><span>Organiser World Editor (saves directly to server)</span></div>`;
    const [res, { textures, rawImages }] = await Promise.all([
      fetch('/world.json', { cache: 'no-store' }),
      loadAllAssetTextures(),
    ]);
    if (disposed) return;
    const world = (await res.json()) as WorldData;
    const renderer = new THREE.WebGLRenderer({ antialias: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x7cc8ff);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x5ec978, 1.45));
    const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.5, 400);
    camera.position.set(world.playerStart[1], 75, world.playerStart[0] + 65);
    camera.lookAt(world.playerStart[1], 0, world.playerStart[0]);

    const built = buildWorldScene(world, textures, rawImages);
    scene.add(built.root);

    const toastEl = document.createElement('div');
    toastEl.className = 'toast';
    container.appendChild(toastEl);
    const showToast = (msg: string) => {
      toastEl.textContent = msg;
      toastEl.classList.add('visible');
      window.setTimeout(() => toastEl.classList.remove('visible'), 2500);
    };

    const editor = new AdminEditor(world, built, scene, {
      onWorldChanged: () => {},
      showToast,
      onResetRequested: async () => {
        const freshRes = await fetch('/world.json', { cache: 'no-store' });
        const fresh = (await freshRes.json()) as WorldData;
        editor.applySnapshot({
          grid: fresh.grid,
          collision: fresh.collision,
          buildings: fresh.buildings,
          trees: fresh.trees,
          fences: fresh.fences,
          signs: fresh.signs,
        });
      },
      getAuthToken: () => pw,
    });
    editor.setEnabled(true);

    const raycaster = new THREE.Raycaster();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const pick = (clientX: number, clientY: number): [number, number] | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = new THREE.Vector3();
      return raycaster.ray.intersectPlane(groundPlane, hit) ? [Math.floor(hit.z), Math.floor(hit.x)] : null;
    };
    renderer.domElement.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const t = pick(e.clientX, e.clientY);
      if (t) editor.onPointerDown(t[0], t[1]);
    });
    renderer.domElement.addEventListener('pointermove', (e) => {
      const t = pick(e.clientX, e.clientY);
      editor.onPointerMove(t ? t[0] : -1, t ? t[1] : -1);
    });
    window.addEventListener('pointerup', () => editor.onPointerUp());

    const loop = () => {
      if (disposed) return;
      requestAnimationFrame(loop);
      renderer.render(scene, camera);
    };
    loop();
  };

  if (pw) void launch(pw);
  else renderLoginGate(container, 'WORLD EDITOR SIGN IN', (p) => void launch(p));

  return () => {
    disposed = true;
  };
}
