# mesh-budget

Engine-agnostic CLI and CI asset linter for Godot, Unity, Blender, and Three.js projects. Inspects `.glb`/`.gltf` triangle counts, node/pivot offsets, non-power-of-two textures, texture VRAM budgets, and WAV audio specs without launching a game engine or headless Blender.

[![CI](https://img.shields.io/github/actions/workflow/status/cancixx/mesh-budget/ci.yml?branch=main&label=CI)](https://github.com/cancixx/mesh-budget/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/mesh-budget)](https://www.npmjs.com/package/mesh-budget)
[![Node >=18](https://img.shields.io/node/v/mesh-budget)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> [!NOTE]
> **Status (`v0.2.0`, early alpha):** Core `.glb`/`.gltf` geometry & pivot checks, LOD & non-uniform scale checks, texture dimension/VRAM checks, and `.wav` spec checks are active under the [MIT License](LICENSE). Engine-specific metadata rules (`.tscn`, `.meta`) are planned; see [CHANGELOG.md](CHANGELOG.md) for current scope.

## Quickstart

Run a single pass over your project's asset directory:

```bash
mesh-budget check ./assets --max-tris 15000 --max-vram-mb 64 --pow2
```

Example output:

```text
mesh-budget v0.2.0 — scanning ./assets (14 files)

FAIL  characters/hero.glb
      [mesh/triangle-budget] 24,812 tris exceeds max 15,000
      [mesh/pivot-offset]    root node offset (0.00, 1.42, 0.00) exceeds max 0.01m

FAIL  textures/brick_albedo.png
      [tex/non-power-of-two] 1500x1024 is not power-of-two
      [tex/vram-budget]      6.14 MB estimated exceeds max 4.00 MB

WARN  audio/footstep_01.wav
      [audio/wav-spec]       stereo 96000 Hz 24-bit (expected mono <= 48000 Hz 16-bit)

Result: 2 failed, 1 warning, 11 passed (exit code 1)
```

## Why mesh-budget

Most teams discover oversized meshes, off-center pivots, or uncompressed 4K non-power-of-two textures only after importing them into an engine or profiling a slow mobile build. `mesh-budget` catches those regressions in pull requests before they merge:

- **No game engine or Blender required:** Parses `.glb`/`.gltf`, image headers (`.png`, `.jpg`, `.webp`), and `.wav` RIFF chunks directly in Node.js 18+ with zero runtime dependencies—no headless Unity, Godot, or Blender installation in CI.
- **One policy across engines:** Share the same `.mesh-budget.toml` ruleset across Godot, Unity, Blender export folders, and Three.js web bundles.
- **CI-native output:** Returns non-zero exit codes on budget violations and emits machine-readable JSON for PR annotations.
- **What it deliberately does not do:** `mesh-budget` is a read-only linter. It does not decimate meshes, resize or compress textures, rewrite `.glb` pivots, or validate engine-specific scripts and shaders. Use Blender, `gltfpack`, or your engine's import pipeline to fix flagged assets.

## Install

Requires **Node.js 18+** (zero runtime dependencies, cross-platform on Linux, macOS, and Windows).

**Run directly with npx:**

```bash
npx mesh-budget check ./assets
```

**Or install globally / as a dev dependency:**

```bash
npm install -g mesh-budget
# or in a project:
npm install --save-dev mesh-budget
```

**Verify installation:**

```bash
mesh-budget --version
# mesh-budget 0.2.0
```

## Common Invocations

```bash
# Lint using rules from .mesh-budget.toml in the project root
mesh-budget check ./assets

# Enforce strict geometry & pivot rules on exported GLB files
mesh-budget check ./exports --max-tris 10000 --max-pivot-offset 0.005

# Audit texture power-of-two alignment and per-texture VRAM ceiling
mesh-budget check ./textures --pow2 --max-tex-vram-mb 8

# Output JSON for CI scripts and PR comment bots
mesh-budget check ./assets --format json
```

> [!TIP]
> Add `mesh-budget` to GitHub Actions using the bundled composite action (`action.yml`) or `npx`:
>
> ```yaml
> - uses: cancixx/mesh-budget@v0.2.0
>   with:
>     path: ./assets
>     config: .mesh-budget.toml
>     format: github
> ```

## Built-in Rules & Configuration

| Rule ID | Target Formats | What It Checks |
| :--- | :--- | :--- |
| `mesh/missing-lod` | `.glb`, `.gltf` | High-poly meshes above `lod_required_above_tris` (default `5000` tris) must have a sibling `_LOD1`/`_lod1` file in the same directory or an `MSFT_lod` glTF node |
| `mesh/triangle-budget` | `.glb`, `.gltf` | Total and per-mesh triangle counts against budget |
| `mesh/pivot-offset` | `.glb`, `.gltf` | Root/node translation offset from origin `(0, 0, 0)` |
| `mesh/non-uniform-scale` | `.glb`, `.gltf` | Local node scale and mirrored transforms (opt-in) |
| `tex/non-power-of-two` | `.png`, `.jpg`, `.webp`, embedded GLTF | Width and height alignment to powers of two |
| `tex/vram-budget` | `.png`, `.jpg`, `.webp`, embedded GLTF | Estimated uncompressed GPU VRAM footprint per texture and total |
| `audio/wav-spec` | `.wav` | Sample rate, bit depth, and channel count (mono/stereo) |

Use `--check-scale` to inspect every node, including children. The rule reads local TRS or matrix transforms, not world transforms. It warns when an axis differs from unit length by more than `0.0001`. Use `--allow-uniform-scale` to skip warnings for uniformly scaled assets. Mirrored transforms, collapsed axes and scale ratios above `--max-aspect-ratio` (longest axis divided by shortest, default `2`) still fail.

Create `.mesh-budget.toml` at your repository root to commit shared budgets:

```toml
[mesh]
max_triangles = 15000
max_pivot_offset = 0.01
check_non_uniform_scale = false
allow_uniform_scale = false
max_aspect_ratio = 2
lod_required_above_tris = 5000

[texture]
require_power_of_two = true
max_vram_mb_per_asset = 4.0
max_total_vram_mb = 64.0

[audio]
max_sample_rate = 48000
max_bit_depth = 16
require_mono = false
```

---

See [CONTRIBUTING.md](CONTRIBUTING.md) to add a lint rule, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations, [CHANGELOG.md](CHANGELOG.md) for release history, and [LICENSE](LICENSE) for MIT license terms.
