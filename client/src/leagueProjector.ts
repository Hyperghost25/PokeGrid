import type { LeaguePublicSnapshot } from '../../shared/protocol.ts';
import { leagueAdminHtml, leagueProjectorHtml } from './presentation/hudTemplates.ts';

function formatTimerOnly(snap: LeaguePublicSnapshot, nowMs: number): string {
  if (snap.paused) return 'PAUSED';
  if (snap.roundEndsAt === null) return '--:--';
  const totalSec = Math.max(0, Math.ceil((snap.roundEndsAt - nowMs) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function mountLeagueProjector(container: HTMLElement): () => void {
  let latest: LeaguePublicSnapshot | null = null;
  let closed = false;
  let es: EventSource | null = null;

  const render = () => {
    if (closed) return;
    if (!latest) {
      container.innerHTML = `<div class="pg-lg-projector"><div class="pg-lg-empty">Loading live League bracket...</div></div>`;
      return;
    }
    container.innerHTML = leagueProjectorHtml(latest, Date.now());
  };

  render();

  void fetch('/api/league', { cache: 'no-store' })
    .then((r) => r.json())
    .then((snap: LeaguePublicSnapshot) => {
      latest = snap;
      render();
    })
    .catch(() => {
      // Wait for SSE reconnect
    });

  if (typeof EventSource !== 'undefined') {
    es = new EventSource('/api/league/stream');
    es.onmessage = (ev) => {
      try {
        latest = JSON.parse(String(ev.data)) as LeaguePublicSnapshot;
        render();
      } catch {
        // Ignore malformed frame
      }
    };
  }

  const timer = window.setInterval(() => {
    if (!latest) return;
    const el = container.querySelector('.pg-league-timer');
    if (el) el.textContent = formatTimerOnly(latest, Date.now());
  }, 500);

  return () => {
    closed = true;
    window.clearInterval(timer);
    es?.close();
  };
}

const ADMIN_TOKEN_KEY = 'pokegrid-league-admin-token';

export function mountLeagueAdmin(container: HTMLElement): () => void {
  let latest: LeaguePublicSnapshot | null = null;
  let allPlayers: Array<{ playerId: string; name: string; badges: number; qualifiedAt: number | null }> = [];
  let feedback: string | null = null;
  let closed = false;
  let es: EventSource | null = null;
  let token = '';
  try {
    token = window.sessionStorage.getItem(ADMIN_TOKEN_KEY) ?? '';
  } catch {
    token = '';
  }

  const authHeaders = (): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  };

  const ensureTokenOn401 = async (res: Response): Promise<boolean> => {
    if (res.status !== 401) return false;
    const entered = window.prompt('Enter organiser ADMIN_TOKEN:');
    if (!entered) return false;
    token = entered.trim();
    try {
      window.sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    } catch {
      // ignore storage errors
    }
    return true;
  };

  const loadPlayers = async () => {
    const res = await fetch('/api/admin/league/players', { headers: authHeaders() });
    if (await ensureTokenOn401(res)) {
      return loadPlayers();
    }
    if (res.ok) {
      const data = (await res.json()) as { ok: boolean; players?: typeof allPlayers };
      if (data.players) allPlayers = data.players;
    }
  };

  const postAction = async (endpoint: string, body?: Record<string, unknown>) => {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: authHeaders(),
      body: body ? JSON.stringify(body) : '{}',
    });
    if (await ensureTokenOn401(res)) {
      return postAction(endpoint, body);
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      league?: LeaguePublicSnapshot;
    };
    if (!res.ok || !data.ok) {
      feedback = data.message ?? `Action failed (HTTP ${res.status}).`;
    } else {
      feedback = 'Updated.';
      if (data.league) latest = data.league;
    }
    render();
  };

  const render = () => {
    if (closed) return;
    if (!latest) {
      container.innerHTML = `<div class="pg-lg-projector"><div class="pg-lg-empty">Loading organiser controls...</div></div>`;
      return;
    }
    container.innerHTML = leagueAdminHtml(latest, Date.now(), allPlayers, feedback);
    container.querySelectorAll<HTMLButtonElement>('[data-admin-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.adminAction;
        if (action === 'cutoff') void postAction('/api/admin/league/cutoff');
        else if (action === 'add-next-best') void postAction('/api/admin/league/add-next-best');
        else if (action === 'open-team-select') void postAction('/api/admin/league/open-team-select');
        else if (action === 'draw') void postAction('/api/admin/league/draw');
        else if (action === 'start-round') void postAction('/api/admin/league/start-round');
        else if (action === 'pause') void postAction('/api/admin/league/pause');
        else if (action === 'resume') void postAction('/api/admin/league/resume');
        else if (action === 'add-late') {
          const sel = container.querySelector<HTMLSelectElement>('#pg-lg-late-select');
          if (sel?.value) void postAction('/api/admin/league/add-late', { playerId: sel.value });
        } else if (action === 'set-winner') {
          const matchId = btn.dataset.matchId;
          const winnerId = btn.dataset.winnerId;
          if (matchId && winnerId) {
            void postAction('/api/admin/league/match/winner', { matchId, winnerId });
          }
        } else if (action === 'restart-match') {
          const matchId = btn.dataset.matchId;
          if (matchId) void postAction('/api/admin/league/match/restart', { matchId });
        } else if (action === 'remove-player') {
          const playerId = btn.dataset.playerId;
          if (playerId) void postAction('/api/admin/league/player/remove', { playerId });
        }
      });
    });
  };

  render();

  void Promise.all([
    fetch('/api/league', { cache: 'no-store' })
      .then((r) => r.json())
      .then((snap: LeaguePublicSnapshot) => {
        latest = snap;
      }),
    loadPlayers(),
  ]).finally(() => render());

  if (typeof EventSource !== 'undefined') {
    es = new EventSource('/api/league/stream');
    es.onmessage = (ev) => {
      try {
        latest = JSON.parse(String(ev.data)) as LeaguePublicSnapshot;
        render();
      } catch {
        // Ignore malformed frame
      }
    };
  }

  const timer = window.setInterval(() => {
    if (!latest) return;
    const el = container.querySelector('.pg-league-timer');
    if (el) el.textContent = formatTimerOnly(latest, Date.now());
  }, 500);

  return () => {
    closed = true;
    window.clearInterval(timer);
    es?.close();
  };
}
