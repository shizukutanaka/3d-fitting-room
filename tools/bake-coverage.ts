import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Mesh } from 'three';
import { coveredByGarments, keepGarmentsOutside, openEdgeBits } from '../src/avatar';
import { fnv1a32 } from '../src/genetics';
import { parseGlb } from '../src/glb';

function pack(layer: Map<string, Uint8Array>) {
  const flags: Record<string, string> = {};
  const count = layer.values().next().value?.length;
  if (!count) throw new Error('Missing garment coverage');
  for (const [id, mask] of layer) {
    if (mask.length !== count) throw new Error('Inconsistent coverage for ' + id);
    const bits = Buffer.alloc(Math.ceil(count / 8));
    for (let i = 0; i < count; i++) bits[i >> 3] |= mask[i] << (i & 7);
    flags[id] = bits.toString('base64');
  }
  return { count, flags };
}

/** Only scene and primitive extras change. Retain the original BIN chunk
 * so the browser can fit garments and recompute missing masks. */
export async function bakeCoverage(source: Buffer): Promise<Buffer> {
  const glb = parseGlb(source);
  if (!glb) throw new Error('Invalid mannequin GLB');
  const { scene, parser } = await new GLTFLoader().parseAsync(new Uint8Array(source).buffer, '');
  const fitted = keepGarmentsOutside(scene);
  const meshes = glb.json.meshes as { primitives: { extras?: Record<string, unknown> }[] }[];
  scene.traverse((o) => {
    if (!(o instanceof Mesh) || !o.geometry.index) return;
    const name = o.name.startsWith('G_') ? o.name : o.parent?.name;
    if (!name?.startsWith('G_') || !fitted.has(name.slice(2))) return;
    const ref = parser.associations.get(o) as { meshes?: number; primitives?: number } | undefined;
    if (ref?.meshes === undefined || ref.primitives === undefined) return;
    const primitive = meshes[ref.meshes].primitives[ref.primitives];
    const bits = Buffer.from(openEdgeBits(o.geometry)).toString('base64');
    primitive.extras ??= {};
    primitive.extras.openEdgesV1 = { count: o.geometry.index.count, bits, checksum: fnv1a32(bits) };
  });
  const cover = coveredByGarments(scene);
  const masks = { body: pack(cover.body), base: pack(cover.base) };
  const scenes = glb.json.scenes as { extras?: Record<string, unknown> }[];
  const target = scenes[Number(glb.json.scene ?? 0)];
  target.extras ??= {};
  target.extras.garmentCoverageV1 = { masks, checksum: fnv1a32(JSON.stringify(masks)) };

  const json = Buffer.from(JSON.stringify(glb.json));
  const padding = Buffer.alloc((4 - json.length % 4) % 4, 0x20);
  const bin = source.subarray(20 + source.readUInt32LE(12));
  const output = Buffer.concat([source.subarray(0, 20), json, padding, bin]);
  output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(json.length + padding.length, 12);
  return output;
}
