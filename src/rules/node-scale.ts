import type { Finding, MeshBudget } from '../types.js';

const EPSILON = 1e-4;

interface NodeTransform {
  scale?: [number, number, number];
  matrix?: number[];
}

function scaleOf(node: NodeTransform) {
  if (node.matrix?.length === 16) {
    // glTF matrices are column-major. Ignore translation and measure each basis vector.
    const [a, b, c, , d, e, f, , g, h, i] = node.matrix;
    return {
      lengths: [Math.hypot(a, b, c), Math.hypot(d, e, f), Math.hypot(g, h, i)],
      determinant: a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e),
    };
  }
  const [x, y, z] = node.scale ?? [1, 1, 1];
  return { lengths: [Math.abs(x), Math.abs(y), Math.abs(z)], determinant: x * y * z };
}

export function checkNodeScale(nodes: NodeTransform[], mesh: MeshBudget): Finding[] {
  const findings: Finding[] = [];
  const limit = mesh.max_aspect_ratio ?? 2;
  nodes.forEach((node, index) => {
    const { lengths, determinant } = scaleOf(node);
    const min = Math.min(...lengths);
    const max = Math.max(...lengths);
    const rule = 'mesh/non-uniform-scale';
    if (determinant < 0) {
      findings.push({ rule, severity: 'fail', message: `node ${index} is mirrored (negative determinant)` });
    } else if (min === 0 || max / min > limit) {
      findings.push({
        rule,
        severity: 'fail',
        message: min === 0
          ? `node ${index} has a collapsed axis (undefined scale ratio)`
          : `node ${index} scale ratio ${max / min} exceeds max ${limit}`,
      });
    } else if (lengths.some(n => Math.abs(n - 1) > EPSILON) &&
               !(mesh.allow_uniform_scale && max - min <= EPSILON)) {
      findings.push({ rule, severity: 'warn', message: `node ${index} has non-unit scale (${lengths.join(', ')})` });
    }
  });
  return findings;
}
