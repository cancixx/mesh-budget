#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig, parseCliArgs, VERSION } from './config.js';
import { formatReport } from './format.js';
import { scanDirectory } from './scanner.js';

const HELP_TEXT = `mesh-budget v${VERSION} — engine-agnostic game asset budget linter

Usage:
  mesh-budget check <dir> [options]

Options:
  --config <path>            Path to .mesh-budget.toml (auto-detected if omitted)
  --format <type>            Output format: text | json | github (default: text)
  --max-tris <n>             Max triangles per GLB/GLTF mesh (default: 15000)
  --max-pivot-offset <m>     Max root node translation offset in meters (default: 0.01)
  --check-scale              Check local scale and mirrored transforms on all mesh nodes
  --allow-uniform-scale      Allow uniform scale in scale checks
  --max-aspect-ratio <n>     Maximum ratio between node scale axes (default: 2)
  --lod-required-above-tris <n>  Min triangles to require sibling LODs (default: 5000)
  --pow2 / --no-pow2         Require power-of-two texture dimensions (default: true)
  --max-tex-vram-mb <mb>     Max estimated VRAM MB per texture (default: 4.0)
  --max-vram-mb <mb>         Max total estimated texture VRAM MB (default: 64.0)
  --max-sample-rate <hz>     Max WAV sample rate in Hz (default: 48000)
  --max-bit-depth <bits>     Max WAV bit depth (default: 16)
  --mono / --no-mono         Require mono WAV audio (default: false)
  -v, --version              Print version
  -h, --help                 Show this help message
`;

export function runCli(argv: string[]): { stdout: string; stderr: string; exitCode: number } {
  try {
    const parsed = parseCliArgs(argv);
    if (parsed.command === 'help') {
      return { stdout: HELP_TEXT, stderr: '', exitCode: 0 };
    }
    if (parsed.command === 'version') {
      return { stdout: `mesh-budget ${VERSION}\n`, stderr: '', exitCode: 0 };
    }

    const config = loadConfig({
      targetDir: parsed.targetDir,
      configPath: parsed.configPath,
      overrides: parsed.overrides,
    });
    const report = scanDirectory(parsed.targetDir, config);
    const out = formatReport(report, parsed.format);
    return { stdout: `${out}\n`, stderr: '', exitCode: report.summary.exitCode };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { stdout: '', stderr: `mesh-budget error: ${msg}\n`, exitCode: 2 };
  }
}

function isDirectInvocation(): boolean {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return pathToFileURL(process.argv[1]).href === import.meta.url;
  }
}

if (isDirectInvocation()) {
  const result = runCli(process.argv.slice(2));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.exitCode);
}
