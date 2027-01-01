import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_CONFIG,
  estimateVramMb,
  formatReport,
  isPowerOfTwo,
  lintGltfBuffer,
  lintImageBuffer,
  lintWavBuffer,
  loadConfig,
  parseCliArgs,
  parseImageBuffer,
  parseTomlConfig,
  parseWavBuffer,
  scanDirectory,
} from '../src/index.js';

// ---------- Synthetic binary fixture builders ----------

function buildGlb(doc: Record<string, unknown>, binChunk?: Buffer): Buffer {
  const jsonRaw = Buffer.from(JSON.stringify(doc), 'utf8');
  const jsonPadLen = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkData = Buffer.concat([jsonRaw, Buffer.alloc(jsonPadLen, 0x20)]);

  const chunks: Buffer[] = [];
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunkData.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4); // JSON
  chunks.push(jsonHeader, jsonChunkData);

  if (binChunk && binChunk.length > 0) {
    const binPadLen = (4 - (binChunk.length % 4)) % 4;
    const binData = Buffer.concat([binChunk, Buffer.alloc(binPadLen, 0x00)]);
    const binHeader = Buffer.alloc(8);
    binHeader.writeUInt32LE(binData.length, 0);
    binHeader.writeUInt32LE(0x004e4942, 4); // BIN\0
    chunks.push(binHeader, binData);
  }

  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4); // version 2
  header.writeUInt32LE(12 + body.length, 8);
  return Buffer.concat([header, body]);
}

function buildPngHeader(width: number, height: number, bitDepth = 8, colorType = 6): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0); // IHDR payload length
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr.writeUInt8(bitDepth, 16);
  ihdr.writeUInt8(colorType, 17);
  // compression, filter, interlace = 0, CRC = 0 (placeholder)
  return Buffer.concat([sig, ihdr]);
}

function buildJpegHeader(width: number, height: number, progressive = false): Buffer {
  // SOI + APP0(4 bytes) + SOF0/SOF2 + EOI
  const buf = Buffer.alloc(2 + 6 + 13 + 2);
  let o = 0;
  buf[o++] = 0xff;
  buf[o++] = 0xd8; // SOI
  // APP0
  buf[o++] = 0xff;
  buf[o++] = 0xe0;
  buf.writeUInt16BE(4, o);
  o += 2;
  buf.writeUInt16BE(0, o);
  o += 2;
  // SOF0 (0xC0) or SOF2 (0xC2)
  buf[o++] = 0xff;
  buf[o++] = progressive ? 0xc2 : 0xc0;
  buf.writeUInt16BE(11, o);
  o += 2;
  buf.writeUInt8(8, o++); // precision
  buf.writeUInt16BE(height, o);
  o += 2;
  buf.writeUInt16BE(width, o);
  o += 2;
  buf.writeUInt8(3, o++); // components
  // padding 3 bytes
  o += 3;
  // EOI
  buf[o++] = 0xff;
  buf[o++] = 0xd9;
  return buf;
}

function buildWebpVp8x(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

function buildWebpVp8l(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf[20] = 0x2f;
  const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  buf.writeUInt32LE(packed >>> 0, 21);
  return buf;
}

function buildWebpVp8(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return buf;
}

function buildWav(channels: number, sampleRate: number, bitDepth: number, includeJunk = false): Buffer {
  const chunks: Buffer[] = [];
  if (includeJunk) {
    const junk = Buffer.alloc(12);
    junk.write('JUNK', 0, 'ascii');
    junk.writeUInt32LE(4, 4);
    chunks.push(junk);
  }
  const fmt = Buffer.alloc(24);
  fmt.write('fmt ', 0, 'ascii');
  fmt.writeUInt32LE(16, 4); // PCM fmt chunk size
  fmt.writeUInt16LE(1, 8); // PCM format
  fmt.writeUInt16LE(channels, 10);
  fmt.writeUInt32LE(sampleRate, 12);
  const byteRate = (sampleRate * channels * bitDepth) / 8;
  fmt.writeUInt32LE(byteRate, 16);
  fmt.writeUInt16LE((channels * bitDepth) / 8, 20);
  fmt.writeUInt16LE(bitDepth, 22);
  chunks.push(fmt);

  const data = Buffer.alloc(12);
  data.write('data', 0, 'ascii');
  data.writeUInt32LE(4, 4);
  chunks.push(data);

  const payload = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + payload.length, 4);
  header.write('WAVE', 8, 'ascii');
  return Buffer.concat([header, payload]);
}

