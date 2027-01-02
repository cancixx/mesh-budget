# Changelog

All notable changes to `mesh-budget` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Planned
- Godot `.tscn`/`.tres` and Unity `.meta` import validation rules
- SARIF and HTML report output formats for CI workflows

## [0.2.0] - 2027-01-02

### Added
- Opt-in `mesh/non-uniform-scale` rule for node transforms in GLB and glTF, with CLI and TOML settings (#8, contributed by @Eljees).
- `mesh/missing-lod` rule: flags high-polygon meshes (triangles above `lod_required_above_tris`, default `5000`) that lack a sibling `_LOD1`/`_lod1` file in the same directory or an `MSFT_lod` extension (declared via `extensionsUsed` or attached to a node) in glTF JSON; skips `_LOD1`/`_LOD2`/`_LOD3` assets themselves (#7, contributed by @t3ratech).
- `mesh.lod_required_above_tris` config option and `--lod-required-above-tris` CLI flag (#7).

## [0.1.0] - 2026-12-29

### Added
- Engine-agnostic CLI (`mesh-budget check`) for Godot, Unity, Blender, and Three.js asset pipelines without launching a game engine
- `.glb`/`.gltf` triangle count inspection (`mesh/triangle-budget`)
- `.glb`/`.gltf` node and pivot origin offset inspection (`mesh/pivot-offset`)
- Non-power-of-two texture detection (`tex/non-power-of-two`) for `.png`, `.jpg`, `.webp`, and embedded glTF textures
- Texture VRAM footprint estimation and per-asset/total budget enforcement (`tex/vram-budget`)
- `.wav` audio specification checks (`audio/wav-spec`) for sample rate, bit depth, and channel count
- `.mesh-budget.toml` configuration support, human-readable terminal reporting, and JSON output (`--format json`)

[Unreleased]: https://github.com/cancixx/mesh-budget/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/cancixx/mesh-budget/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/cancixx/mesh-budget/releases/tag/v0.1.0
