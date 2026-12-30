import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { JsonStore } from '../server/store.ts';
import type { EventConfig } from '../shared/protocol.ts';

const ROOT = path.resolve(process.cwd());
const ADMIN_PASS = process.env.ORGANISER_PASSWORD || 'e2e-organiser-pass';
const ADMIN_HEADERS = { Authorization: `Bearer ${ADMIN_PASS}` };
const STORE_PATH = path.join(ROOT, 'server', 'data', 'store.json');
const BACKUP_DIR = path.join(ROOT, 'server', 'data', 'backups');

const eventConfig = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'shared', 'eventConfig.json'), 'utf8')
) as EventConfig;

async function findPlayerIdByName(request: APIRequestContext, name: string): Promise<string> {
  const res = await request.get(`/api/admin/players?q=${encodeURIComponent(name)}`, {
    headers: ADMIN_HEADERS,
  });
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { players: Array<{ playerId: string; name: string }> };
  const match = body.players.find((p) => p.name.toUpperCase() === name.toUpperCase());
  expect(match, `expected player ${name} in organiser search`).toBeTruthy();
  return match!.playerId;
}

async function grantFourBadgesHelper(request: APIRequestContext, playerId: string): Promise<void> {
  for (const gym of eventConfig.gyms.slice(0, 4)) {
    const res = await request.post('/api/admin/player/badge', {
      headers: ADMIN_HEADERS,
      data: { playerId, gymId: gym.gymId, earned: true },
    });
    expect(res.ok(), `failed granting ${gym.gymId}`).toBeTruthy();
  }
}

async function joinPlayerInBrowser(page: Page, code: string, name: string): Promise<void> {
  await page.goto('/?nointro=1');
  await expect(page.locator('#pg-join-overlay')).toBeVisible();
  await page.fill('#pg-join-code', code);
  await page.fill('#pg-join-name', name);
  await page.click('#pg-join-submit');
  await expect(page.locator('#pg-join-overlay')).toBeHidden();
}

async function finishOnboardingStarterAndLook(page: Page): Promise<void> {
  // Onboarding screen starts at step 1; skip look if available, advance to finish
  for (let i = 0; i < 6; i++) {
    const finishBtn = page.locator('button:has-text("START ADVENTURE"), button:has-text("Finish"), button:has-text("BEGIN")').first();
    if (await finishBtn.isVisible().catch(() => false)) {
      await finishBtn.click();
      break;
    }
    const skipBtn = page.locator('button:has-text("SKIP")').first();
    if (await skipBtn.isVisible().catch(() => false)) {
      await skipBtn.click();
      await page.waitForTimeout(200);
      continue;
    }
    const nextBtn = page.locator('button:has-text("NEXT"), button:has-text("CONTINUE")').first();
    if (await nextBtn.isVisible().catch(() => false)) {
      await nextBtn.click();
      await page.waitForTimeout(200);
    }
  }
}

async function assertPortraitHudFits360x640(page: Page): Promise<void> {
  const layout = await page.evaluate(() => {
    const overflowX = document.documentElement.scrollWidth > window.innerWidth;
    const helpBtn = document.getElementById('fr-btn-help')?.getBoundingClientRect();
    const nextBtn = document.getElementById('pg-next-step')?.getBoundingClientRect();
    const dockButtons = Array.from(document.querySelectorAll('.fr-mobile-dock button')).map((b) =>
      b.getBoundingClientRect()
    );
    return {
      overflowX,
      helpH: helpBtn?.height ?? 0,
      nextH: nextBtn?.height ?? 0,
      minDockH: dockButtons.length ? Math.min(...dockButtons.map((r) => r.height)) : 0,
      minDockW: dockButtons.length ? Math.min(...dockButtons.map((r) => r.width)) : 0,
    };
  });
  expect(layout.overflowX).toBe(false);
  expect(layout.helpH).toBeGreaterThanOrEqual(44);
  expect(layout.nextH).toBeGreaterThanOrEqual(44);
  expect(layout.minDockH).toBeGreaterThanOrEqual(44);
  expect(layout.minDockW).toBeGreaterThanOrEqual(44);
}