// ---------- Tests ----------

describe('config & TOML parser', () => {
  it('parses [mesh], [texture], [audio] TOML with comments and floats', () => {
    const toml = `
      # Shared asset budgets
      [mesh]
      max_triangles = 10_000 # mobile limit
      max_pivot_offset = 0.005

      [texture]
      require_power_of_two = false
      max_vram_mb_per_asset = 8.5
      max_total_vram_mb = 128.0

      [audio]
      max_sample_rate = 44100
      max_bit_depth = 16
      require_mono = true
    `;
    const parsed = parseTomlConfig(toml);
    assert.equal(parsed.mesh?.max_triangles, 10000);
    assert.equal(parsed.mesh?.max_pivot_offset, 0.005);
    assert.equal(parsed.texture?.require_power_of_two, false);
    assert.equal(parsed.texture?.max_vram_mb_per_asset, 8.5);
    assert.equal(parsed.texture?.max_total_vram_mb, 128);
    assert.equal(parsed.audio?.max_sample_rate, 44100);
    assert.equal(parsed.audio?.require_mono, true);
  });

  it('parses CLI flags and overrides TOML values', () => {
    const parsed = parseCliArgs([
      'check',
      './assets',
      '--max-tris',
      '5000',
      '--max-pivot-offset',
      '0.02',
      '--no-pow2',
      '--max-tex-vram-mb',
      '2',
      '--max-vram-mb',
      '32',
      '--max-sample-rate',
      '22050',
      '--max-bit-depth',
      '8',
      '--mono',
      '--format',
      'json',
    ]);
    assert.equal(parsed.command, 'check');
    assert.equal(parsed.targetDir, './assets');
    assert.equal(parsed.format, 'json');
    const cfg = loadConfig({ overrides: parsed.overrides });
    assert.equal(cfg.mesh.max_triangles, 5000);
    assert.equal(cfg.mesh.max_pivot_offset, 0.02);
    assert.equal(cfg.texture.require_power_of_two, false);
    assert.equal(cfg.texture.max_vram_mb_per_asset, 2);
    assert.equal(cfg.texture.max_total_vram_mb, 32);
    assert.equal(cfg.audio.max_sample_rate, 22050);
    assert.equal(cfg.audio.max_bit_depth, 8);
    assert.equal(cfg.audio.require_mono, true);
  });
});

