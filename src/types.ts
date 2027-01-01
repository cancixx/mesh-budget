export type Severity = 'fail' | 'warn';

export type RuleId =
  | 'mesh/triangle-budget'
  | 'mesh/pivot-offset'
  | 'mesh/non-uniform-scale'
  | 'mesh/missing-lod'
  | 'tex/non-power-of-two'
  | 'tex/vram-budget'
  | 'audio/wav-spec'
  | 'asset/parse-error';

export type OutputFormat = 'text' | 'json' | 'github';

export type AssetKind = 'mesh' | 'texture' | 'audio';

export interface MeshBudget {
  max_triangles: number;
  max_pivot_offset: number;
  check_non_uniform_scale?: boolean;
  allow_uniform_scale?: boolean;
  max_aspect_ratio?: number;
  lod_required_above_tris: number;
}

export interface TextureBudget {
  require_power_of_two: boolean;
  max_vram_mb_per_asset: number;
  max_total_vram_mb: number;
}

export interface AudioBudget {
  max_sample_rate: number;
  max_bit_depth: number;
  require_mono: boolean;
}

export interface BudgetConfig {
  mesh: MeshBudget;
  texture: TextureBudget;
  audio: AudioBudget;
}

export interface Finding {
  rule: RuleId;
  severity: Severity;
  message: string;
}

export interface AssetReport {
  file: string;
  kind: AssetKind;
  status: 'pass' | 'warn' | 'fail';
  findings: Finding[];
  metrics: {
    triangles?: number;
    pivotOffset?: number;
    pivot?: [number, number, number];
    width?: number;
    height?: number;
    vramMb?: number;
    channels?: number;
    sampleRate?: number;
    bitDepth?: number;
    lodMissing?: boolean;
  };
}

export interface ScanSummary {
  totalFiles: number;
  passed: number;
  warned: number;
  failed: number;
  totalVramMb: number;
  exitCode: number;
}

export interface ScanReport {
  version: string;
  target: string;
  config: BudgetConfig;
  assets: AssetReport[];
  globalFindings: Finding[];
  summary: ScanSummary;
}
