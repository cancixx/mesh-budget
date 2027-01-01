import { basename, dirname, extname } from 'node:path';
import type { AssetReport, BudgetConfig, Finding } from '../types.js';
import { checkNodeScale } from '../rules/node-scale.js';
import { evaluateImageFindings, parseImageBuffer } from './image.js';

const GLB_MAGIC = 0x46546c67; // "glTF" little-endian
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

interface GltfAccessor {
  count?: number;
}

interface GltfPrimitive {
  mode?: number;
  indices?: number;
  attributes?: Record<string, number>;
}

interface GltfMesh {
  name?: string;
  primitives?: GltfPrimitive[];
}

interface GltfNode {
  name?: string;
  children?: number[];
  translation?: [number, number, number];
  matrix?: number[];
  scale?: [number, number, number];
  extensions?: Record<string, unknown>;
}

interface GltfScene {
  nodes?: number[];
}

interface GltfBufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength?: number;
}

interface GltfImage {
  name?: string;
  uri?: string;
  bufferView?: number;
  mimeType?: string;
}

interface GltfDocument {
  scene?: number;
  scenes?: GltfScene[];
  nodes?: GltfNode[];
  meshes?: GltfMesh[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  images?: GltfImage[];
  extensionsUsed?: string[];
  extensions?: Record<string, unknown>;
}

export interface GltfParsed {
  triangles: number;
  worstPivot: [number, number, number];
  worstPivotOffset: number;
  worstPivotNodeName?: string;
  embeddedVramMb: number;
  embeddedImageFindings: Finding[];
  scaleFindings?: Finding[];
  hasMsftLod: boolean;
}

function extractGlbChunks(buf: Buffer): { json: GltfDocument; bin?: Buffer } {
  if (buf.length < 20) {
    throw new Error('GLB file too short');
  }
  const magic = buf.readUInt32LE(0);
  if (magic !== GLB_MAGIC) {
    throw new Error(`Invalid GLB magic: 0x${magic.toString(16)}`);
  }
  const version = buf.readUInt32LE(4);
  if (version !== 2) {
    throw new Error(`Unsupported GLB version: ${version}`);
  }
  const totalLength = buf.readUInt32LE(8);
  if (totalLength > buf.length) {
    throw new Error(`Truncated GLB: header declares ${totalLength} bytes, got ${buf.length}`);
  }

  let jsonDoc: GltfDocument | undefined;
  let binChunk: Buffer | undefined;
  let offset = 12;

  while (offset + 8 <= totalLength) {
    const chunkLen = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd > totalLength) {
      throw new Error('Truncated GLB chunk');
    }

    if (chunkType === CHUNK_JSON && !jsonDoc) {
      const jsonText = buf.toString('utf8', dataStart, dataEnd).replace(/\0+$/, '').trim();
      jsonDoc = JSON.parse(jsonText) as GltfDocument;
    } else if (chunkType === CHUNK_BIN && !binChunk) {
      binChunk = buf.subarray(dataStart, dataEnd);
    }

    offset = dataEnd;
  }

  if (!jsonDoc) {
    throw new Error('GLB missing JSON chunk');
  }
  return { json: jsonDoc, bin: binChunk };
}

function countPrimitiveTriangles(prim: GltfPrimitive, accessors: GltfAccessor[]): number {
  const mode = prim.mode ?? 4; // glTF default is 4 (TRIANGLES)
  let vertexCount = 0;

  if (typeof prim.indices === 'number') {
    vertexCount = accessors[prim.indices]?.count ?? 0;
  } else if (prim.attributes && typeof prim.attributes.POSITION === 'number') {
    vertexCount = accessors[prim.attributes.POSITION]?.count ?? 0;
  }

  if (vertexCount < 3) return 0;
  if (mode === 4) return Math.floor(vertexCount / 3);
  if (mode === 5 || mode === 6) return vertexCount - 2;
  return 0;
}

