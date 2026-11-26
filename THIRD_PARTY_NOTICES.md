# Third-Party Notices & Attributions

Bridge VR is 100% open source under the MIT License and uses the following open-source libraries and engineering inspirations:

- **Three.js** (MIT License) — WebGL & WebXR 3D rendering engine (`https://threejs.org`).
- **Vite** (MIT License) — Static production bundler for GitHub Pages deployment.
- **IWER (Immersive Web Emulation Runtime)** (MIT License) — Meta Quest WebXR test emulation (`https://github.com/meta-quest/iwer`).
- **Structural FEM Methodology Inspiration — FERS_core** (`https://github.com/Jeroen124/FERS_core`, SDK BSD-3-Clause): Inspired the Direct Stiffness Method (`K·u = F`) moving-load envelope, Euler buckling unity checks, and iterative FEM-driven structural auto-solver implemented clean-room in TypeScript inside `src/core/fem.ts` and `src/core/solver.ts`. No proprietary or PolyForm binaries are bundled.
- **Procedural Audio & Textures**: All audio waveforms, road textures, dashboard gauges, and icons are synthesized procedurally at runtime with zero external copyrighted assets.
