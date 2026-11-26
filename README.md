# Bridge VR — Cockpit-to-Drone Structural Bridge Builder (Meta Quest 3 WebXR & Desktop)

**[▶ Play Live on GitHub Pages (Quest 3 & Desktop)](https://ronitervo.github.io/bridgeVR/)**

**Sit inside your vehicle right at the edge of the canyon, play the classic touchscreen bridge builder on your handheld tablet as the full-scale 3D bridge constructs right outside your windshield in real time, scout with your flying FPV drone & VR glasses, run real Direct Stiffness Method FEM structural analysis, and drive across 50 physics-verified levels!**

---

## Core Experience

- **Inside the Classic Bridge Game**: Sit in the driver's seat of your **E-Bike, Compact Car, 4×4 Pickup, Rally Sports Car, Tour Bus, Cargo Truck, Monster Truck, or Heavy Semi** facing the real 1:1 canyon gap. Each vehicle transforms your 3D cockpit interior (handlebars, sedan dash, heavy truck cab, rollcage).
- **Handheld Touchscreen Bridge Builder Tablet**: Play the intuitive classic 2D touchscreen bridge builder right on the tablet in your hands (Quest 3 hand-tracking index finger poke, Touch Plus controller laser, or desktop mouse/touch). Every beam you draw immediately pops into full 1:1 3D life right outside your windshield!
- **Quadcopter Drone + Live Tablet Feed + Physical FPV Drone VR Glasses**:
  - Launch the physical quadcopter right off your hood helipad to scout your bridge from any angle.
  - Watch the live 3D drone video stream right on your handheld tablet (**PiP** or **Full-Screen**).
  - Physically grab the glowing **FPV Drone VR Goggles** off your passenger dashboard (or press `G` / `Y` button) to slip straight into stereoscopic 3D FPV vision from the drone!
  - **Adjustable Follow-Me Viewpoint (Even While Driving!)**: Choose *Side Profile*, *Chase*, *Under-Bridge*, *Front Bumper*, *Helicopter*, or *Free-Fly*, and dynamically tweak azimuth, elevation, and distance live while driving over your bridge!
- **Real Animated Structural Physics (XPBD Sub-Stepped Engine)**:
  - Unconditionally stable 840Hz sub-stepped XPBD truss/frame solver with axial stiffness, tension-only cables & ropes, shock-absorbing springs, kinematic hydraulic drawbridges, split joints, moving boats, checkpoints, and multi-vehicle convoys.
  - **Full Live Collapses**: Bridges never freeze on failure—watch beams glow orange/red under real axle loads, snap with flying steel sparks & timber splinters, smash when ships collide, tumble and splash into the river with buoyancy, and slow down time (`0.25×` / `0.5×`) to inspect every fracture!
- **FERS-Style Structural FEM Solver (`⚡ SOLVER` Help Button)**:
  - Runs a real 2D Frame+Truss Direct Stiffness Matrix (`K·u = F`) moving-load envelope analysis with tension, compression, bending, and Euler buckling unity checks—100% client-side in your browser!
  - Provides **FEM Audit**, **Smart Reinforce My Bridge**, **Glowing 3D Holographic Ghost Blueprint Hints**, and **Auto-Build Verified Bridge**.
- **50 Physics-Verified Levels Across 5 Biomes + Custom Sandbox Map Editor**:
  - *World 1: Pine Valley*, *World 2: Harbor Bay*, *World 3: Red Rock Canyon*, *World 4: Alpine Glacier*, *World 5: Neo Skyline*.
  - Every single one of the 50 levels is automatically verified by `npm run verify:levels` to be 100% solvable under budget with 0 fractures.
  - Design custom maps in the **Sandbox Editor** and share them via URL hash!

---

## Meta Quest 3 WebXR Controls

1. Open the deployed GitHub Pages HTTPS URL inside **Meta Quest Browser** on your Quest 3.
2. Tap **🕶️ ENTER QUEST VR**.
3. **Draw on Tablet**: Poke the touchscreen directly with your tracked index fingertip, or aim either Touch Plus controller laser and pull Trigger.
4. **Reposition Tablet**: Hold Grip near the orange tablet bezel to move and angle it comfortably in your lap or left hand.
5. **Put On Drone VR Glasses**: Physically grab the glowing VR goggles sitting on your passenger dashboard (or press **Y** on the left controller) to switch into 3D Drone FPV!
6. **Thumbsticks & Buttons**:
   - **Left Stick**: Fly / Orbit Drone • **Left Trigger**: Brake • **X**: Launch/Land Drone • **Y**: Put On/Off Drone VR Glasses
   - **Right Stick**: Orbit Drone / Manual Throttle • **A**: Drive / Edit • **B**: FERS Solver Reinforce / Auto-Build

---

## Local Development & Verification

```bash
npm install
npm run dev           # Start dev server at http://127.0.0.1:4175
npm run check         # Typecheck + Unit tests + 50-Level Physics Verifier + Production Build
npm run test:e2e      # Playwright Chromium + Quest 3 IWER WebXR E2E suite
```

## Deploy to GitHub Pages

This repository ships with `.github/workflows/deploy.yml`, `public/.nojekyll`, and `base: './'` in `vite.config.ts`:

1. Push the repository to GitHub.
2. Go to **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Every push to `main` automatically runs `npm run check` and publishes `dist/` to `https://<username>.github.io/<repo>/`.