function getRootNodeIndices(doc: GltfDocument): number[] {
  if (doc.scenes && doc.scenes.length > 0) {
    const sceneIdx = doc.scene ?? 0;
    const scene = doc.scenes[sceneIdx] ?? doc.scenes[0];
    if (scene?.nodes && scene.nodes.length > 0) {
      return scene.nodes;
    }
  }
  const nodes = doc.nodes ?? [];
  if (nodes.length === 0) return [];
  const children = new Set<number>();
  for (const node of nodes) {
    for (const c of node.children ?? []) children.add(c);
  }
  const roots: number[] = [];
  for (let i = 0; i < nodes.length; i++) {
    if (!children.has(i)) roots.push(i);
  }
  return roots;
}

function getNodeTranslation(node: GltfNode): [number, number, number] {
  if (Array.isArray(node.translation) && node.translation.length === 3) {
    return [
      Number(node.translation[0]) || 0,
      Number(node.translation[1]) || 0,
      Number(node.translation[2]) || 0,
    ];
  }
  if (Array.isArray(node.matrix) && node.matrix.length === 16) {
    return [
      Number(node.matrix[12]) || 0,
      Number(node.matrix[13]) || 0,
      Number(node.matrix[14]) || 0,
    ];
  }
  return [0, 0, 0];
}

function decodeDataUriImage(uri: string): Buffer | undefined {
  const match = /^data:image\/(?:png|jpeg|jpg|webp);base64,(.+)$/i.exec(uri);
  if (!match) return undefined;
  return Buffer.from(match[1], 'base64');
}

export function parseGltfBuffer(
  buf: Buffer,
  isGlb: boolean,
  config: BudgetConfig,
): GltfParsed {
  const { json, bin } = isGlb
    ? extractGlbChunks(buf)
    : { json: JSON.parse(buf.toString('utf8')) as GltfDocument, bin: undefined };

  const accessors = json.accessors ?? [];
  let triangles = 0;
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      triangles += countPrimitiveTriangles(prim, accessors);
    }
  }

  let worstPivot: [number, number, number] = [0, 0, 0];
  let worstPivotOffset = 0;
  let worstPivotNodeName: string | undefined;

  const nodes = json.nodes ?? [];
  for (const rootIdx of getRootNodeIndices(json)) {
    const node = nodes[rootIdx];
    if (!node) continue;
    const t = getNodeTranslation(node);
    const dist = Math.hypot(t[0], t[1], t[2]);
    if (dist > worstPivotOffset) {
      worstPivotOffset = dist;
      worstPivot = t;
      worstPivotNodeName = node.name;
    }
  }

  let embeddedVramMb = 0;
  const embeddedImageFindings: Finding[] = [];
  const bufferViews = json.bufferViews ?? [];

  for (let i = 0; i < (json.images ?? []).length; i++) {
    const img = json.images![i];
    let imgBuf: Buffer | undefined;

    if (typeof img.bufferView === 'number' && bin) {
      const bv = bufferViews[img.bufferView];
      if (bv && typeof bv.byteLength === 'number') {
        const start = bv.byteOffset ?? 0;
        const end = start + bv.byteLength;
        if (start >= 0 && end <= bin.length) {
          imgBuf = bin.subarray(start, end);
        }
      }
    } else if (typeof img.uri === 'string' && img.uri.startsWith('data:')) {
      imgBuf = decodeDataUriImage(img.uri);
    }

    if (imgBuf) {
      try {
        const parsedImg = parseImageBuffer(imgBuf);
        const label = img.name ? `embedded texture "${img.name}"` : `embedded texture #${i}`;
        const { findings, vramMb } = evaluateImageFindings(parsedImg, config, label);
        embeddedVramMb += vramMb;
        embeddedImageFindings.push(...findings);
      } catch {
        // Ignore unrecognized embedded image formats (e.g. KTX2/Basis)
      }
    }
  }

  const usesMsftLodExtension =
    Array.isArray(json.extensionsUsed) && json.extensionsUsed.includes('MSFT_lod');
  const hasNodeMsftLod = (json.nodes ?? []).some(
    (node) => node.extensions !== undefined && 'MSFT_lod' in node.extensions,
  );

  return {
    triangles,
    worstPivot,
    worstPivotOffset,
    worstPivotNodeName,
    embeddedVramMb,
    embeddedImageFindings,
    ...(config.mesh.check_non_uniform_scale ? { scaleFindings: checkNodeScale(nodes, config.mesh) } : {}),
    hasMsftLod: usesMsftLodExtension || hasNodeMsftLod,
  };
}