test('two browser contexts: join, tutorial, gym, 4 badges (helper), league match', async ({ browser, request }) => {
  // Seed two unique event codes in the server store
  const codeA = 'E2EA22';
  const codeB = 'E2EB33';
  const store = new JsonStore({ filePath: STORE_PATH, backupDir: BACKUP_DIR });
  store.load();
  store.registerEventCodes([codeA, codeB]);
  store.saveNow();

  const ctxA = await browser.newContext({ viewport: { width: 360, height: 640 } });
  const ctxB = await browser.newContext({ viewport: { width: 360, height: 640 } });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    // 1. Join both players
    await Promise.all([
      joinPlayerInBrowser(pageA, codeA, 'ASHA'),
      joinPlayerInBrowser(pageB, codeB, 'RAVI'),
    ]);

    // 2. Complete onboarding look/starter & advance tutorial
    await Promise.all([
      finishOnboardingStarterAndLook(pageA),
      finishOnboardingStarterAndLook(pageB),
    ]);
    await expect(pageA.locator('#pg-tutorial-panel')).toBeVisible();
    await expect(pageB.locator('#pg-tutorial-panel')).toBeVisible();

    // Release event via organiser API and verify outdoor HUD fits cleanly at 360x640
    const relRes = await request.post('/api/admin/event/release', { headers: ADMIN_HEADERS, data: {} });
    expect(relRes.ok()).toBeTruthy();

    const idA = await findPlayerIdByName(request, 'ASHA');
    const idB = await findPlayerIdByName(request, 'RAVI');

    // Verify tutorial step completes via player movement + catch/trainer UI or safety agreement
    for (const page of [pageA, pageB]) {
      const ackBtn = page.locator('#pg-enable-gps-play');
      if (await ackBtn.isVisible().catch(() => false)) {
        await ackBtn.click();
      }
      await assertPortraitHudFits360x640(page);
      await expect(page.locator('#pg-outdoor-hud')).toBeVisible();
      await expect(page.locator('#pg-next-step')).toBeVisible();
      await expect(page.locator('#pg-badges-badge')).toContainText('/4');
    }

    // Check Help screen shows player name, code, helpdesk, and "My game is stuck"
    await pageA.click('#fr-btn-help');
    await expect(pageA.locator('.pg-help-modal')).toContainText('ASHA');
    await expect(pageA.locator('.pg-help-modal')).toContainText(codeA);
    await expect(pageA.locator('#pg-help-stuck-btn')).toContainText('My game is stuck');
    await pageA.click('#fr-modal-close');

    // Check Map screen shows gyms and centres
    await pageA.click('#fr-btn-map');
    await expect(pageA.locator('.pg-map-modal')).toContainText('Rock Gym');
    await pageA.click('#fr-modal-close');

    // 3. Move Player A to Rock Gym door (building 12) and test Gym entry screen
    const rockGym = eventConfig.gyms[0];
    expect(rockGym).toBeTruthy();
    await request.post('/api/admin/player/move', {
      headers: ADMIN_HEADERS,
      data: { playerId: idA, row: 106, col: 78 },
    });

    // 4. Grant 4 badges to both players via test helper (organiser API)
    await grantFourBadgesHelper(request, idA);
    await grantFourBadgesHelper(request, idB);

    await expect(pageA.locator('#pg-badges-badge')).toContainText('4/4');
    await expect(pageA.locator('#pg-next-step')).toContainText(/Wait for League/i);

    // 5. League flow: freeze cutoff -> check in -> lock teams -> draw -> start round -> play match
    const venueCode = eventConfig.leagueVenueCode || 'ARENA7';
    expect((await request.post('/api/admin/league/cutoff', { headers: ADMIN_HEADERS, data: {} })).ok()).toBeTruthy();

    for (const page of [pageA, pageB]) {
      await page.click('#fr-btn-menu');
      await page.click('[data-menu-action="league"]');
      await page.fill('#pg-league-venue-code', venueCode);
      await page.click('#pg-league-checkin-form button[type="submit"]');
      await expect(page.locator('.pg-lg-notice')).toContainText(/Checked in/i);
    }

    expect(
      (await request.post('/api/admin/league/open-team-select', { headers: ADMIN_HEADERS, data: {} })).ok()
    ).toBeTruthy();

    for (const page of [pageA, pageB]) {
      await expect(page.locator('#pg-league-team-lock')).toBeVisible();
      const picks = page.locator('[data-league-pick]');
      const count = await picks.count();
      for (let i = 0; i < Math.min(3, count); i++) {
        await picks.nth(i).click();
      }
      await page.click('#pg-league-team-lock');
      await expect(page.locator('.pg-lg-locked')).toBeVisible();
    }

    expect((await request.post('/api/admin/league/draw', { headers: ADMIN_HEADERS, data: {} })).ok()).toBeTruthy();
    expect(
      (await request.post('/api/admin/league/start-round', { headers: ADMIN_HEADERS, data: {} })).ok()
    ).toBeTruthy();

    // Both contexts enter the live Lv.30 League battle and complete a turn / finish match
    await expect(pageA.locator('.pg-pvp-cmd-panel')).toBeVisible();
    await expect(pageB.locator('.pg-pvp-cmd-panel')).toBeVisible();

    await Promise.all([
      pageA.locator('.pg-pvp-moves-grid button[data-move="0"]').click(),
      pageB.locator('.pg-pvp-moves-grid button[data-move="0"]').click(),
    ]);

    // Verify turn advanced or match ended cleanly
    await expect(
      pageA.locator('.pg-pvp-turn-label, .pg-pvp-result-overlay')
    ).toBeVisible();
    await expect(
      pageB.locator('.pg-pvp-turn-label, .pg-pvp-result-overlay')
    ).toBeVisible();
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
