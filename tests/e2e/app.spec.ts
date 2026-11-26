import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const SHOT_DIR = path.resolve('test-results/shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

test('full cockpit-to-tablet-to-drone-VR-goggles-to-collapse gameplay flow', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');

  // 1. Verify initial Cockpit + Classic Touchscreen Bridge Builder Tablet view
  const initState = await page.evaluate(() => window.__BRIDGE_VR__.getState());
  expect(initState.levelCount).toBe(50);
  expect(initState.levelId).toBe('w1-01');
  expect(initState.gogglesOn).toBe(false);
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOT_DIR, '01-cockpit-tablet.png') });

  // 1b. Draw a real road beam directly on the touchscreen tablet by dragging across the canvas!
  const box = await page.locator('#tablet-mirror').boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width * 0.34, box!.y + box!.height * 0.56);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.66, box!.y + box!.height * 0.56, { steps: 6 });
  await page.mouse.up();
  await expect
    .poll(() => page.evaluate(() => window.__BRIDGE_VR__.getState().memberCount))
    .toBeGreaterThan(0);

  // 2. Test FERS Solver modal & Auto-Build Verified Bridge (constructs live in 3D outside windshield!)
  await page.click('#btn-solver');
  await expect(page.locator('#modal-solver')).toBeVisible();
  await page.click('#btn-solver-autobuild');
  await expect(page.locator('#modal-solver')).toBeHidden();

  const builtState = await page.evaluate(() => window.__BRIDGE_VR__.getState());
  expect(builtState.memberCount).toBeGreaterThan(8);
  expect(builtState.cost).toBeLessThanOrEqual(builtState.budget);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOT_DIR, '02-built-bridge-cockpit-tablet.png') });

  // 3. Launch Drone + Watch Live PiP Drone Camera on Tablet!
  await page.click('#btn-view-drone');
  await page.waitForTimeout(450);
  const droneState = await page.evaluate(() => window.__BRIDGE_VR__.getState());
  expect(droneState.droneDeployed).toBe(true);
  await page.screenshot({ path: path.join(SHOT_DIR, '03-tablet-drone-pip.png') });

  // 4. Put on Drone VR Glasses -> Full 3D FPV + Adjustable Follow-Me Viewpoint!
  await page.click('#btn-view-goggles');
  await expect(page.locator('#goggles-hud')).toBeVisible();
  await page.evaluate(() => window.__BRIDGE_VR__.setFollowParams(55, 18, 17));
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOT_DIR, '04-drone-vr-goggles-3d.png') });

  // 5. Drive across the bridge while watching in Drone VR Goggles & dynamically adjusting Follow-Me mid-drive!
  await page.click('#btn-drive');
  await page.waitForTimeout(900);
  await page.evaluate(() => window.__BRIDGE_VR__.setFollowPreset('under_bridge'));
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOT_DIR, '05-driving-under-bridge-follow-me.png') });

  // Wait for vehicle to clear the bridge and win!
  await expect
    .poll(() => page.evaluate(() => window.__BRIDGE_VR__.getState().simStatus), { timeout: 15000 })
    .toBe('won');
  await expect(page.locator('#outcome-banner')).toBeVisible();

  // 6. Test dramatic animated bridge COLLAPSE with Heavy Cargo Truck in Red Rock Canyon!
  await page.evaluate(() => {
    window.__BRIDGE_VR__.loadLevelById('w3-05');
    window.__BRIDGE_VR__.buildWeakBridgeForCollapseTest();
    window.__BRIDGE_VR__.setGoggles(true);
    window.__BRIDGE_VR__.setFollowParams(78, 14, 22);
    window.__BRIDGE_VR__.toggleDrive();
  });

  // Wait until beams snap and collapse is actively animating!
  await expect
    .poll(() => page.evaluate(() => window.__BRIDGE_VR__.getState().brokenCount), { timeout: 10000 })
    .toBeGreaterThan(0);
  await page.waitForTimeout(450);
  await page.screenshot({ path: path.join(SHOT_DIR, '06-live-bridge-collapse.png') });

  // 7. Test 50-level world map modal & bicycle cockpit swap
  await page.evaluate(() => {
    window.__BRIDGE_VR__.setGoggles(false);
    window.__BRIDGE_VR__.loadLevelById('w1-02'); // E-Bike level!
    window.__BRIDGE_VR__.autoSolve();
    window.__BRIDGE_VR__.setTabletDock(false);
  });
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(SHOT_DIR, '07-ebike-cockpit-full-view.png') });

  await page.click('#btn-levels');
  await expect(page.locator('#modal-levels')).toBeVisible();
  await page.screenshot({ path: path.join(SHOT_DIR, '08-campaign-50-levels.png') });
  await page.click('[data-close="modal-levels"]');

  expect(errors).toEqual([]);
});