function isLodLevelFile(fileName: string): boolean {
  const stem = fileName.replace(/\.[^.]*$/, '');
  return /_lod[123]$/i.test(stem);
}

function lod1SiblingName(fileName: string): string {
  const stem = fileName.replace(/\.[^.]*$/, '');
  return `${stem}_lod1`;
}

function hasLod1Sibling(currentFileName: string, siblingNames: string[]): boolean {
  const wanted = lod1SiblingName(currentFileName).toLowerCase();
  return siblingNames.some((name) => {
    const stem = basename(name).replace(/\.[^.]*$/, '');
    return stem.toLowerCase() === wanted;
  });
}

export function lintGltfBuffer(
  relPath: string,
  buf: Buffer,
  isGlb: boolean,
  config: BudgetConfig,
  siblingFileNames: string[] = [],
): AssetReport {
  try {
    const parsed = parseGltfBuffer(buf, isGlb, config);
    const findings: Finding[] = [];
    const fileName = basename(relPath);
    const selfIsLod = isLodLevelFile(fileName);

    if (parsed.triangles > config.mesh.max_triangles) {
      findings.push({
        rule: 'mesh/triangle-budget',
        severity: 'fail',
        message: `${parsed.triangles.toLocaleString('en-US')} tris exceeds max ${config.mesh.max_triangles.toLocaleString('en-US')}`,
      });
    }

    if (parsed.worstPivotOffset > config.mesh.max_pivot_offset) {
      const [x, y, z] = parsed.worstPivot;
      findings.push({
        rule: 'mesh/pivot-offset',
        severity: 'fail',
        message: `root node offset (${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}) exceeds max ${config.mesh.max_pivot_offset}m`,
      });
    }

    if (parsed.scaleFindings) findings.push(...parsed.scaleFindings);

    if (
      !selfIsLod &&
      parsed.triangles > config.mesh.lod_required_above_tris &&
      !hasLod1Sibling(fileName, siblingFileNames) &&
      !parsed.hasMsftLod
    ) {
      findings.push({
        rule: 'mesh/missing-lod',
        severity: 'fail',
        message: `${parsed.triangles.toLocaleString('en-US')} tris has no LOD1 sibling or MSFT_lod node`,
      });
    }
    findings.push(...parsed.embeddedImageFindings);

    return {
      file: relPath,
      kind: 'mesh',
      status: findings.some((f) => f.severity === 'fail')
        ? 'fail'
        : findings.length > 0
          ? 'warn'
          : 'pass',
      findings,
      metrics: {
        triangles: parsed.triangles,
        pivotOffset: Number(parsed.worstPivotOffset.toFixed(4)),
        pivot: parsed.worstPivot,
        ...(parsed.embeddedVramMb > 0 ? { vramMb: Number(parsed.embeddedVramMb.toFixed(4)) } : {}),
        ...(!selfIsLod && parsed.triangles > config.mesh.lod_required_above_tris
          ? { lodMissing: !hasLod1Sibling(fileName, siblingFileNames) && !parsed.hasMsftLod }
          : {}),
      },
    };
  } catch (err) {
    return {
      file: relPath,
      kind: 'mesh',
      status: 'fail',
      findings: [
        {
          rule: 'asset/parse-error',
          severity: 'fail',
          message: err instanceof Error ? err.message : String(err),
        },
      ],
      metrics: {},
    };
  }
}