describe('GLB & GLTF parser', () => {
  it('checks TRS scale on child nodes only when enabled', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      nodes: [
        { children: [1, 2, 3, 4], scale: [1, 1, 1] },
        { scale: [1.00001, 1, 1] },
        { scale: [2, 2, 2] },
        { scale: [1, 1.5, 1] },
        { scale: [-1, 1, 1] },
      ],
    });
    assert.equal(lintGltfBuffer('a.glb', glb, true, DEFAULT_CONFIG).status, 'pass');
    const mesh = { ...DEFAULT_CONFIG.mesh, check_non_uniform_scale: true, max_aspect_ratio: 1.5 };
    const report = lintGltfBuffer('a.glb', glb, true, { ...DEFAULT_CONFIG, mesh });
    assert.deepEqual(report.findings.map(f => f.severity), ['warn', 'warn', 'fail']);
    assert.match(report.findings[2].message, /node 4.*mirrored/);

    const strict = { ...mesh, allow_uniform_scale: true, max_aspect_ratio: 1.4 };
    const filtered = lintGltfBuffer('a.glb', glb, true, { ...DEFAULT_CONFIG, mesh: strict });
    assert.deepEqual(filtered.findings.map(f => f.severity), ['fail', 'fail']);
    assert.match(filtered.findings[0].message, /node 3.*ratio/);
  });

  it('distinguishes rotation, reflection and collapsed axes in column-major matrices', () => {
    const matrix = (x: number, y: number) => [0, x, 0, 0, -y, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const nodes = [matrix(1, 1), matrix(-1, 1), matrix(2, 1), matrix(1, 0)].map(matrix => ({ matrix }));
    const doc = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, nodes }));
    const mesh = { ...DEFAULT_CONFIG.mesh, check_non_uniform_scale: true, max_aspect_ratio: 2 };
    const report = lintGltfBuffer('a.gltf', doc, false, { ...DEFAULT_CONFIG, mesh });
    assert.deepEqual(report.findings.map(f => f.severity), ['fail', 'warn', 'fail']);
    assert.ok(report.findings.every(f => f.rule === 'mesh/non-uniform-scale'));
    assert.match(report.findings[0].message, /node 1.*mirrored/);
  });

  it('loads scale settings from TOML and overrides the limit from the CLI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scale-'));
    try {
      writeFileSync(join(dir, '.mesh-budget.toml'),
        '[mesh]\ncheck_non_uniform_scale = true\nallow_uniform_scale = true\nmax_aspect_ratio = 4\n');
      const fromFile = loadConfig({ targetDir: dir });
      assert.equal(fromFile.mesh.check_non_uniform_scale, true);
      assert.equal(fromFile.mesh.allow_uniform_scale, true);
      assert.equal(fromFile.mesh.max_aspect_ratio, 4);
      const { overrides } = parseCliArgs(['check', dir, '--check-scale', '--allow-uniform-scale', '--max-aspect-ratio', '3']);
      assert.deepEqual(overrides, { checkScale: true, allowUniformScale: true, maxAspectRatio: 3 });
      assert.equal(loadConfig({ targetDir: dir, overrides }).mesh.max_aspect_ratio, 3);
      assert.throws(() => loadConfig({ overrides: { maxAspectRatio: 0.9 } }), /at least 1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes valid GLB within triangle and pivot budgets', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Crate', translation: [0, 0, 0], mesh: 0 }],
      meshes: [{ primitives: [{ indices: 0, attributes: { POSITION: 1 }, mode: 4 }] }],
      accessors: [{ count: 3600 }, { count: 1200 }],
    });
    const report = lintGltfBuffer('props/crate.glb', glb, true, DEFAULT_CONFIG);
    assert.equal(report.status, 'pass');
    assert.equal(report.metrics.triangles, 1200);
    assert.equal(report.metrics.pivotOffset, 0);
    assert.equal(report.findings.length, 0);
  });

  it('fails over-budget triangles and offset root pivot in GLB', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Hero', translation: [0, 1.42, 0], mesh: 0 }],
      meshes: [{ primitives: [{ indices: 0, mode: 4 }] }],
      accessors: [{ count: 24812 * 3 }],
    });
    const report = lintGltfBuffer('characters/hero.glb', glb, true, DEFAULT_CONFIG);
    assert.equal(report.status, 'fail');
    assert.equal(report.metrics.triangles, 24812);
    assert.equal(report.metrics.lodMissing, true);
    assert.equal(report.findings.length, 3);
    assert.equal(report.findings[0].rule, 'mesh/triangle-budget');
    assert.equal(report.findings[1].rule, 'mesh/pivot-offset');
    assert.equal(report.findings[2].rule, 'mesh/missing-lod');
    assert.match(report.findings[1].message, /\(0\.00, 1\.42, 0\.00\)/);
  });

  it('counts non-indexed POSITION triangles, TRIANGLE_STRIP (5), and TRIANGLE_FAN (6) in GLTF JSON', () => {
    const gltf = Buffer.from(
      JSON.stringify({
        asset: { version: '2.0' },
        scenes: [{ nodes: [0] }],
        nodes: [{ name: 'StripFan', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], mesh: 0 }],
        meshes: [
          {
            primitives: [
              { attributes: { POSITION: 0 }, mode: 4 }, // 300 / 3 = 100
              { indices: 1, mode: 5 }, // strip: 10 - 2 = 8
              { indices: 2, mode: 6 }, // fan: 6 - 2 = 4
            ],
          },
        ],
        accessors: [{ count: 300 }, { count: 10 }, { count: 6 }],
      }),
      'utf8',
    );
    const report = lintGltfBuffer('meshes/strip.gltf', gltf, false, DEFAULT_CONFIG);
    assert.equal(report.status, 'pass');
    assert.equal(report.metrics.triangles, 112);
  });

  it('inspects embedded PNG inside GLB BIN chunk for NPOT and VRAM', () => {
    const npotPng = buildPngHeader(1500, 1024);
    const glb = buildGlb(
      {
        asset: { version: '2.0' },
        scenes: [{ nodes: [0] }],
        nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [{ count: 30 }],
        bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: npotPng.length }],
        images: [{ name: 'albedo', bufferView: 0, mimeType: 'image/png' }],
      },
      npotPng,
    );
    const report = lintGltfBuffer('props/textured.glb', glb, true, DEFAULT_CONFIG);
    assert.equal(report.status, 'fail');
    assert.ok(report.findings.some((f) => f.rule === 'tex/non-power-of-two'));
    assert.ok(report.findings.some((f) => f.rule === 'tex/vram-budget'));
  });

  it('missing-lod: low-poly mesh (below threshold) passes without LOD', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Crate', mesh: 0 }],
      meshes: [{ primitives: [{ indices: 0 }] }],
      accessors: [{ count: 4500 * 3 }],
    });
    const report = lintGltfBuffer('props/crate.glb', glb, true, DEFAULT_CONFIG);
    assert.equal(report.status, 'pass');
    assert.equal(report.metrics.lodMissing, undefined);
    assert.equal(
      report.findings.some((f) => f.rule === 'mesh/missing-lod'),
      false,
    );
  });

  it('missing-lod: high-poly mesh without LOD sibling or MSFT_lod fails', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Hero', mesh: 0 }],
      meshes: [{ primitives: [{ indices: 0 }] }],
      accessors: [{ count: 6000 * 3 }],
    });
    const report = lintGltfBuffer('characters/hero.glb', glb, true, DEFAULT_CONFIG);
    assert.equal(report.status, 'fail');
    assert.equal(report.metrics.lodMissing, true);
    assert.ok(report.findings.some((f) => f.rule === 'mesh/missing-lod'));
    assert.match(report.findings.find((f) => f.rule === 'mesh/missing-lod')!.message, /6,000 tris/);
  });

  it('missing-lod: high-poly mesh with sibling _LOD1.glb passes', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Hero', mesh: 0 }],
      meshes: [{ primitives: [{ indices: 0 }] }],
      accessors: [{ count: 6000 * 3 }],
    });
    const report = lintGltfBuffer('characters/hero.glb', glb, true, DEFAULT_CONFIG, [
      'hero_LOD1.glb',
    ]);
    assert.equal(report.status, 'pass');
    assert.equal(report.metrics.lodMissing, false);
    assert.equal(
      report.findings.some((f) => f.rule === 'mesh/missing-lod'),
      false,
    );
  });

  it('missing-lod: high-poly mesh with sibling _lod1.glb (lowercase) passes', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Hero', mesh: 0 }],
      meshes: [{ primitives: [{ indices: 0 }] }],
      accessors: [{ count: 6000 * 3 }],
    });
    const report = lintGltfBuffer('characters/hero.glb', glb, true, DEFAULT_CONFIG, [
      'hero_lod1.gltf',
    ]);
    assert.equal(report.status, 'pass');
    assert.equal(report.metrics.lodMissing, false);
  });

  it('missing-lod: high-poly mesh with MSFT_lod extension passes', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      extensionsUsed: ['MSFT_lod'],
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Hero', mesh: 0 }],
      meshes: [{ primitives: [{ indices: 0 }] }],
      accessors: [{ count: 6000 * 3 }],
    });
    const report = lintGltfBuffer('characters/hero.glb', glb, true, DEFAULT_CONFIG);
    assert.equal(report.status, 'pass');
    assert.equal(report.metrics.lodMissing, false);
  });

  it('missing-lod: high-poly mesh with node-level MSFT_lod extension passes', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Hero', mesh: 0, extensions: { MSFT_lod: { ids: [1] } } }],
      meshes: [{ primitives: [{ indices: 0 }] }],
      accessors: [{ count: 6000 * 3 }],
    });
    const report = lintGltfBuffer('characters/hero.glb', glb, true, DEFAULT_CONFIG);
    assert.equal(report.status, 'pass');
    assert.equal(report.metrics.lodMissing, false);
    assert.equal(
      report.findings.some((f) => f.rule === 'mesh/missing-lod'),
      false,
    );
  });

  it('missing-lod: _LOD2.glb itself is skipped even when high-poly without LOD1 sibling', () => {
    const glb = buildGlb({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'Hero_LOD2', mesh: 0 }],
      meshes: [{ primitives: [{ indices: 0 }] }],
      accessors: [{ count: 9000 * 3 }],
    });
    const report = lintGltfBuffer('characters/hero_LOD2.glb', glb, true, DEFAULT_CONFIG, [
      'hero.glb',
    ]);
    assert.equal(report.status, 'pass');
    assert.equal(report.metrics.lodMissing, undefined);
    assert.equal(
      report.findings.some((f) => f.rule === 'mesh/missing-lod'),
      false,
    );
  });
});

