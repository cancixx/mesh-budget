import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BudgetConfig, OutputFormat } from './types.js';

export const VERSION = '0.1.0';

export const DEFAULT_CONFIG: BudgetConfig = {
  mesh: {
    max_triangles: 15000,
    max_pivot_offset: 0.01,
    check_non_uniform_scale: false,
    allow_uniform_scale: false,
    max_aspect_ratio: 2,
    lod_required_above_tris: 5000,
  },
  texture: {
    require_power_of_two: true,
    max_vram_mb_per_asset: 4.0,
    max_total_vram_mb: 64.0,
  },
  audio: {
    max_sample_rate: 48000,
    max_bit_depth: 16,
    require_mono: false,
  },
};

export interface ConfigOverrides {
  maxTris?: number;
  maxPivotOffset?: number;
  checkScale?: boolean;
  allowUniformScale?: boolean;
  maxAspectRatio?: number;
  lodRequiredAboveTris?: number;
  pow2?: boolean;
  maxTexVramMb?: number;
  maxVramMb?: number;
  maxSampleRate?: number;
  maxBitDepth?: number;
  mono?: boolean;
}

export interface ParsedCliArgs {
  command: 'check' | 'help' | 'version';
  targetDir: string;
  configPath?: string;
  format: OutputFormat;
  overrides: ConfigOverrides;
}

function cloneDefaultConfig(): BudgetConfig {
  return {
    mesh: { ...DEFAULT_CONFIG.mesh },
    texture: { ...DEFAULT_CONFIG.texture },
    audio: { ...DEFAULT_CONFIG.audio },
  };
}

function stripInlineComment(line: string): string {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') {
      inQuotes = !inQuotes;
    } else if (ch === '#' && !inQuotes) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlValue(raw: string): number | boolean | string {
  const val = raw.trim();
  if (val === 'true') return true;
  if (val === 'false') return false;
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  }
  const normalized = val.replace(/_/g, '');
  if (/^[+-]?\d+(\.\d+)?$/.test(normalized)) {
    return Number(normalized);
  }
  throw new Error(`Invalid TOML value: ${raw}`);
}

export function parseTomlConfig(source: string): Partial<{
  mesh: Partial<BudgetConfig['mesh']>;
  texture: Partial<BudgetConfig['texture']>;
  audio: Partial<BudgetConfig['audio']>;
}> {
  const parsed: Record<string, Record<string, number | boolean | string>> = {};
  let currentSection = '';

  const lines = source.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const cleaned = stripInlineComment(lines[idx]).trim();
    if (!cleaned) continue;

    if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
      currentSection = cleaned.slice(1, -1).trim();
      if (!parsed[currentSection]) parsed[currentSection] = {};
      continue;
    }

    const eqIdx = cleaned.indexOf('=');
    if (eqIdx === -1) {
      throw new Error(`Malformed TOML at line ${idx + 1}: ${cleaned}`);
    }

    const key = cleaned.slice(0, eqIdx).trim();
    const rawVal = cleaned.slice(eqIdx + 1).trim();
    const val = parseTomlValue(rawVal);

    if (!currentSection) {
      throw new Error(`Key "${key}" at line ${idx + 1} must be under a [section]`);
    }
    parsed[currentSection][key] = val;
  }

  return parsed as Partial<{
    mesh: Partial<BudgetConfig['mesh']>;
    texture: Partial<BudgetConfig['texture']>;
    audio: Partial<BudgetConfig['audio']>;
  }>;
}

