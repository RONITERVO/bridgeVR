import { expect, test } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';

const SHOT_DIR = path.resolve('test-results/shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

// Meta Quest 3 WebXR Emulation Test using IWER!
test('enters Meta Quest 3 immersive-vr WebXR session cleanly and interacts in VR', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });

  // Load IWER UMD bundle directly into test page to emulate a real Meta Quest 3 headset!
  const iwerBuildPath = path.resolve('node_modules/iwer/build/iwer.min.js');
  expect(fs.existsSync(iwerBuildPath)).toBe(true);
  const iwerSrc = fs.readFileSync(iwerBuildPath, 'utf-8');
  await page.addInitScript({
    content: `${iwerSrc}\nif (globalThis.IWER) { const d = new globalThis.IWER.XRDevice(globalThis.IWER.metaQuest3, { stereoEnabled: false }); d.installRuntime({ forceInstall: true }); globalThis.__QUEST3__ = d; }`,
  });

  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');

  // Verify Quest 3 runtime installed & immersive-vr supported
  const vrSupported = await page.evaluate(() => navigator.xr?.isSessionSupported('immersive-vr') ?? false);
  expect(vrSupported).toBe(true);

  // Trigger WebXR via genuine user click gesture on the QUEST VR button!
  await page.click('#btn-enter-vr');

  await expect
    .poll(() => page.evaluate(() => window.__BRIDGE_VR__.getState().xrPresenting), { timeout: 8000 })
    .toBe(true);

  // Run FERS Auto-Solve, launch Drone VR Goggles, and start Drive inside active Quest 3 VR session!
  await page.evaluate(() => {
    window.__BRIDGE_VR__.autoSolve();
    window.__BRIDGE_VR__.setGoggles(true);
    window.__BRIDGE_VR__.toggleDrive();
  });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SHOT_DIR, '09-quest3-webxr-active.png') });

  const xrState = await page.evaluate(() => window.__BRIDGE_VR__.getState());
  expect(xrState.xrPresenting).toBe(true);
  expect(xrState.gogglesOn).toBe(true);
  expect(xrState.memberCount).toBeGreaterThan(8);
  expect(errors).toEqual([]);
});