describe('image header parser (PNG, JPEG, WebP)', () => {
  it('validates power-of-two helper and VRAM estimation formula', () => {
    assert.equal(isPowerOfTwo(512), true);
    assert.equal(isPowerOfTwo(1024), true);
    assert.equal(isPowerOfTwo(1500), false);
    assert.equal(isPowerOfTwo(0), false);
    const vram1024 = estimateVramMb(1024, 1024);
    assert.ok(Math.abs(vram1024 - 5.332) < 0.01);
  });

  it('parses PNG, JPEG (SOF0 & SOF2), and WebP (VP8X, VP8L, VP8 ) headers', () => {
    const png = parseImageBuffer(buildPngHeader(512, 512));
    assert.deepEqual({ format: png.format, w: png.width, h: png.height }, { format: 'png', w: 512, h: 512 });

    const jpgBaseline = parseImageBuffer(buildJpegHeader(256, 512, false));
    assert.deepEqual(
      { format: jpgBaseline.format, w: jpgBaseline.width, h: jpgBaseline.height },
      { format: 'jpeg', w: 256, h: 512 },
    );

    const jpgProgressive = parseImageBuffer(buildJpegHeader(1024, 512, true));
    assert.equal(jpgProgressive.width, 1024);
    assert.equal(jpgProgressive.height, 512);

    const vp8x = parseImageBuffer(buildWebpVp8x(2048, 1024));
    assert.deepEqual({ format: vp8x.format, w: vp8x.width, h: vp8x.height }, { format: 'webp', w: 2048, h: 1024 });

    const vp8l = parseImageBuffer(buildWebpVp8l(512, 256));
    assert.deepEqual({ format: vp8l.format, w: vp8l.width, h: vp8l.height }, { format: 'webp', w: 512, h: 256 });

    const vp8 = parseImageBuffer(buildWebpVp8(640, 480));
    assert.deepEqual({ format: vp8.format, w: vp8.width, h: vp8.height }, { format: 'webp', w: 640, h: 480 });
  });

  it('flags NPOT and VRAM violation on oversized PNG', () => {
    const report = lintImageBuffer('textures/brick_albedo.png', buildPngHeader(1500, 1024), DEFAULT_CONFIG);
    assert.equal(report.status, 'fail');
    assert.equal(report.findings.length, 2);
    assert.equal(report.findings[0].rule, 'tex/non-power-of-two');
    assert.equal(report.findings[1].rule, 'tex/vram-budget');
  });

  it('passes 512x512 PNG under default 4 MB VRAM limit', () => {
    const report = lintImageBuffer('textures/icon.png', buildPngHeader(512, 512), DEFAULT_CONFIG);
    assert.equal(report.status, 'pass');
    assert.equal(report.findings.length, 0);
  });
});