export function loadConfig(options: {
  targetDir?: string;
  configPath?: string;
  overrides?: ConfigOverrides;
}): BudgetConfig {
  const config = cloneDefaultConfig();

  let resolvedConfigPath: string | undefined;
  if (options.configPath) {
    resolvedConfigPath = resolve(options.configPath);
    if (!existsSync(resolvedConfigPath)) {
      throw new Error(`Config file not found: ${options.configPath}`);
    }
  } else {
    const candidates = [
      options.targetDir ? join(resolve(options.targetDir), '.mesh-budget.toml') : undefined,
      join(process.cwd(), '.mesh-budget.toml'),
    ].filter((p): p is string => Boolean(p));

    resolvedConfigPath = candidates.find((p) => existsSync(p));
  }

  if (resolvedConfigPath) {
    const raw = readFileSync(resolvedConfigPath, 'utf8');
    const toml = parseTomlConfig(raw);
    if (toml.mesh) {
      if (typeof toml.mesh.max_triangles === 'number') config.mesh.max_triangles = toml.mesh.max_triangles;
      if (typeof toml.mesh.max_pivot_offset === 'number') config.mesh.max_pivot_offset = toml.mesh.max_pivot_offset;
      if (typeof toml.mesh.check_non_uniform_scale === 'boolean') config.mesh.check_non_uniform_scale = toml.mesh.check_non_uniform_scale;
      if (typeof toml.mesh.allow_uniform_scale === 'boolean') config.mesh.allow_uniform_scale = toml.mesh.allow_uniform_scale;
      if (typeof toml.mesh.max_aspect_ratio === 'number') config.mesh.max_aspect_ratio = toml.mesh.max_aspect_ratio;
      if (typeof toml.mesh.lod_required_above_tris === 'number') {
        config.mesh.lod_required_above_tris = toml.mesh.lod_required_above_tris;
      }
    }
    if (toml.texture) {
      if (typeof toml.texture.require_power_of_two === 'boolean') {
        config.texture.require_power_of_two = toml.texture.require_power_of_two;
      }
      if (typeof toml.texture.max_vram_mb_per_asset === 'number') {
        config.texture.max_vram_mb_per_asset = toml.texture.max_vram_mb_per_asset;
      }
      if (typeof toml.texture.max_total_vram_mb === 'number') {
        config.texture.max_total_vram_mb = toml.texture.max_total_vram_mb;
      }
    }
    if (toml.audio) {
      if (typeof toml.audio.max_sample_rate === 'number') config.audio.max_sample_rate = toml.audio.max_sample_rate;
      if (typeof toml.audio.max_bit_depth === 'number') config.audio.max_bit_depth = toml.audio.max_bit_depth;
      if (typeof toml.audio.require_mono === 'boolean') config.audio.require_mono = toml.audio.require_mono;
    }
  }

  const ov = options.overrides;
  if (ov) {
    if (ov.maxTris !== undefined) config.mesh.max_triangles = ov.maxTris;
    if (ov.maxPivotOffset !== undefined) config.mesh.max_pivot_offset = ov.maxPivotOffset;
    if (ov.checkScale !== undefined) config.mesh.check_non_uniform_scale = ov.checkScale;
    if (ov.allowUniformScale !== undefined) config.mesh.allow_uniform_scale = ov.allowUniformScale;
    if (ov.maxAspectRatio !== undefined) config.mesh.max_aspect_ratio = ov.maxAspectRatio;
    if (ov.lodRequiredAboveTris !== undefined) {
      config.mesh.lod_required_above_tris = ov.lodRequiredAboveTris;
    }
    if (ov.pow2 !== undefined) config.texture.require_power_of_two = ov.pow2;
    if (ov.maxTexVramMb !== undefined) config.texture.max_vram_mb_per_asset = ov.maxTexVramMb;
    if (ov.maxVramMb !== undefined) config.texture.max_total_vram_mb = ov.maxVramMb;
    if (ov.maxSampleRate !== undefined) config.audio.max_sample_rate = ov.maxSampleRate;
    if (ov.maxBitDepth !== undefined) config.audio.max_bit_depth = ov.maxBitDepth;
    if (ov.mono !== undefined) config.audio.require_mono = ov.mono;
  }

  if (config.mesh.max_aspect_ratio !== undefined && config.mesh.max_aspect_ratio < 1) {
    throw new Error('max_aspect_ratio must be at least 1');
  }
  return config;
}

function parseNumberFlag(flag: string, value: string | undefined): number {
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing numeric value for ${flag}`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid numeric value for ${flag}: ${value}`);
  }
  return n;
}

export function parseCliArgs(argv: string[]): ParsedCliArgs {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    return { command: 'help', targetDir: '.', format: 'text', overrides: {} };
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    return { command: 'version', targetDir: '.', format: 'text', overrides: {} };
  }

  let idx = 0;
  if (argv[0] === 'check') {
    idx = 1;
  } else if (!argv[0].startsWith('-')) {
    throw new Error(`Unknown command "${argv[0]}". Expected "check <dir>"`);
  }

  let targetDir: string | undefined;
  let configPath: string | undefined;
  let format: OutputFormat = 'text';
  const overrides: ConfigOverrides = {};

  while (idx < argv.length) {
    const arg = argv[idx];
    switch (arg) {
      case '--max-tris':
        overrides.maxTris = parseNumberFlag(arg, argv[++idx]);
        break;
      case '--max-pivot-offset':
        overrides.maxPivotOffset = parseNumberFlag(arg, argv[++idx]);
        break;
      case '--check-scale':
        overrides.checkScale = true;
        break;
      case '--allow-uniform-scale':
        overrides.allowUniformScale = true;
        break;
      case '--max-aspect-ratio':
        overrides.maxAspectRatio = parseNumberFlag(arg, argv[++idx]);
        break;
      case '--lod-required-above-tris':
        overrides.lodRequiredAboveTris = parseNumberFlag(arg, argv[++idx]);
        break;
      case '--pow2':
        overrides.pow2 = true;
        break;
      case '--no-pow2':
        overrides.pow2 = false;
        break;
      case '--max-tex-vram-mb':
        overrides.maxTexVramMb = parseNumberFlag(arg, argv[++idx]);
        break;
      case '--max-vram-mb':
        overrides.maxVramMb = parseNumberFlag(arg, argv[++idx]);
        break;
      case '--max-sample-rate':
        overrides.maxSampleRate = parseNumberFlag(arg, argv[++idx]);
        break;
      case '--max-bit-depth':
        overrides.maxBitDepth = parseNumberFlag(arg, argv[++idx]);
        break;
      case '--mono':
        overrides.mono = true;
        break;
      case '--no-mono':
        overrides.mono = false;
        break;
      case '--config': {
        const val = argv[++idx];
        if (!val || val.startsWith('--')) throw new Error('Missing path for --config');
        configPath = val;
        break;
      }
      case '--format': {
        const val = argv[++idx];
        if (val !== 'text' && val !== 'json' && val !== 'github') {
          throw new Error(`Invalid --format "${val}". Expected text, json, or github`);
        }
        format = val;
        break;
      }
      default:
        if (arg.startsWith('-')) {
          throw new Error(`Unknown option: ${arg}`);
        }
        if (targetDir !== undefined) {
          throw new Error(`Unexpected extra positional argument: ${arg}`);
        }
        targetDir = arg;
        break;
    }
    idx++;
  }

  return {
    command: 'check',
    targetDir: targetDir ?? '.',
    configPath,
    format,
    overrides,
  };
}
