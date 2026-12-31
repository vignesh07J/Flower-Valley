# Flower Valley

Flower Valley is a creative 3D environment built for fun and exploration, featuring a cinematic journey from outer space into a beautiful alpine flower valley.

## Features

- **Space to Earth Approach** — Starfield, subtle galactic nebulae, and a sunlit Earth globe with atmospheric limb scattering and orbital cloud shadows.
- **Cloud Descent & World-Space Sky** — Layered cumulus descent transitioning smoothly into a continuous, rotation-invariant world-space atmospheric cloud dome with independent drift and golden-hour lighting.
- **Alpine Flower Valley** — Snow-capped mountain range, conifer forest, mossy terrain, wildflowers with multi-tier LODs, wind animation, and a walkable meadow trail.
- **Living Atmosphere & Wildlife** — Animated 3D birds with articulated wingbeats, gliding, and distance LOD; butterflies; floating sunlit pollen motes.
- **Interactive Exploration** — Smooth free-look camera controls, guided walk through the meadow, interactive wooden mailbox scene, and a responsive ending/replay flow.
- **Procedural Web Audio** — Real-time synthesized ambient soundscape (wind, space ambience, meadow textures, and bird calls) using the Web Audio API with no external audio files.
- **Optimized Asset Pipeline** — Compressed Meshopt + Basis Universal KTX2 botanical models and textures for efficient WebGL loading.

## Technologies Used

- [Three.js](https://threejs.org/) (`0.187.x`) & WebGL 2
- [React](https://react.dev/) (`19.x`) & [TypeScript](https://www.typescriptlang.org/)
- [Vite](https://vite.dev/) (`6.x`)
- [postprocessing](https://github.com/pmndrs/postprocessing)
- [lucide-react](https://lucide.dev/)
- [Oxlint](https://oxc.rs/)
- [glTF-Transform](https://gltf-transform.dev/), Meshopt & Basis Universal KTX2

## Local Installation

Prerequisites: [Node.js](https://nodejs.org/) (v18+ recommended) and `npm`.

```bash
git clone https://github.com/<your-username>/Flower-Valley.git
cd Flower-Valley
npm install
```

## Development Commands

```bash
npm run dev      # Start the local Vite development server
npm run lint     # Run static analysis checks with Oxlint
```

## Production Build

```bash
npm run build    # Type-check with TypeScript and build into dist/
npm run preview  # Preview the production build locally
```

## Asset Credits & Licenses

- **Botanical 3D Scans & Mossy Rocks (`public/models/botanical-opt/`)**: Sourced from [Poly Haven](https://polyhaven.com/) under the [CC0 1.0 Universal (Public Domain)](https://creativecommons.org/publicdomain/zero/1.0/) license, compressed with Meshopt and Basis Universal KTX2.
- **Basis Universal KTX2 Transcoder (`public/basis/`)**: Licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) ([BinomialLLC/basis_universal](https://github.com/BinomialLLC/basis_universal)).
- **Planetary Earth Textures (`public/textures/earth/`)**: Derived from NASA Earth imagery / Three.js example texture maps (public domain / MIT example distribution).
- **Audio**: Synthesized procedurally at runtime using the browser Web Audio API (no third-party audio assets).
- **Web Fonts**: Google Fonts (`Caveat`, `Cormorant Garamond`, `Plus Jakarta Sans`) loaded via stylesheet in `index.html`.