describe('WAV header parser', () => {
  it('passes 48kHz 16-bit mono WAV including preceding JUNK chunk', () => {
    const wav = buildWav(1, 48000, 16, true);
    const info = parseWavBuffer(wav);
    assert.equal(info.channels, 1);
    assert.equal(info.sampleRate, 48000);
    assert.equal(info.bitsPerSample, 16);

    const report = lintWavBuffer('audio/ok.wav', wav, DEFAULT_CONFIG);
    assert.equal(report.status, 'pass');
  });

  it('warns on 96kHz 24-bit stereo WAV when mono <= 48kHz 16-bit expected', () => {
    const wav = buildWav(2, 96000, 24);
    const cfg = loadConfig({ overrides: { mono: true } });
    const report = lintWavBuffer('audio/footstep_01.wav', wav, cfg);
    assert.equal(report.status, 'warn');
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].rule, 'audio/wav-spec');
    assert.match(report.findings[0].message, /stereo 96000 Hz 24-bit/);
    assert.match(report.findings[0].message, /expected mono <= 48000 Hz 16-bit/);
  });
});

describe('directory scanner & CLI integration', () => {
  it('scans nested fixture directory, skips ignored dirs, applies .mesh-budget.toml, and verifies CLI exit codes & JSON output', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mesh-budget-test-'));
    try {
      mkdirSync(join(dir, 'characters'), { recursive: true });
      mkdirSync(join(dir, 'textures'), { recursive: true });
      mkdirSync(join(dir, 'audio'), { recursive: true });
      mkdirSync(join(dir, 'node_modules', 'ignored'), { recursive: true });
      mkdirSync(join(dir, '.git'), { recursive: true });

      writeFileSync(
        join(dir, '.mesh-budget.toml'),
        `[mesh]
max_triangles = 15000
max_pivot_offset = 0.01

[texture]
require_power_of_two = true
max_vram_mb_per_asset = 4.0
max_total_vram_mb = 64.0

[audio]
max_sample_rate = 48000
max_bit_depth = 16
require_mono = true
`,
      );

      // Failing mesh
      writeFileSync(
        join(dir, 'characters', 'hero.glb'),
        buildGlb({
          asset: { version: '2.0' },
          scenes: [{ nodes: [0] }],
          nodes: [{ name: 'Hero', translation: [0, 1.42, 0], mesh: 0 }],
          meshes: [{ primitives: [{ indices: 0 }] }],
          accessors: [{ count: 24812 * 3 }],
        }),
      );

      // Failing texture
      writeFileSync(join(dir, 'textures', 'brick_albedo.png'), buildPngHeader(1500, 1024));

      // Passing texture
      writeFileSync(join(dir, 'textures', 'ui_btn.png'), buildPngHeader(512, 512));

      // Warning WAV
      writeFileSync(join(dir, 'audio', 'footstep_01.wav'), buildWav(2, 96000, 24));

      // Ignored files inside node_modules and .git
      writeFileSync(join(dir, 'node_modules', 'ignored', 'huge.png'), buildPngHeader(4096, 4096));
      writeFileSync(join(dir, '.git', 'bad.wav'), buildWav(2, 192000, 32));

      const cfg = loadConfig({ targetDir: dir });
      const report = scanDirectory(dir, cfg);

      assert.equal(report.summary.totalFiles, 4);
      assert.equal(report.summary.failed, 2);
      assert.equal(report.summary.warned, 1);
      assert.equal(report.summary.passed, 1);
      assert.equal(report.summary.exitCode, 1);

      const textOut = formatReport(report, 'text');
      assert.match(textOut, /FAIL\s+characters\/hero\.glb/);
      assert.match(textOut, /FAIL\s+textures\/brick_albedo\.png/);
      assert.match(textOut, /WARN\s+audio\/footstep_01\.wav/);
      assert.match(textOut, /Result: 2 failed, 1 warning, 1 passed \(exit code 1\)/);

      const ghOut = formatReport(report, 'github');
      assert.match(ghOut, /::error file=characters\/hero\.glb,title=mesh\/triangle-budget::/);
      assert.match(ghOut, /::warning file=audio\/footstep_01\.wav,title=audio\/wav-spec::/);

      // Execute compiled CLI binary via node
      const cliJs = resolve('dist/cli.js');
      const versionOut = execFileSync(process.execPath, [cliJs, '--version'], { encoding: 'utf8' });
      assert.equal(versionOut.trim(), 'mesh-budget 0.1.0');

      let cliExitCode = 0;
      let cliJsonStdout = '';
      try {
        execFileSync(process.execPath, [cliJs, 'check', dir, '--format', 'json'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err: unknown) {
        const execErr = err as { status?: number; stdout?: string };
        cliExitCode = execErr.status ?? 0;
        cliJsonStdout = execErr.stdout ?? '';
      }
      assert.equal(cliExitCode, 1);
      const jsonParsed = JSON.parse(cliJsonStdout) as { summary: { failed: number; warned: number; passed: number } };
      assert.equal(jsonParsed.summary.failed, 2);
      assert.equal(jsonParsed.summary.warned, 1);
      assert.equal(jsonParsed.summary.passed, 1);

      // Verify passing directory returns exit code 0
      const cleanDir = mkdtempSync(join(tmpdir(), 'mesh-budget-pass-'));
      try {
        writeFileSync(join(cleanDir, 'ok.png'), buildPngHeader(256, 256));
        writeFileSync(join(cleanDir, 'ok.wav'), buildWav(1, 48000, 16));
        const okOut = execFileSync(process.execPath, [cliJs, 'check', cleanDir, '--format', 'json'], {
          encoding: 'utf8',
        });
        const okJson = JSON.parse(okOut) as { summary: { exitCode: number; passed: number } };
        assert.equal(okJson.summary.exitCode, 0);
        assert.equal(okJson.summary.passed, 2);
      } finally {
        rmSync(cleanDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('triggers global total VRAM budget failure when aggregate exceeds max_total_vram_mb', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mesh-budget-vram-'));
    try {
      // Three 512x512 PNGs (~1.33 MB each = ~4.0 MB total)
      writeFileSync(join(dir, 'a.png'), buildPngHeader(512, 512));
      writeFileSync(join(dir, 'b.png'), buildPngHeader(512, 512));
      writeFileSync(join(dir, 'c.png'), buildPngHeader(512, 512));

      const cfg = loadConfig({ overrides: { maxTexVramMb: 4.0, maxVramMb: 3.0 } });
      const report = scanDirectory(dir, cfg);
      assert.equal(report.summary.passed, 3);
      assert.equal(report.globalFindings.length, 1);
      assert.equal(report.globalFindings[0].rule, 'tex/vram-budget');
      assert.equal(report.summary.exitCode, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
