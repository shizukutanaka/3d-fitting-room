// The fitting mannequin.
//
// The figure is no longer assembled from primitives. It is a sculpted
// CC0 base mesh (Blender Studio "Human Base Meshes", see
// tools/avatar-pipeline/) retopologised to ~12k triangles with a 1K
// normal and AO bake, a 22-bone humanoid skeleton, and a wardrobe of
// garments cut from the body surface in the same pipeline, skinned to
// the same skeleton. Garments therefore follow every pose and every
// Body Scale Calibration change without clipping.
//
// Style: a boutique display mannequin (sculpted face, satin finish)
// given enough cues to read as a person at first glance: procedural
// hair, warm sclerae, irises and brows layered rigidly onto the head.
// The body remains the jig that holds the clothes; the clothes are
// what the user came to see.
//
// LEGAL-ETHICS.md: adult proportions only, no gender label (figures
// are "A"/"B"), chest and groin detail smoothed away in the bake, and
// the opaque base layer (G_base) is always visible (J-04 / J-10).

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  describeLength,
  landmarks,
  mapSourceHeight,
  solveBoneScales,
  type BoneScales,
  type LegRatio,
  type LengthLabel,
  type SourceJoints,
} from './bodyscale';
import { skinColorForTone, type CharacterParams, type HairStyleId } from './character';
import { GARMENT_NORMAL_SIZE, garmentNormalData, type ClothInput } from './clothNormals';
import { fnv1a32 } from './genetics';
import { mergeParts } from './mergeParts';
import {
  FIT_PART_COUNT,
  applyFitField,
  computePartOffsets,
  fitPartForBone,
  fitPartIndex,
  type GarmentFitField,
} from './fitoffset';
import {
  createNeuralCorrectiveRuntime,
  NEURAL_CORRECTIVE_GARMENTS,
  type NeuralCorrectiveRuntime,
  type NeuralFieldCache,
} from './neuralcorrective';
import { isDress, type AccessoryId, type BottomStyle, type OuterStyle, type PoseId, type ShoeStyle, type TopStyle } from './outfit';
import {
  buildSpringBoneSpec,
  createSpringBoneRuntime,
  isFlowingHemGarment,
  reweightHemVertices,
  type FlowingHemBounds,
  type SpringBoneRuntime,
  type Vec3Tuple,
} from './springbone';
import { fabricTextures, garmentNormalTexture, hairTextures, irisTexture, leatherTextures, neutralMap, ribbedBump, roughnessVariationTexture } from './textures';

export type FigureId = 'a' | 'b';
export const FIGURES: readonly FigureId[] = ['a', 'b'];

/** Inseam height of each source mesh as a fraction of its stature
 *  (measured in tools/avatar-pipeline/build_body.py). */
const CROTCH_FRAC: Record<FigureId, number> = { a: 0.467, b: 0.463 };

/** Hem height of each garment on the source mannequin, as a fraction
 *  of stature (tools/avatar-pipeline/garments.py). */
export const GARMENT_HEM: Record<TopStyle | OuterStyle | BottomStyle, number> = {
  tee: 0.535,
  blouse: 0.545,
  hoodie: 0.505,
  dress: 0.33,
  dressLong: 0.1,
  jacket: 0.5,
  cardigan: 0.475,
  coat: 0.26,
  pants: 0.06,
  shorts: 0.36,
  skirt: 0.36,
  skirtLong: 0.1,
  none: 0,
};

export interface WornGarments {
  top: TopStyle;
  topColor: string;
  outer: OuterStyle;
  outerColor: string;
  bottom: BottomStyle;
  bottomColor: string;
  shoes: ShoeStyle;
  shoeColor: string;
  accessory: AccessoryId;
}

export interface GarmentLength {
  slot: 'top' | 'outer' | 'bottom';
  style: TopStyle | OuterStyle | BottomStyle;
  label: LengthLabel;
}

export interface AccessoryFit {
  /** Front-most z of the posed body and visible garments near (x, y), in avatar space. */
  frontZ(x: number, y: number): number;
  /** Avatar-space point to the neck / bag anchor's local space. */
  toNeck(v: THREE.Vector3): THREE.Vector3;
  toBag(v: THREE.Vector3): THREE.Vector3;
  /** The neck cross-section where a scarf wraps. */
  neck: { y: number; z: number; rx: number; rz: number };
  /** Neck bone, hips bone, and shoulder-top height in avatar space. */
  neckY: number;
  hipsY: number;
  shoulderTopY: number;
}

export interface AvatarRig {
  root: THREE.Group;
  /** Head pivot (rides the head bone): the focus target for the
   *  face close-up and the parent of hat / glasses anchors. */
  head: THREE.Group;
  hatAnchor: THREE.Group;
  glassesAnchor: THREE.Group;
  neckAnchor: THREE.Group;
  bagAnchor: THREE.Group;
  /** Kept for API compatibility; garments are skinned meshes now,
   *  so nothing is built under these anchors. */
  torsoAnchor: THREE.Group;
  bottomAnchor: THREE.Group;
  shoesAnchor: THREE.Group;
  /** The current top's material (recolored by the outfit). */
  topMaterial: THREE.MeshPhysicalMaterial;
  /** Posed body and worn-garment surface, for draping the
   *  neck / bag accessories; null until the figure has loaded. */
  fit(): AccessoryFit | null;
  /** Called after the figure (re)loads or is recalibrated, so fitted accessories can be rebuilt. */
  onMount?: () => void;
  /** Resolves when the current figure's mesh has loaded. */
  ready: Promise<void>;
  figure(): FigureId;
  applyPose(pose: PoseId): void;
  setCharacter(next: CharacterParams): void;
  /** Switch figure A/B and the calibration leg ratio. */
  setBody(figure: FigureId, legRatio: LegRatio): Promise<void>;
  /** Apply the displayed character and clothes together. Returns whether
   *  the draped accessory needs replacing or refitting. */
  setGarments(worn: WornGarments, nextCharacter?: CharacterParams): boolean;
  /** Hem lengths of the worn garments relative to body landmarks. */
  garmentLengths(): GarmentLength[];
  /** Verification: while on, the figure is drawn flat black except
   *  the triangles under worn garments — the body's in magenta (they
   *  are left out in normal drawing) and the base layer's in cyan
   *  (they are drawn) — so a pixel count says how much pokes through. */
  probeLeaks(on: boolean): void;
  /** How many body triangles are currently left out as covered. */
  maskedTriangles(): number;
  /** Current Verlet spring-bone state (active segments and max deflection). */
  springState(): { segments: number; maxDeflectionRad: number };
  /** Pass the containing scene to prepare its world matrices for rendering
   *  in the same traversal that prepares the hem simulation. */
  tick(timeSec: number, gazeTarget?: THREE.Vector3, worldRoot?: THREE.Object3D): void;
}

// ---------- materials ----------

interface FabricSpec {
  roughness: number;
  sheen: number;
  sheenRoughness: number;
  repeat: number;
  bump: number;
  kind?: 'knit' | 'leather';
  clearcoat?: number;
  /** Strength of the wrinkle and hem normal map (normalScale);
   *  absent = the item has none (footwear). */
  crease?: number;
}

const FABRIC: Record<string, FabricSpec> = {
  tee: { roughness: 0.88, sheen: 0.35, sheenRoughness: 0.8, repeat: 14, bump: 0.25, crease: 0.8 },
  hoodie: { roughness: 0.95, sheen: 0.65, sheenRoughness: 0.9, repeat: 10, bump: 0.35, crease: 0.9 },
  blouse: { roughness: 0.42, sheen: 0.45, sheenRoughness: 0.35, repeat: 18, bump: 0.12, crease: 1.0 },
  dress: { roughness: 0.62, sheen: 0.4, sheenRoughness: 0.5, repeat: 16, bump: 0.15, crease: 0.9 },
  dressLong: { roughness: 0.55, sheen: 0.45, sheenRoughness: 0.45, repeat: 16, bump: 0.15, crease: 0.9 },
  jacket: { roughness: 0.78, sheen: 0.45, sheenRoughness: 0.7, repeat: 12, bump: 0.3, crease: 0.6 },
  coat: { roughness: 0.86, sheen: 0.6, sheenRoughness: 0.8, repeat: 10, bump: 0.35, crease: 0.6 },
  cardigan: { roughness: 0.96, sheen: 0.7, sheenRoughness: 0.9, repeat: 1, bump: 0.6, kind: 'knit', crease: 0.8 },
  pants: { roughness: 0.84, sheen: 0.25, sheenRoughness: 0.8, repeat: 14, bump: 0.35, crease: 0.8 },
  shorts: { roughness: 0.84, sheen: 0.25, sheenRoughness: 0.8, repeat: 14, bump: 0.35, crease: 0.7 },
  skirt: { roughness: 0.7, sheen: 0.4, sheenRoughness: 0.6, repeat: 6, bump: 0.2, crease: 0.8 },
  skirtLong: { roughness: 0.6, sheen: 0.45, sheenRoughness: 0.5, repeat: 6, bump: 0.15, crease: 0.9 },
  shoesLow: { roughness: 0.42, sheen: 0, sheenRoughness: 0.5, repeat: 4, bump: 0.25, kind: 'leather', clearcoat: 0.35 },
  sneakers: { roughness: 0.7, sheen: 0.2, sheenRoughness: 0.7, repeat: 8, bump: 0.3 },
  boots: { roughness: 0.4, sheen: 0, sheenRoughness: 0.5, repeat: 4, bump: 0.3, kind: 'leather', clearcoat: 0.4 },
};

const texCache = new Map<string, { map?: THREE.Texture; bump: THREE.Texture }>();
function fabricMaps(spec: FabricSpec): { map?: THREE.Texture; bump: THREE.Texture } {
  const key = `${spec.kind ?? 'woven'}:${spec.repeat}`;
  let t = texCache.get(key);
  if (!t) {
    if (spec.kind === 'knit') t = { bump: ribbedBump([22, 16]) };
    else if (spec.kind === 'leather') t = leatherTextures();
    else t = fabricTextures([spec.repeat, spec.repeat]);
    for (const tex of [t.map, t.bump]) {
      if (!tex) continue;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.flipY = false;
    }
    texCache.set(key, t);
  }
  return t;
}

// Weld by position once per vertex, not twice per triangle edge.
function weldedIndices(pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Uint32Array {
  const weld = new Uint32Array(pos.count);
  const first = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * 1e5)},${Math.round(pos.getY(i) * 1e5)},${Math.round(pos.getZ(i) * 1e5)}`;
    weld[i] = first.get(key) ?? i;
    if (weld[i] === i) first.set(key, i);
  }
  return weld;
}

/** Bit i marks the edge starting at index offset i in its triangle.
 *  Weld by position so UV and normal seams do not count as openings. */
export function openEdgeBits(geometry: THREE.BufferGeometry): Uint8Array {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  if (!index) return new Uint8Array();
  const weld = weldedIndices(pos);
  const edges = new Map<number, number>();
  for (let t = 0; t < index.count; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = index.getX(t + k);
      const b = index.getX(t + ((k + 1) % 3));
      const wa = weld[a];
      const wb = weld[b];
      if (wa === wb) continue;
      const key = Math.min(wa, wb) * pos.count + Math.max(wa, wb);
      edges.set(key, edges.has(key) ? -1 : t + k);
    }
  }
  const bits = new Uint8Array(Math.ceil(index.count / 8));
  for (const i of edges.values()) if (i >= 0) bits[i >> 3] |= 1 << (i & 7);
  return bits;
}

function bakedOpenEdges(geometry: THREE.BufferGeometry, count: number): Uint8Array | null {
  const data = geometry.userData.openEdgesV1;
  if (data?.count !== count || typeof data.bits !== 'string' || fnv1a32(data.bits) !== data.checksum) return null;
  try {
    const bytes = atob(data.bits);
    if (bytes.length !== Math.ceil(count / 8)) return null;
    const bits = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) bits[i] = bytes.charCodeAt(i);
    return bits;
  } catch {
    return null;
  }
}

/** A garment's open edges (hems, cuffs, neckline, front opening) in
 *  UV space, four numbers per edge. Use the original triangle's UVs. */
export function openEdgeUvs(geometry: THREE.BufferGeometry, baked?: Uint8Array): number[] {
  const uv = geometry.getAttribute('uv');
  const index = geometry.getIndex();
  if (!uv || !index) return [];
  const bits = baked ?? bakedOpenEdges(geometry, index.count) ?? openEdgeBits(geometry);
  const out: number[] = [];
  for (let i = 0; i < index.count; i++) {
    if (!(bits[i >> 3] & (1 << (i & 7)))) continue;
    const a = index.getX(i);
    const b = index.getX(i % 3 === 2 ? i - 2 : i + 1);
    out.push(uv.getX(a), uv.getY(a), uv.getX(b), uv.getY(b));
  }
  return out;
}

// Rigs and exports share one texture per source geometry.
const creaseCache = new WeakMap<THREE.BufferGeometry, THREE.Texture>();

function creaseInput(id: string, geometry: THREE.BufferGeometry, baked?: Uint8Array) {
  let seed = 7;
  for (let i = 0; i < id.length; i++) seed = (seed * 31 + id.charCodeAt(i)) >>> 0;
  // A garment whose UVs span more than one tile (long skirts, the
  // open-front shells) is squeezed into one, so a hem cannot wrap
  // round and show up across the middle of the cloth.
  const uv = geometry.getAttribute('uv');
  const box = new THREE.Box2();
  const point = new THREE.Vector2();
  for (let i = 0; i < uv.count; i++) box.expandByPoint(point.set(uv.getX(i), uv.getY(i)));
  const repeat = new THREE.Vector2(1 / Math.max(1, box.max.x - box.min.x), 1 / Math.max(1, box.max.y - box.min.y));
  const offset = new THREE.Vector2(repeat.x < 1 ? -box.min.x * repeat.x : 0, repeat.y < 1 ? -box.min.y * repeat.y : 0);
  const edges = openEdgeUvs(geometry, baked).map((x, i) => (i % 2 === 0 ? x * repeat.x + offset.x : x * repeat.y + offset.y));
  return { geometry, repeat, offset, edges, seed };
}

function cacheCrease({ geometry, repeat, offset }: ReturnType<typeof creaseInput>, data: Uint8Array<ArrayBuffer>) {
  const tex = garmentNormalTexture(data);
  tex.repeat.copy(repeat);
  tex.offset.copy(offset);
  creaseCache.set(geometry, tex);
  return tex;
}

function creaseNormalMap(id: string, geometry: THREE.BufferGeometry): THREE.Texture {
  const cached = creaseCache.get(geometry);
  if (cached) return cached;
  const input = creaseInput(id, geometry);
  return cacheCrease(input, garmentNormalData(input.edges, input.seed));
}

/** Baked edge indices already describe the fitted mesh. UVs don't change
 *  during fitting, so only these maps can be computed before it finishes. */
async function prepareCreases(scene: THREE.Object3D, worker: Worker, started: () => void): Promise<void> {
  const inputs: ReturnType<typeof creaseInput>[] = [];
  scene.traverse((o) => {
    if (!(o instanceof THREE.SkinnedMesh)) return;
    const name = o.name.startsWith('G_') ? o.name : o.parent?.name;
    if (!name?.startsWith('G_') || !FABRIC[name.slice(2)]?.crease) return;
    const geometry = o.geometry;
    const bits = geometry.index && bakedOpenEdges(geometry, geometry.index.count);
    if (bits) inputs.push(creaseInput(name.slice(2), geometry, bits));
  });
  if (!inputs.length) return;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const maps = await new Promise<Uint8Array<ArrayBuffer>[] | null>((resolve) => {
      timeout = setTimeout(() => resolve(null), 250);
      worker.onerror = worker.onmessageerror = (event: Event) => {
        event.preventDefault();
        resolve(null);
      };
      worker.onmessage = ({ data }) => data === 'started' ? started() : resolve(data);
      worker.postMessage(inputs.map(({ edges, seed }): ClothInput => ({ edges, seed })));
    });
    if (!Array.isArray(maps) || maps.length !== inputs.length) return;
    for (const [i, map] of maps.entries()) {
      if (map instanceof Uint8Array && map.length === GARMENT_NORMAL_SIZE ** 2 * 4) cacheCrease(inputs[i], map);
    }
  } catch {
    // A blocked worker or failed transfer leaves the synchronous path intact.
  } finally {
    clearTimeout(timeout);
  }
}

/** three.js reads either a normal map or a bump map, never both.
 *  Garments need both: the weave stays on the tiled bump map and the
 *  wrinkles and hems come from the normal map, so the bump is applied
 *  on top of the mapped normal. Throws if the chunk changed shape. */
const BUMP_BRANCH = '#elif defined( USE_BUMPMAP )';
export function creaseNormalChunk(): string {
  const chunk = THREE.ShaderChunk.normal_fragment_maps;
  if (chunk.split(BUMP_BRANCH).length !== 2) throw new Error('crease normals: bump branch not found');
  return chunk.replace(BUMP_BRANCH, '#endif\n#if defined( USE_BUMPMAP )');
}

function garmentMaterial(name: string, geometry?: THREE.BufferGeometry): THREE.MeshPhysicalMaterial {
  const spec = FABRIC[name] ?? FABRIC.tee;
  const maps = fabricMaps(spec);
  const mat = garmentMaterialBase(name, spec, maps);
  if (spec.crease && geometry) {
    mat.normalMap = creaseNormalMap(name, geometry);
    mat.normalScale.setScalar(spec.crease);
    const chunk = creaseNormalChunk();
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', chunk);
    };
    mat.customProgramCacheKey = () => 'crease-normals';
  }
  return mat;
}

function garmentMaterialBase(
  name: string,
  spec: FabricSpec,
  maps: { map?: THREE.Texture; bump: THREE.Texture },
): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    name,
    color: '#ffffff',
    map: maps.map ?? neutralMap,
    bumpMap: maps.bump,
    bumpScale: spec.bump,
    roughness: spec.roughness,
    metalness: 0,
    sheen: spec.sheen,
    sheenRoughness: spec.sheenRoughness,
    sheenColor: new THREE.Color('#ffffff'),
    roughnessMap: clothRoughness(),
    clearcoat: spec.clearcoat ?? 0,
    clearcoatRoughness: 0.5,
    envMapIntensity: 0.55,
    side: THREE.DoubleSide,
  });
}

// Shared roughness-variation maps (never disposed with a rig, like
// the fabric texture cache above). Cloth gets soft, large patches of
// wear and handling; the mannequin a finer satin mottling.
let clothRoughnessTex: THREE.Texture | null = null;
function clothRoughness(): THREE.Texture {
  if (!clothRoughnessTex) {
    clothRoughnessTex = roughnessVariationTexture(23, 0.8);
    clothRoughnessTex.repeat.set(2, 2);
  }
  return clothRoughnessTex;
}
let satinRoughnessTex: THREE.Texture | null = null;
function satinRoughness(): THREE.Texture {
  if (!satinRoughnessTex) {
    satinRoughnessTex = roughnessVariationTexture(41, 0.7);
    satinRoughnessTex.repeat.set(3, 3);
  }
  return satinRoughnessTex;
}

/** Satin mannequin finish. A slightly darker, warmer value than a
 *  paper white so the sculpted form keeps its shading under ACES. */
const MANNEQUIN_BASE = new THREE.Color('#bfb09e');
/** Roughness multiplier in crevices (baked AO = 0) and on exposed,
 *  handled surfaces (AO = 1): recesses stay dull, cheekbones,
 *  shoulders and knees take a soft polish. */
export const SATIN_CAVITY_ROUGHNESS = 1.45;
export const SATIN_RIDGE_ROUGHNESS = 0.85;
const ROUGHNESS_LINE = '#include <roughnessmap_fragment>';

/** The roughness chunk followed by the AO-driven satin term. Reads
 *  the baked AO map, so it needs no texture of its own. */
export function satinRoughnessChunk(): string {
  const chunk = THREE.ShaderChunk.roughnessmap_fragment;
  if (!chunk.includes('roughnessFactor')) throw new Error('satin roughness: roughnessFactor not found');
  return `${chunk}
#ifdef USE_AOMAP
	roughnessFactor = clamp( roughnessFactor * mix( ${SATIN_CAVITY_ROUGHNESS.toFixed(3)}, ${SATIN_RIDGE_ROUGHNESS.toFixed(3)}, texture2D( aoMap, vAoMapUv ).r ), 0.0, 1.0 );
#endif`;
}

/** Add the satin roughness term on top of whatever the material
 *  already patches (the skin wrap). Same program key: only the body
 *  material carries both. */
export function applySatinRoughness(material: THREE.MeshPhysicalMaterial): void {
  const prev = material.onBeforeCompile;
  const chunk = satinRoughnessChunk();
  material.onBeforeCompile = (shader, renderer) => {
    prev.call(material, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(ROUGHNESS_LINE, chunk);
  };
}

/** Warm, lacquered sclerae. The GLB already carries sculpted eyeball
 *  geometry; coloring it differently from the satin skin is what keeps
 *  the face from reading as a blank mould. Iris detail is layered on
 *  by the procedural face overlay below. */
function eyeMaterial(): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    name: 'eye',
    color: '#f0e8dc',
    roughness: 0.18,
    metalness: 0,
    clearcoat: 0.8,
    clearcoatRoughness: 0.08,
    envMapIntensity: 0.9,
  });
}

// ---- hair material design rule (backlog #17) ----
// All hair materials MUST render as alpha-tested cutout (`alphaTest`,
// glTF `alphaMode: "MASK"`), NEVER transparent alpha blending
// (`transparent: true` / glTF `"BLEND"`). Layered hair cards with
// alpha blending cause severe overdraw and sort-order artefacts on
// mobile/standalone XR GPUs (Quest). Always construct hair materials
// through `createHairMaterial` or normalize imported ones through
// `applyHairCutoutRule`.
export const HAIR_ALPHA_TEST = 0.5;

/** Enforce cutout (alphaTest) rendering on a hair material: disables
 *  alpha blending, writes depth, and sets the standard alphaTest
 *  cutoff so overlapping hair layers avoid transparency overdraw. */
export function applyHairCutoutRule<T extends THREE.Material>(material: T): T {
  material.transparent = false;
  material.alphaTest = HAIR_ALPHA_TEST;
  material.depthWrite = true;
  material.side = THREE.DoubleSide;
  material.needsUpdate = true;
  return material;
}

/** Build a standard cutout hair material following the alphaTest
 *  design rule (no transparent blending). */
export function createHairMaterial(
  color: THREE.ColorRepresentation,
  maps?: { map?: THREE.Texture | null; bump?: THREE.Texture | null; alphaMap?: THREE.Texture | null },
): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    name: 'hair',
    color,
    map: maps?.map ?? null,
    bumpMap: maps?.bump ?? null,
    bumpScale: maps?.bump ? 0.015 : 0,
    alphaMap: maps?.alphaMap ?? null,
    roughness: 0.55,
    metalness: 0,
    sheen: 0.35,
    sheenRoughness: 0.5,
    sheenColor: new THREE.Color('#ffffff'),
    envMapIntensity: 0.55,
  });
  return applyHairCutoutRule(mat);
}

function isHairMesh(obj: THREE.Object3D, matName: string): boolean {
  return obj.name.startsWith('H_') || !!obj.parent?.name.startsWith('H_') || /hair/i.test(matName);
}

// ---------- procedural face finish ----------
// The production GLB is deliberately bald and monochrome. These rigid,
// head-mounted overlays supply the few high-signal cues the baked mesh
// lacks — hair, irises and brows — without touching its skinned body or
// adding another asset download. Distances are head-anchor metres; the
// anchor keeps world-aligned axes at rest (attachAnchors).

function faceMesh(
  geo: THREE.BufferGeometry,
  material: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
): THREE.Mesh {
  const m = new THREE.Mesh(geo, material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

interface HairCapProfile {
  front: number;
  side: number;
  back: number;
}

const HAIR_CAP_PROFILE: Record<HairStyleId, HairCapProfile> = {
  bob: { front: 1.36, side: 0.42, back: 0.84 },
  long: { front: 1.36, side: 0.42, back: 0.9 },
  short: { front: 1.3, side: 0.34, back: 0.58 },
  ponytail: { front: 1.36, side: 0.4, back: 0.76 },
  bun: { front: 1.36, side: 0.4, back: 0.76 },
};

/** Scalp shell with a face opening. theta runs from the crown downward;
 *  its lower limit depends on azimuth, so the hairline is high at the
 *  forehead, lower at the temples, and lowest at the nape. */
export function scalpCapGeometry(profile: HairCapProfile): THREE.BufferGeometry {
  const rows = 28;
  const cols = 56;
  const rx = 0.096;
  const ry = 0.105;
  const rz = 0.098;
  const cy = 0.108;
  // The sculpted cranium is asymmetric front-to-back: its forehead is
  // much farther forward than a centered ellipsoid, while the nape is
  // not correspondingly farther back. This center keeps the shell on
  // the skin at the hairline instead of sinking into the forehead.
  const cz = -0.014;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let r = 0; r <= rows; r++) {
    const v = r / rows;
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      const phi = u * Math.PI * 2;
      const sp = Math.sin(phi);
      const cp = Math.cos(phi);
      const side = sp * sp;
      const back = Math.max(0, -cp);
      let thetaMax = profile.front + profile.side * side + profile.back * back;
      thetaMax += 0.035 * Math.cos(phi * 2) + 0.018 * Math.sin(phi * 3 + 0.4) * (0.25 + 0.75 * side);
      const theta = 0.025 + v * (thetaMax - 0.025);
      const micro = 1 + 0.005 * Math.sin(phi * 19 + v * 11) + 0.003 * Math.sin(phi * 7 - v * 17);
      positions.push(
        rx * Math.sin(theta) * sp * micro,
        cy + ry * Math.cos(theta) * micro,
        cz + rz * Math.sin(theta) * cp * micro,
      );
      uvs.push(u, v);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d = (r + 1) * (cols + 1) + c;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function addHairMass(group: THREE.Group, style: HairStyleId, material: THREE.Material): void {
  if (style === 'bob') {
    const back = faceMesh(new THREE.SphereGeometry(1, 32, 20), material, 0, 0.004, -0.054);
    back.scale.set(0.073, 0.074, 0.038);
    group.add(back);
    for (const side of [-1, 1]) {
      const lock = faceMesh(new THREE.SphereGeometry(1, 20, 14), material, side * 0.067, 0.012, 0.019);
      lock.scale.set(0.022, 0.064, 0.012);
      lock.rotation.z = -side * 0.055;
      group.add(lock);
    }
  } else if (style === 'long') {
    const back = faceMesh(new THREE.CapsuleGeometry(0.052, 0.25, 7, 20), material, 0, -0.09, -0.064);
    back.scale.x = 1.32;
    back.scale.z = 0.62;
    group.add(back);
    for (const side of [-1, 1]) {
      const lock = faceMesh(new THREE.CapsuleGeometry(0.015, 0.15, 5, 14), material, side * 0.073, -0.052, 0.006);
      lock.scale.z = 0.75;
      lock.rotation.z = -side * 0.035;
      group.add(lock);
    }
  } else if (style === 'short') {
    const nape = faceMesh(new THREE.SphereGeometry(1, 24, 16), material, 0, 0.045, -0.061);
    nape.scale.set(0.068, 0.05, 0.032);
    group.add(nape);
  } else if (style === 'ponytail') {
    const base = faceMesh(new THREE.SphereGeometry(0.025, 16, 12), material, 0, 0.151, -0.072);
    base.scale.z = 0.8;
    const band = faceMesh(new THREE.TorusGeometry(0.021, 0.0045, 8, 20), material, 0, 0.15, -0.076);
    band.rotation.x = 1.12;
    const tail = faceMesh(new THREE.CapsuleGeometry(0.021, 0.17, 6, 16), material, 0, 0.045, -0.09);
    tail.rotation.x = -0.22;
    tail.scale.z = 0.78;
    group.add(base, band, tail);
  } else if (style === 'bun') {
    const bun = faceMesh(new THREE.SphereGeometry(0.034, 20, 14), material, 0, 0.165, -0.068);
    bun.scale.z = 0.82;
    const wrap = faceMesh(new THREE.TorusGeometry(0.03, 0.004, 8, 22), material, 0, 0.16, -0.07);
    wrap.rotation.x = 1.2;
    group.add(bun, wrap);
  }
}

/** Tapered bang ribbons. They overlap at the root but end at slightly
 *  different heights, avoiding the solid headband edge a single fringe
 *  sheet produces. */
function bangsGeometry(): THREE.BufferGeometry {
  const rows = 5;
  const locks = 7;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let base = 0;
  for (let lock = 0; lock < locks; lock++) {
    const lu = lock / (locks - 1) * 2 - 1;
    const center = lu * 0.061;
    const width = 0.017 - Math.abs(lu) * 0.003;
    const drop = 0.018 + 0.011 * Math.pow(Math.abs(lu), 0.8) + 0.002 * Math.sin(lock * 2.1);
    for (let r = 0; r <= rows; r++) {
      const v = r / rows;
      const taper = 1 - v * 0.58;
      const sway = lu * 0.004 * v;
      const y = 0.151 - v * drop + 0.002 * lu * lu;
      const z = 0.0715 + 0.006 * (1 - lu * lu) - 0.0015 * v;
      positions.push(
        center + sway - width * taper, y, z,
        center + sway + width * taper, y, z,
      );
      uvs.push(lock / locks, v, (lock + 1) / locks, v);
    }
    for (let r = 0; r < rows; r++) {
      const a = base + r * 2;
      indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    base += (rows + 1) * 2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildHairOverlay(style: HairStyleId, material: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  group.name = `hair-${style}`;
  const cap = faceMesh(scalpCapGeometry(HAIR_CAP_PROFILE[style]), material);
  cap.castShadow = true;
  const bangs = faceMesh(bangsGeometry(), material);
  bangs.castShadow = false;
  group.add(cap, bangs);
  addHairMass(group, style, material);
  group.add(browMesh(-1, material), browMesh(1, material));
  const parts: THREE.Mesh[] = [];
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) parts.push(obj);
  });
  if (parts.length > 1) {
    const merged = mergeParts(parts, group, material);
    merged.name = `hair-${style}-merged`;
    merged.castShadow = true;
    merged.receiveShadow = true;
    for (const part of parts) part.removeFromParent();
    group.add(merged);
  }
  return group;
}

function disposeTreeGeometry(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.geometry.dispose();
  });
}

interface EyeDetail {
  group: THREE.Group;
  iris: THREE.Group;
}

function buildEyeDetail(side: -1 | 1, irisMat: THREE.Material): EyeDetail {
  const group = new THREE.Group();
  const iris = new THREE.Group();
  const disc = faceMesh(new THREE.CircleGeometry(0.0058, 24), irisMat, 0, 0, 0.01255);
  disc.castShadow = false;
  iris.add(disc);
  group.add(iris);
  group.userData.side = side;
  return { group, iris };
}

function browMesh(side: -1 | 1, material: THREE.Material): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(side * 0.017, 0.121, 0.071),
    new THREE.Vector3(side * 0.027, 0.1265, 0.073),
    new THREE.Vector3(side * 0.039, 0.126, 0.0705),
    new THREE.Vector3(side * 0.049, 0.122, 0.0655),
  ]);
  const brow = faceMesh(new THREE.TubeGeometry(curve, 12, 0.0017, 6, false), material);
  brow.castShadow = false;
  return brow;
}

interface FaceOverlay {
  root: THREE.Group;
  hair: THREE.Group;
  hairMat: THREE.MeshPhysicalMaterial;
  irisMat: THREE.MeshPhysicalMaterial;
  eyeL: EyeDetail;
  eyeR: EyeDetail;
  style: HairStyleId;
}

function buildFaceOverlay(character: CharacterParams): FaceOverlay {
  const root = new THREE.Group();
  root.name = 'face-overlay';
  const hairMat = createHairMaterial(character.hairColor, hairTextures());
  hairMat.roughness = 0.68;
  hairMat.sheen = 0.18;
  hairMat.bumpScale = 0.025;
  hairMat.envMapIntensity = 0.45;
  const irisMat = new THREE.MeshPhysicalMaterial({
    name: 'iris',
    color: character.eyeColor,
    map: irisTexture(),
    roughness: 0.16,
    clearcoat: 0.8,
    clearcoatRoughness: 0.08,
    envMapIntensity: 0.9,
  });
  const eyeL = buildEyeDetail(-1, irisMat);
  const eyeR = buildEyeDetail(1, irisMat);
  const lipMat = new THREE.MeshPhysicalMaterial({
    name: 'lip-tint',
    color: '#ad6f62',
    roughness: 0.46,
    clearcoat: 0.16,
    clearcoatRoughness: 0.3,
    envMapIntensity: 0.45,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  });
  const upperLip = faceMesh(new THREE.SphereGeometry(1, 18, 10), lipMat, 0, 0.0455, 0.0925);
  upperLip.scale.set(0.012, 0.0021, 0.002);
  upperLip.castShadow = false;
  const lowerLip = faceMesh(new THREE.SphereGeometry(1, 18, 10), lipMat, 0, 0.0405, 0.0938);
  lowerLip.scale.set(0.0105, 0.0028, 0.0022);
  lowerLip.castShadow = false;
  const hair = buildHairOverlay(character.hairStyle, hairMat);
  root.add(hair, eyeL.group, eyeR.group, upperLip, lowerLip);
  return { root, hair, hairMat, irisMat, eyeL, eyeR, style: character.hairStyle };
}

// ---- skin wrap lighting ----
// A cheap stand-in for subsurface scattering, on the body material
// only: direct diffuse light wraps past the terminator instead of
// cutting off at 90 degrees, and the band where the light grazes the
// surface takes a reddish tint. Specular, clearcoat and indirect
// light are untouched. No extra texture, pass or uniform.
/** How far past the terminator the diffuse term reaches (0 = Lambert). */
export const SKIN_WRAP = 0.25;
/** Linear tint at the centre of the grazing band. */
export const SKIN_SCATTER_TINT = new THREE.Color(1, 0.42, 0.32);
const SKIN_DIFFUSE_LINE = 'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );';

/** The physical lighting chunk with the direct diffuse line swapped
 *  for the wrapped one. Throws if three.js no longer has that line,
 *  so an upgrade cannot silently drop the effect. */
export function skinWrapLightingChunk(): string {
  const chunk = THREE.ShaderChunk.lights_physical_pars_fragment;
  if (chunk.split(SKIN_DIFFUSE_LINE).length !== 2) throw new Error('skin wrap: direct diffuse line not found');
  const t = SKIN_SCATTER_TINT;
  return chunk.replace(
    SKIN_DIFFUSE_LINE,
    `float skinNL = dot( geometryNormal, directLight.direction );
	float skinWrap = saturate( ( skinNL + ${SKIN_WRAP.toFixed(3)} ) / ${(1 + SKIN_WRAP).toFixed(3)} );
	float skinGraze = smoothstep( 0.0, 0.5, skinWrap ) * ( 1.0 - smoothstep( 0.25, 0.75, skinWrap ) );
	vec3 skinTint = mix( vec3( 1.0 ), vec3( ${t.r.toFixed(3)}, ${t.g.toFixed(3)}, ${t.b.toFixed(3)} ), skinGraze );
	reflectedLight.directDiffuse += skinWrap * skinTint * directLight.color * BRDF_Lambert( material.diffuseColor );`,
  );
}

/** Give a skin material the wrapped diffuse term. */
export function applySkinWrap(material: THREE.MeshPhysicalMaterial): void {
  const chunk = skinWrapLightingChunk();
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_physical_pars_fragment>', chunk);
  };
  material.customProgramCacheKey = () => 'skin-wrap';
}

// ---------- asset loading ----------

interface FigureAsset {
  scene: THREE.Group;
  textures: Promise<[THREE.Texture | null, THREE.Texture | null]>;
  cover: CoverMap;
  fitOffsets: Map<string, GarmentFitField>;
  neuralCache: NeuralFieldCache;
}

const assetCache = new Map<FigureId, Promise<FigureAsset>>();
function loadFigure(id: FigureId, ClothWorker?: new () => Worker): Promise<FigureAsset> {
  let p = assetCache.get(id);
  if (!p) {
    const base = `${import.meta.env.BASE_URL}models/mannequin-${id}`;
    const query = import.meta.env.MODEL_QUERY ?? '';
    const tl = new THREE.TextureLoader();
    const tex = (url: string, srgb: boolean) =>
      tl.loadAsync(url).then((t) => {
        t.flipY = false;
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        return t;
      }).catch(() => null);
    // Start the inline worker during asset loading, once per source figure.
    let worker: Worker | undefined;
    try {
      if (ClothWorker) {
        worker = new ClothWorker();
        worker.onerror = (event) => {
          event.preventDefault();
          worker?.terminate();
          worker = undefined;
        };
      }
    } catch {
      // Some browsers block blob workers. Generate maps on demand instead.
    }
    const model = new GLTFLoader().loadAsync(`${base}.glb${query}`);
    const textures = Promise.all([tex(`${base}-normal.webp${query}`, false), tex(`${base}-ao.webp${query}`, false)]);
    p = model.then(async (gltf) => {
      let creases: Promise<void> | undefined;
      if (worker) {
        // Yield until the worker starts. Otherwise the synchronous fit
        // can delay message dispatch and serialize the two passes.
        let started!: () => void;
        const ready = new Promise<void>((resolve) => { started = resolve; });
        creases = prepareCreases(gltf.scene, worker, started);
        await Promise.race([ready, creases]);
      }
      const fitOffsets = keepGarmentsOutside(gltf.scene);
      const cover = bakedCoverage(gltf.scene) ?? coveredByGarments(gltf.scene);
      // Do not clone the encoded masks into each live and export rig.
      delete gltf.scene.userData.garmentCoverageV1;
      if (creases) {
        // Fitting can finish before the cloth worker. Prepare the shared
        // mannequin texture before waiting for the garment normal maps.
        satinRoughness();
        await creases;
      }
      return { scene: gltf.scene, cover, fitOffsets, neuralCache: {}, textures };
    }).finally(() => worker?.terminate()).catch(error => {
      assetCache.delete(id);
      throw error;
    });
    assetCache.set(id, p);
  }
  return p;
}

const PODIUM_TOP = 0.12;
/** Plantar flexion of the foot in pumps (rad); the toes stay flat. */
const PUMP_FLEX = 0.3;
const FOOT_BONES = ['leftFoot', 'rightFoot', 'leftToes', 'rightToes'];
const TOP_IDS = new Set(['tee', 'blouse', 'hoodie', 'dress', 'dressLong']);
const OUTER_IDS = new Set(['jacket', 'cardigan', 'coat']);
const BASE_COLOR = '#2f2b29';
/** Gaps (m) above the base layer: legwear keeps at least
 *  UNDER_OVER_BASE over the legs, and a top worn under an outer layer
 *  is drawn in to it; the outer layer keeps at least OUTER_OVER_BASE. */
const UNDER_OVER_BASE = 0.004;
const OUTER_OVER_BASE = 0.011;

/** Minimum gap (m) between each garment and the body surface. */
function garmentClearance(id: string): number {
  if (id === 'base' || id.startsWith('shoes') || id === 'sneakers' || id === 'boots') return 0.003;
  if (OUTER_IDS.has(id)) return 0.008;
  return 0.005;
}

/** Extra gap (m) for clothes where the cloth sits tight over a part
 *  that moves under it, by the body's skinning bone: with the 5 mm
 *  (8 mm outer) minimum, fitted parts get 5-10 mm. */
const LEG_EXTRA = 0.002;
const PART_EXTRA: [RegExp, number][] = [
  [/Shoulder|UpperArm/, 0.003],
  [/UpperLeg/, LEG_EXTRA],
  [/[cC]hest/, 0.001],
];
const MAX_CLEARANCE = 0.01;

// Pack three signed 10-bit cells for human-scale models. Keep out-of-range
// coordinates distinct instead of wrapping them onto the opposite side.
function cellKey(x: number, y: number, z: number): number | string {
  if (x < -512 || x >= 512 || y < -512 || y >= 512 || z < -512 || z >= 512) return `${x},${y},${z}`;
  return (x * 1024 + y) * 1024 + z;
}

// Captured from the exact fitted geometry by the GLB baker. The source
// position buffer stays untouched. Each spike lists its vertex followed
// by its neighbours in edge order, including repeats for shared edges.
interface FitHints {
  count: number;
  indices: number;
  spikes: number[][];
  sphere: number[];
  // Moved shoe vertex followed by the body vertex used for each push.
  shoePushes?: number[][];
}

function takeFitHints(geo: THREE.BufferGeometry, bodyCount: number): FitHints | undefined {
  const data = geo.userData.fitHintsV1;
  // Valid only for the original, not the fitted, positions.
  delete geo.userData.fitHintsV1;
  const hints: FitHints | undefined = data?.hints;
  if (!hints || !geo.index || hints.count !== geo.attributes.position.count || hints.indices !== geo.index.count
      || !Array.isArray(hints.spikes) || hints.spikes.some((row) => !Array.isArray(row) || row.length < 2
        || row.some((i) => !Number.isInteger(i) || i < 0 || i >= hints.count))
      || !Array.isArray(hints.sphere) || hints.sphere.length !== 4
      || !hints.sphere.every(Number.isFinite) || hints.sphere[3] < 0
      || fnv1a32(JSON.stringify(hints)) !== data.checksum) return;
  if (hints.shoePushes !== undefined) {
    if (!Array.isArray(hints.shoePushes)) return;
    let previous = -1;
    for (const row of hints.shoePushes) {
      if (!Array.isArray(row) || row.length < 2 || row.length > 4 || row[0] <= previous
          || row.some((k, i) => !Number.isInteger(k) || k < 0 || k >= (i === 0 ? hints.count : bodyCount))) return;
      previous = row[0];
    }
  }
  return hints;
}

/** The pipeline smooths each garment after cutting it from the body,
 *  which pulls convex areas (hips, shoulders, toes) inside the skin.
 *  Push every garment vertex back out along the nearest body normal
 *  so the body never shows through, in bind pose (the garments share
 *  the body's weights, so the gap holds when posed or calibrated). */
export function keepGarmentsOutside(
  scene: THREE.Object3D,
  capture?: (mesh: THREE.Mesh, hints: FitHints, clothes: boolean) => void,
): Map<string, GarmentFitField> {
  scene.updateMatrixWorld(true);
  const CELL = 0.04;
  const cellOf = (x: number) => Math.floor(x / CELL);
  // Direct lookup around a standing mannequin. Append occupied cells
  // outside this box rather than wrapping or clipping the neighbourhood.
  const width = 26, height = 48, depth = 14;
  const slots = width * height * depth;
  const overflow = new Map<number | string, number>();
  function slot(x: number, y: number, z: number, create = false): number {
    const ix = x + width / 2, iy = y + 2, iz = z + depth / 2;
    if (ix >= 0 && ix < width && iy >= 0 && iy < height && iz >= 0 && iz < depth) {
      return (ix * height + iy) * depth + iz;
    }
    const key = cellKey(x, y, z);
    const cached = overflow.get(key);
    if (cached !== undefined || !create) return cached ?? -1;
    const i = slots + overflow.size;
    overflow.set(key, i);
    return i;
  }
  const grid = new Array<number[]>(slots);
  const bodies: THREE.Mesh[] = [];
  let bodyCount = 0;
  const fitFields = new Map<string, GarmentFitField>();
  const defaultPartIdx = fitPartIndex('default');
  const garments: [THREE.Mesh, string][] = [];
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const gname = o.name.startsWith('G_') ? o.name : o.parent?.name.startsWith('G_') ? o.parent.name : null;
    if (gname) {
      garments.push([m, gname.slice(2)]);
      return;
    }
    if (!m.geometry.hasAttribute('normal')) return;
    bodies.push(m);
    bodyCount += m.geometry.getAttribute('position').count;
  });
  const bp = new Float64Array(3 * bodyCount);
  const bn = new Float64Array(3 * bodyCount);
  const bx = new Float64Array(bodyCount);
  const bw = new Float64Array(bodyCount * FIT_PART_COUNT);
  let minY = Infinity;
  let maxY = -Infinity;
  let bodyIndex = 0;
  for (const m of bodies) {
    const pos = m.geometry.getAttribute('position');
    const nor = m.geometry.getAttribute('normal');
    nm.getNormalMatrix(m.matrixWorld);
    const si = m.geometry.getAttribute('skinIndex');
    const sw = m.geometry.getAttribute('skinWeight');
    const bones = (m as THREE.SkinnedMesh).skeleton?.bones ?? [];
    const extra = bones.map((b) => PART_EXTRA.find(([re]) => re.test(b.name))?.[1] ?? 0);
    const boneParts = bones.map((b) => fitPartIndex(fitPartForBone(b.name)));
    for (let i = 0; i < pos.count; i++) {
      const k = bodyIndex++;
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      n.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize();
      v.toArray(bp, k * 3);
      n.toArray(bn, k * 3);
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
      // Weighted by the skin weights, so the gap and part weights blend between parts.
      let x = 0;
      const wStart = k * FIT_PART_COUNT;
      let wSum = 0;
      if (si && sw) {
        for (let c = 0; c < 4; c++) {
          const wt = sw.getComponent(i, c);
          if (wt <= 0) continue;
          const bIdx = si.getComponent(i, c);
          x += wt * (extra[bIdx] ?? 0);
          bw[wStart + (boneParts[bIdx] ?? defaultPartIdx)] += wt;
          wSum += wt;
        }
      }
      if (wSum > 0) {
        for (let p = 0; p < FIT_PART_COUNT; p++) bw[wStart + p] /= wSum;
      } else {
        bw[wStart + defaultPartIdx] = 1;
      }
      bx[k] = x;
      const key = slot(cellOf(v.x), cellOf(v.y), cellOf(v.z), true);
      (grid[key] ??= []).push(k);
    }
  }
  const tall = maxY - minY;
  const inv = new THREE.Matrix4();
  const w = new THREE.Vector3();
  // The same neighbourhood is searched across garments and after each
  // push. Cache candidates, not the nearest vertex: that depends on v.
  const neighbours = new Array<number[]>(slots);
  function candidates(x: number, y: number, z: number) {
    const key = slot(x, y, z, true);
    const cached = neighbours[key];
    if (cached) return cached;
    const indices: number[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const cell = grid[slot(x + dx, y + dy, z + dz)];
          if (cell) for (const k of cell) indices.push(k);
        }
    neighbours[key] = indices;
    return indices;
  }
  // Keep the hot search separate from garment setup so the first fit
  // can optimize it. Equal distances retain the first candidate's normal.
  function nearest({ x, y, z }: THREE.Vector3): number {
    const indices = candidates(cellOf(x), cellOf(y), cellOf(z));
    let best = Infinity;
    let bi = -1;
    for (let i = 0; i < indices.length; i++) {
      const k = indices[i];
      const ex = x - bp[3 * k];
      const ey = y - bp[3 * k + 1];
      const ez = z - bp[3 * k + 2];
      const d = ex * ex + ey * ey + ez * ez;
      if (d < best) {
        best = d;
        bi = k;
      }
    }
    return bi;
  }
  // The opaque base layer's thickness per cell, so the layers above it can
  // be ordered: base < top drawn in under an outer layer < outer layer.
  // Scatter from the much smaller lining instead of gathering 27
  // neighbours for each cell occupied by the rest of the wardrobe.
  const nearbyGap = new Array<number>(slots).fill(0);
  function recordBase(x: number, y: number, z: number, gap: number): void {
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const key = slot(x + dx, y + dy, z + dz, true);
          if (gap > (nearbyGap[key] ?? 0)) nearbyGap[key] = gap;
        }
  }
  const baseAround = (x: number, y: number, z: number) =>
    nearbyGap[slot(cellOf(x), cellOf(y), cellOf(z))] ?? 0;
  garments.sort(([, a], [, b]) => Number(b === 'base') - Number(a === 'base'));
  for (const [m, id] of garments) {
    const isBase = id === 'base';
    const isOuter = OUTER_IDS.has(id);
    const clearance = garmentClearance(id);
    const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute;
    const hints = capture ? undefined : takeFitHints(m.geometry, bodyCount);
    const footwear = /^(shoes|sneakers|boots)/.test(id);
    const shoePushes: number[][] | undefined = capture && footwear ? [] : undefined;
    const clothes = !isBase && !footwear;
    const bottom = clothes && !isOuter && !TOP_IDS.has(id);
    const spikes = footwear ? [] : hints?.spikes ?? findSpikes(m.geometry);
    for (const [i, ...adjacent] of spikes) {
      v.set(0, 0, 0);
      for (const j of adjacent) v.add(w.fromBufferAttribute(pos, j));
      v.divideScalar(adjacent.length);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    inv.copy(m.matrixWorld).invert();
    const layered = TOP_IDS.has(id);
    const dress = layered && isDress(id as TopStyle) && m instanceof THREE.SkinnedMesh;
    const spine = dress ? m.skeleton.bones.findIndex((b) => b.name === 'spine') : -1;
    const under = layered ? new Float32Array(pos.count * 3) : null;
    const fitRest = clothes ? new Float32Array(pos.count * 3) : null;
    const fitNorm = clothes ? new Float32Array(pos.count * 3) : null;
    const fitWeights = clothes ? new Float32Array(pos.count * FIT_PART_COUNT) : null;
    const fitInward = clothes ? new Float32Array(pos.count) : null;
    const invLin = new THREE.Matrix3().setFromMatrix4(inv);
    function fitVertex(i: number, pushes?: number[]): void {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      if (dress) fitDressSeams(v, maxY, m.geometry, i, spine);
      let moved = dress;
      const { x: startX, y: startY, z: startZ } = v;
      let bi = -1;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      let gap = 0;
      let minClear = 0;
      // A push can bring another body vertex nearest: look again.
      const passes = pushes ? pushes.length - 1 : 3;
      for (let pass = 0; pass < passes; pass++) {
        bi = pushes ? pushes[pass + 1] : nearest(v);
        if (bi < 0) break;
        nx = bn[3 * bi];
        ny = bn[3 * bi + 1];
        nz = bn[3 * bi + 2];
        gap = (v.x - bp[3 * bi]) * nx + (v.y - bp[3 * bi + 1]) * ny + (v.z - bp[3 * bi + 2]) * nz;
        // Legwear clears the base layer's leg hems too; higher up it
        // stays close, under the hem of the top.
        const overBase = isOuter ? OUTER_OVER_BASE : bottom && bx[bi] >= LEG_EXTRA / 2 ? UNDER_OVER_BASE : -Infinity;
        let clear = clothes ? Math.min(clearance + bx[bi], MAX_CLEARANCE) : clearance;
        if (overBase !== -Infinity) clear = Math.max(clear, baseAround(v.x, v.y, v.z) + overBase + bx[bi]);
        minClear = clear;
        if (gap >= clear) break;
        if (shoePushes) {
          if (pass === 0) shoePushes.push([i]);
          shoePushes[shoePushes.length - 1].push(bi);
        }
        const push = clear - gap;
        v.set(v.x + nx * push, v.y + ny * push, v.z + nz * push);
        gap = clear;
        moved = true;
      }
      if (moved) {
        w.copy(v).applyMatrix4(inv);
        pos.setXYZ(i, w.x, w.y, w.z);
      }
      if (fitRest && fitNorm && fitWeights && fitInward) {
        fitRest[3 * i] = pos.getX(i);
        fitRest[3 * i + 1] = pos.getY(i);
        fitRest[3 * i + 2] = pos.getZ(i);
        if (bi >= 0) {
          w.set(nx, ny, nz).applyMatrix3(invLin);
          fitNorm[3 * i] = w.x;
          fitNorm[3 * i + 1] = w.y;
          fitNorm[3 * i + 2] = w.z;
          const bwBase = bi * FIT_PART_COUNT;
          const fwBase = i * FIT_PART_COUNT;
          for (let p = 0; p < FIT_PART_COUNT; p++) fitWeights[fwBase + p] = bw[bwBase + p];
          fitInward[i] = Math.max(0, gap - minClear);
        }
      }
      if (bi < 0) return;
      if (isBase) recordBase(cellOf(startX), cellOf(startY), cellOf(startZ), gap);
      const target = under ? baseAround(v.x, v.y, v.z) + UNDER_OVER_BASE : Infinity;
      if (under && gap > target) {
        // Under a jacket/coat the top is drawn in between the base layer and
        // the outer layer so the cloth layers never cross; the skirt of a
        // dress below the outer hem keeps its flare.
        const t = THREE.MathUtils.smoothstep((v.y - minY) / tall, 0.45, 0.5);
        const pull = (target - gap) * t;
        w.set(v.x + nx * pull, v.y + ny * pull, v.z + nz * pull).applyMatrix4(inv);
        under[3 * i] = w.x - pos.getX(i);
        under[3 * i + 1] = w.y - pos.getY(i);
        under[3 * i + 2] = w.z - pos.getZ(i);
      }
    }
    // Shoes have neither fit fields nor layering. Only vertices pushed
    // during baking need any work, with the same normals in the same order.
    if (footwear && hints?.shoePushes) {
      for (const row of hints.shoePushes) fitVertex(row[0], row);
    } else {
      for (let i = 0; i < pos.count; i++) fitVertex(i);
    }
    pos.needsUpdate = true;
    if (under) {
      m.geometry.morphAttributes.position = [new THREE.BufferAttribute(under, 3)];
      m.geometry.morphTargetsRelative = true;
      m.updateMorphTargets();
    }
    if (fitRest && fitNorm && fitWeights && fitInward) {
      fitFields.set(id, {
        id,
        isOuter,
        restPos: fitRest,
        localNormal: fitNorm,
        partWeights: fitWeights,
        maxInward: fitInward,
      });
    }
    if (dress) m.geometry.computeBoundingBox();
    if (hints) {
      m.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3().fromArray(hints.sphere), hints.sphere[3]);
    } else {
      m.geometry.computeBoundingSphere();
      if (capture && m.geometry.index) {
        const { center, radius } = m.geometry.boundingSphere!;
        capture(m, { count: pos.count, indices: m.geometry.index.count, spikes, sphere: [...center, radius], shoePushes }, clothes);
      }
    }
  }
  return fitFields;
}

// The pipeline cuts dresses at 78% of stature in front, below the
// opaque lining (79%), and overlaps two separate surfaces at 58–60%.
// Shape both joins before computing clearance, fit fields and masks.
function fitDressSeams(v: THREE.Vector3, height: number, geo: THREE.BufferGeometry, i: number, spine: number): void {
  const h = v.y / height;
  const { smoothstep } = THREE.MathUtils;
  if (h > 0.73 && v.z > 0) {
    const lift = 0.017 * height * smoothstep(h, 0.73, 0.78)
      * (1 - smoothstep(Math.abs(v.x), 0.11, 0.21)) * smoothstep(v.z, 0.02, 0.09);
    v.y += lift;
    v.z -= lift * 0.3 * (1 - smoothstep(Math.abs(v.x), 0.06, 0.13));
  }
  // Give the armholes room over the side edges of the lining.
  const side = smoothstep(Math.abs(v.x), 0.125, 0.17) * (1 - smoothstep(Math.abs(v.x), 0.18, 0.23))
    * smoothstep(h, 0.64, 0.73) * (1 - smoothstep(h, 0.77, 0.805));
  v.x += Math.sign(v.x) * side * 0.02;
  if (h <= 0.5 || h > 0.605 || spine < 0) return;
  // Only the bodice follows the spine. Ease the skirt over it and
  // taper the extra radius to zero before the free-moving hem.
  const { skinIndex, skinWeight } = geo.attributes;
  for (let k = 0; k < 4; k++) {
    if (skinIndex.getComponent(i, k) === spine && skinWeight.getComponent(i, k) > 0) return;
  }
  const radius = Math.hypot(v.x, v.z);
  if (!radius) return;
  const ease = 0.012 * smoothstep(h, 0.5, 0.58);
  v.x += ease * v.x / radius;
  v.z += ease * v.z / radius;
}

/** How far (m) out along its normal a body vertex looks for the
 *  garment that covers it, and how far in from a garment's open edge
 *  (hem, cuff, neckline) the body stays drawn, so nothing is missing
 *  where one can look in. */
const COVER_REACH = 0.05;
const COVER_DEPTH = 0.015;
const COVER_EDGE = 0.06;

/** Per garment id, the vertices of the body ('body') and of the base
 *  layer ('base') that the garment hides. */
export type CoverMap = Record<'body' | 'base', Map<string, Uint8Array>>;

// The build stores one bit per target vertex in the model itself. Source
// GLBs, older offline copies and damaged masks use the geometric path.
export function bakedCoverage(scene: THREE.Object3D): CoverMap | null {
  const data = scene.userData.garmentCoverageV1;
  if (!data?.masks || fnv1a32(JSON.stringify(data.masks)) !== data.checksum) return null;
  const { targets, garments } = coverageMeshes(scene);
  const out: CoverMap = { body: new Map(), base: new Map() };
  for (const [kind, target] of targets) {
    const count = target.geometry.getAttribute('position').count;
    const layer = data.masks[kind];
    if (layer?.count !== count) return null;
    for (const [id, garment] of garments) {
      if (target === garment) continue;
      const encoded = layer.flags?.[id];
      if (typeof encoded !== 'string') return null;
      let bytes: string;
      try {
        bytes = atob(encoded);
      } catch {
        return null;
      }
      if (bytes.length !== Math.ceil(count / 8)) return null;
      const flags = new Uint8Array(count);
      for (let i = 0; i < count; i++) flags[i] = (bytes.charCodeAt(i >> 3) >> (i & 7)) & 1;
      out[kind].set(id, flags);
    }
  }
  return out;
}

function coverageMeshes(scene: THREE.Object3D) {
  const targets: ['body' | 'base', THREE.Mesh][] = [];
  const garments: [string, THREE.Mesh][] = [];
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const gname = o.name.startsWith('G_') ? o.name : o.parent?.name.startsWith('G_') ? o.parent.name : null;
    if (gname) garments.push([gname.slice(2), m]);
    if (gname === 'G_base') targets.push(['base', m]);
    else if (!gname && (m.material as THREE.Material).name === 'mannequin') targets.push(['body', m]);
  });
  return { targets, garments };
}

/** Which body and base-layer vertices each garment covers, in bind
 *  pose (garments share the body's weights, so it holds when posed).
 *  A vertex counts as covered when its normal meets, within
 *  COVER_REACH, a garment triangle skinned to one of the vertex's own
 *  bones, and no open edge of that garment is within COVER_EDGE. */
export function coveredByGarments(scene: THREE.Object3D): CoverMap {
  scene.updateMatrixWorld(true);
  const out: CoverMap = { body: new Map(), base: new Map() };
  const { targets, garments } = coverageMeshes(scene);
  const cell = (x: number) => Math.floor(x / COVER_EDGE);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  const ray = new THREE.Ray();
  const end = new THREE.Vector3();
  const min = new THREE.Vector3();
  const max = new THREE.Vector3();
  const hit = new THREE.Vector3();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (const [id, g] of garments) {
    const gp = g.geometry.getAttribute('position');
    const gi = g.geometry.getAttribute('skinIndex');
    const gw = g.geometry.getAttribute('skinWeight');
    const index = g.geometry.getIndex();
    if (!gi || !gw || !index) continue;
    const world = new Float32Array(gp.count * 3);
    const bone = new Uint16Array(gp.count);
    const weld = weldedIndices(gp);
    for (let i = 0; i < gp.count; i++) {
      v.fromBufferAttribute(gp, i).applyMatrix4(g.matrixWorld).toArray(world, 3 * i);
      let top = 0;
      for (let k = 1; k < 4; k++) if (gw.getComponent(i, k) > gw.getComponent(i, top)) top = k;
      bone[i] = gi.getComponent(i, top);
    }
    // Triangles by grid cell, and the vertices on an open edge
    // (an edge used by one triangle only).
    const tris = new Map<number | string, number[]>();
    const edges = new Map<number, number>();
    for (let f = 0; f < index.count; f += 3) {
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (let e = 0; e < 3; e++) {
        const p = index.getX(f + e);
        const q = index.getX(f + ((e + 1) % 3));
        const key = Math.min(weld[p], weld[q]) * gp.count + Math.max(weld[p], weld[q]);
        edges.set(key, (edges.get(key) ?? 0) + 1);
        for (let d = 0; d < 3; d++) {
          lo[d] = Math.min(lo[d], world[3 * p + d]);
          hi[d] = Math.max(hi[d], world[3 * p + d]);
        }
      }
      for (let x = cell(lo[0]); x <= cell(hi[0]); x++)
        for (let y = cell(lo[1]); y <= cell(hi[1]); y++)
          for (let z = cell(lo[2]); z <= cell(hi[2]); z++) {
            const key = cellKey(x, y, z);
            const list = tris.get(key);
            if (list) list.push(f);
            else tris.set(key, [f]);
          }
    }
    const open: number[] = [];
    for (const [key, uses] of edges) if (uses === 1) open.push(Math.floor(key / gp.count), key % gp.count);
    for (const [kind, t] of targets) {
      if (g === t) continue;
      const pos = t.geometry.getAttribute('position');
      const nor = t.geometry.getAttribute('normal');
      const si = t.geometry.getAttribute('skinIndex');
      const sw = t.geometry.getAttribute('skinWeight');
      if (!nor || !si || !sw) continue;
      nm.getNormalMatrix(t.matrixWorld);
      const flag = new Uint8Array(pos.count);
      const seen = new Uint32Array(index.count / 3);
      const bones = new Int32Array(4);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(t.matrixWorld);
        n.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize();
        for (let k = 0; k < 4; k++) bones[k] = sw.getComponent(i, k) > 0.2 ? si.getComponent(i, k) : -1;
        // Start under the surface, so a vertex that pokes through
        // the garment still counts as under it.
        ray.origin.copy(v).addScaledVector(n, -COVER_DEPTH);
        ray.direction.copy(n);
        // A hit must share a grid cell with the finite ray segment's
        // bounding box. Triangles can span cells: test each once per vertex.
        ray.at(COVER_REACH, end);
        min.copy(ray.origin).min(end);
        max.copy(ray.origin).max(end);
        search: for (let x = cell(min.x); x <= cell(max.x); x++)
          for (let y = cell(min.y); y <= cell(max.y); y++)
            for (let z = cell(min.z); z <= cell(max.z); z++)
              for (const f of tris.get(cellKey(x, y, z)) ?? []) {
                if (seen[f / 3] === i + 1) continue;
                seen[f / 3] = i + 1;
                const p = index.getX(f), q = index.getX(f + 1), r = index.getX(f + 2);
                if (!bones.includes(bone[p]) && !bones.includes(bone[q]) && !bones.includes(bone[r])) continue;
                a.fromArray(world, 3 * p);
                b.fromArray(world, 3 * q);
                c.fromArray(world, 3 * r);
                if (ray.intersectTriangle(a, b, c, false, hit) && hit.distanceTo(ray.origin) < COVER_REACH) {
                  flag[i] = 1;
                  break search;
                }
              }
        if (!flag[i]) continue;
        for (const p of open) {
          if (v.distanceToSquared(a.fromArray(world, 3 * p)) < COVER_EDGE * COVER_EDGE) {
            flag[i] = 0;
            break;
          }
        }
      }
      out[kind].set(id, flag);
    }
  }
  return out;
}

/** Find stray vertices left by the pipeline's bisect/join steps:
 *  a vertex whose every edge is long (> 10 cm, against a 1–2 cm
 *  garment mesh) is a spike, so it moves to the centroid of its
 *  neighbours and its triangles collapse. */
function findSpikes(geo: THREE.BufferGeometry): number[][] {
  const index = geo.getIndex();
  if (!index) return [];
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  // One short edge rules out a spike. Keep adjacency only for vertices
  // whose edges are all long so far (undefined = unseen, null = ruled out).
  const nbrs = new Array<number[] | null | undefined>(pos.count);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (let t = 0; t < index.count; t += 3) {
    for (let e = 0; e < 3; e++) {
      const i = index.getX(t + e);
      const j = index.getX(t + (e + 1) % 3);
      if (nbrs[i] === null && nbrs[j] === null) continue;
      const length = Math.fround(a.fromBufferAttribute(pos, i).distanceTo(b.fromBufferAttribute(pos, j)));
      if (length <= 0.1) {
        nbrs[i] = nbrs[j] = null;
      } else {
        if (nbrs[i] !== null) (nbrs[i] ??= []).push(j);
        if (nbrs[j] !== null) (nbrs[j] ??= []).push(i);
      }
    }
  }
  const spikes: number[][] = [];
  for (let i = 0; i < pos.count; i++) {
    const adjacent = nbrs[i];
    if (adjacent) spikes.push([i, ...adjacent]);
  }
  return spikes;
}

// ---------- pose ----------

type Vec3 = [number, number, number];
interface JointAngles {
  /** Shoulder: [flexion about world X (negative = forward), 0,
   *  abduction from hanging (rad)]. */
  ls: Vec3;
  rs: Vec3;
  le: Vec3;
  re: Vec3;
  head: Vec3;
}

function poseTargets(pose: PoseId): JointAngles {
  const t: JointAngles = {
    ls: [0, 0, 0.1],
    rs: [0, 0, 0.1],
    le: [-0.08, 0, 0],
    re: [-0.08, 0, 0],
    head: [0, 0, 0],
  };
  switch (pose) {
    case 'wave':
      t.rs = [0, 0, 2.45];
      t.re = [-0.15, 0, 0];
      t.head = [0, 0, -0.05];
      break;
    case 'cheer':
      t.ls = [0, 0, 2.45];
      t.rs = [0, 0, 2.45];
      t.le = [0, 0, 0];
      t.re = [0, 0, 0];
      t.head = [-0.05, 0, 0];
      break;
    case 'peace':
      t.rs = [0, 0, 2.35];
      t.re = [-0.35, 0, 0];
      t.ls = [-0.2, 0, 0.3];
      t.le = [-0.5, 0, 0];
      t.head = [0, 0, -0.06];
      break;
    case 'relax':
      t.ls = [0.08, 0, 0.18];
      t.rs = [0.08, 0, 0.18];
      t.le = [-0.25, 0, 0];
      t.re = [-0.25, 0, 0];
      t.head = [0.04, 0.12, 0];
      break;
    case 'stand':
      break;
  }
  return t;
}

const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);

interface Joint {
  bone: THREE.Bone;
  rest: THREE.Quaternion;
  /** World X/Y/Z axes expressed in the bone's rest frame. */
  ax: THREE.Vector3;
  ay: THREE.Vector3;
  az: THREE.Vector3;
}

function makeJoint(bone: THREE.Bone): Joint {
  const inv = bone.getWorldQuaternion(new THREE.Quaternion()).invert();
  return {
    bone,
    rest: bone.quaternion.clone(),
    ax: AX.clone().applyQuaternion(inv),
    ay: AY.clone().applyQuaternion(inv),
    az: AZ.clone().applyQuaternion(inv),
  };
}

const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
/** Set a joint to its rest orientation rotated about world axes. */
function setJoint(j: Joint, x: number, y: number, z: number): void {
  j.bone.quaternion.copy(j.rest);
  if (z) j.bone.quaternion.multiply(qa.setFromAxisAngle(j.az, z));
  if (x) j.bone.quaternion.multiply(qb.setFromAxisAngle(j.ax, x));
  if (y) j.bone.quaternion.multiply(qa.setFromAxisAngle(j.ay, y));
}

// ---------- surface queries (accessory fitting) ----------

const SURF_CELL = 0.02;

interface Surface {
  pos: Float32Array;
  heads: Int32Array;
  next: Int32Array;
}

// A 1.28 m by 2.56 m grid wraps at the edges. frontOf checks exact
// coordinates, so sharing a bucket outside that area is harmless.
const SURF_COLS = 64;
const SURF_ROWS = 128;
function surfaceKey(cx: number, cy: number): number {
  return (cy & (SURF_ROWS - 1)) * SURF_COLS + (cx & (SURF_COLS - 1));
}

function bodyMeshes(group: THREE.Object3D): THREE.SkinnedMesh[] {
  const meshes: THREE.SkinnedMesh[] = [];
  group.traverse((o) => {
    if (o instanceof THREE.SkinnedMesh && !o.name.startsWith('G_') && !o.parent?.name.startsWith('G_')) meshes.push(o);
  });
  return meshes;
}

function restPositions(meshes: THREE.SkinnedMesh[]): Float32Array {
  const pos = new Float32Array(meshes.reduce((n, m) => n + m.geometry.getAttribute('position').count, 0) * 3);
  const v = new THREE.Vector3();
  let k = 0;
  for (const m of meshes) {
    const p = m.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++, k++) v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld).toArray(pos, 3 * k);
  }
  return pos;
}

/** Sample meshes in one fixed pose. Make a new sampler after moving
 *  any bone. The visitor borrows the same vector for each vertex. */
export function createPoseSampler() {
  const v = new THREE.Vector3();
  const base = new THREE.Vector3();
  const identity = new THREE.Matrix4();
  const transforms: THREE.Matrix4[] = [];
  let affine = true;
  let lastSkeleton: THREE.Skeleton | undefined;
  return (m: THREE.SkinnedMesh, toFrame: THREE.Matrix4, visit: (v: THREE.Vector3, i: number) => void) => {
    // As in SkinnedMesh.applyBoneTransform, but compute each bone matrix
    // once per surface sample instead of once per vertex influence.
    if (m.skeleton !== lastSkeleton) {
      lastSkeleton = m.skeleton;
      const { bones, boneInverses } = lastSkeleton;
      affine = true;
      for (let j = 0; j < bones.length; j++) {
        const transform = (transforms[j] ??= new THREE.Matrix4());
        const e = transform.multiplyMatrices(bones[j].matrixWorld, boneInverses[j]).elements;
        if (e[3] !== 0 || e[7] !== 0 || e[11] !== 0 || e[15] !== 1) affine = false;
      }
    }
    const { skinWeight, skinIndex, position } = m.geometry.attributes;
    // The packaged meshes have byte weights; reweighted hems use floats.
    // Leave other layouts and non-affine transforms to Three.js.
    const packed =
      skinIndex instanceof THREE.BufferAttribute && skinIndex.itemSize === 4 && !skinIndex.normalized &&
      skinIndex.array instanceof Uint8Array &&
      skinWeight instanceof THREE.BufferAttribute && skinWeight.itemSize === 4 &&
      (skinWeight.normalized ? skinWeight.array instanceof Uint8Array : skinWeight.array instanceof Float32Array);
    if (!affine || !packed) {
      for (let i = 0; i < position.count; i++) visit(m.getVertexPosition(i, v).applyMatrix4(toFrame), i);
      return;
    }
    const needsBind = !m.bindMatrix.equals(identity);
    const hasMorph = m.morphTargetInfluences?.some((weight) => weight !== 0);
    const divisor = skinWeight.normalized ? 255 : 1;
    const weights = skinWeight.array, indices = skinIndex.array;
    for (let i = 0; i < position.count; i++) {
      if (hasMorph) THREE.Mesh.prototype.getVertexPosition.call(m, i, base);
      else base.fromBufferAttribute(position, i);
      if (needsBind) base.applyMatrix4(m.bindMatrix);
      const { x, y, z } = base;
      let vx = 0, vy = 0, vz = 0;
      for (let j = i * 4; j < i * 4 + 4; j++) {
        const weight = weights[j] / divisor;
        if (!weight) continue;
        const e = transforms[indices[j]].elements;
        vx += (e[0] * x + e[4] * y + e[8] * z + e[12]) * weight;
        vy += (e[1] * x + e[5] * y + e[9] * z + e[13]) * weight;
        vz += (e[2] * x + e[6] * y + e[10] * z + e[14]) * weight;
      }
      visit(v.set(vx, vy, vz).applyMatrix4(m.bindMatrixInverse).applyMatrix4(toFrame), i);
    }
  };
}

function posedSurface(meshes: THREE.SkinnedMesh[], frame: THREE.Object3D): Surface {
  const n = meshes.reduce((n, m) => n + m.geometry.getAttribute('position').count, 0);
  const pos = new Float32Array(n * 3);
  const heads = new Int32Array(SURF_COLS * SURF_ROWS).fill(-1);
  const next = new Int32Array(n);
  const toFrame = new THREE.Matrix4();
  const sample = createPoseSampler();
  let k = 0;
  for (const m of meshes) {
    toFrame.copy(frame.matrixWorld).invert().multiply(m.matrixWorld);
    sample(m, toFrame, (v) => {
      v.toArray(pos, 3 * k);
      const key = surfaceKey(Math.floor(v.x / SURF_CELL), Math.floor(v.y / SURF_CELL));
      next[k] = heads[key];
      heads[key] = k++;
    });
  }
  return { pos, heads, next };
}

function frontOf(s: Surface, x: number, y: number, r: number): number {
  let z = -Infinity;
  const reach = Math.ceil(r / SURF_CELL);
  const cx = Math.floor(x / SURF_CELL);
  const cy = Math.floor(y / SURF_CELL);
  for (let dx = -reach; dx <= reach; dx++)
    for (let dy = -reach; dy <= reach; dy++)
      for (let k = s.heads[surfaceKey(cx + dx, cy + dy)]; k !== -1; k = s.next[k]) {
        if (Math.abs(s.pos[3 * k] - x) > r || Math.abs(s.pos[3 * k + 1] - y) > r) continue;
        z = Math.max(z, s.pos[3 * k + 2]);
      }
  return z;
}

function topOf(s: Surface, x: number, yMax: number): number {
  let y = -Infinity;
  for (let k = 0; k < s.pos.length / 3; k++) {
    const py = s.pos[3 * k + 1];
    if (py < yMax && Math.abs(s.pos[3 * k] - x) < 0.012 && Math.abs(s.pos[3 * k + 2]) < 0.05) y = Math.max(y, py);
  }
  return y;
}

/** Extent of the body's horizontal slice at height y (|x| < maxX). */
function slice(pos: Float32Array, y: number, dy: number, maxX: number, maxZ = Infinity) {
  const out = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let k = 0; k < pos.length / 3; k++) {
    const x = pos[3 * k];
    const z = pos[3 * k + 2];
    if (Math.abs(pos[3 * k + 1] - y) > dy || Math.abs(x) > maxX || z > maxZ) continue;
    out.minX = Math.min(out.minX, x);
    out.maxX = Math.max(out.maxX, x);
    out.minZ = Math.min(out.minZ, z);
    out.maxZ = Math.max(out.maxZ, z);
  }
  return out;
}

// ---------- the rig ----------

interface LoadedFigure {
  id: FigureId;
  group: THREE.Group;
  skeletons: THREE.Skeleton[];
  bones: Map<string, THREE.Bone>;
  src: SourceJoints;
  joints: Record<'lua' | 'rua' | 'lla' | 'rla' | 'head', Joint>;
  /** Rest abduction of each upper arm (the source is an A-pose). */
  restAbd: { l: number; r: number };
  body: THREE.MeshPhysicalMaterial;
  eye: THREE.MeshPhysicalMaterial;
  garments: Map<string, THREE.SkinnedMesh>;
  materials: Map<string, THREE.MeshPhysicalMaterial>;
  /** Full triangle lists for body masking and the base-layer leak probe. */
  masked: { mesh: THREE.SkinnedMesh; full: ArrayLike<number>; cover: Map<string, Uint8Array> }[];
  maskKey?: string;
  /** Per-figure owned BufferGeometry shells (masked, fit-offset, spring-reweighted)
   *  to dispose when this figure is replaced. */
  ownedGeometries: Set<THREE.BufferGeometry>;
  /** Body-linked fit-offset fields per clothing garment (backlog #12). */
  fitFields: Map<string, GarmentFitField>;
  /** Live Verlet spring-bone solver sharing the VRMC_springBone spec. */
  springs?: SpringBoneRuntime;
  hemActive?: boolean;
  /** Neural surrogate soft-body physics for the body and close-fitting garments. */
  neural?: NeuralCorrectiveRuntime;
}

/** Shallow-clone a BufferGeometry shell sharing all attributes/index/morphs
 *  with the source so callers can replace individual attributes per rig. */
function cloneGeometryShell(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(src.attributes)) geo.setAttribute(name, attr);
  if (src.index) geo.setIndex(src.index);
  if (src.morphAttributes && Object.keys(src.morphAttributes).length > 0) {
    geo.morphAttributes = src.morphAttributes;
    geo.morphTargetsRelative = src.morphTargetsRelative;
  }
  geo.boundingBox = src.boundingBox;
  geo.boundingSphere = src.boundingSphere;
  return geo;
}

function ownSkinning(
  m: THREE.SkinnedMesh,
  owned?: Set<THREE.BufferGeometry>,
): { skinJoints: Uint8Array; skinWeights: Float32Array } {
  const src = m.geometry;
  const geo = owned?.has(src) ? src : cloneGeometryShell(src);
  const si = src.getAttribute('skinIndex');
  const sw = src.getAttribute('skinWeight');
  const count = src.getAttribute('position').count;
  const skinJoints = new Uint8Array(count * 4);
  const skinWeights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 4; k++) {
      skinJoints[i * 4 + k] = si.getComponent(i, k);
      skinWeights[i * 4 + k] = sw.getComponent(i, k);
    }
  }
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(skinJoints, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeights, 4));
  m.geometry = geo;
  owned?.add(geo);
  return { skinJoints, skinWeights };
}

function attachSprings(
  group: THREE.Group,
  bones: Map<string, THREE.Bone>,
  garments: Map<string, THREE.SkinnedMesh>,
  height: number,
  owned?: Set<THREE.BufferGeometry>,
): SpringBoneRuntime | undefined {
  // prepare() has already updated the bind-pose world matrices.
  const bonesMap: Record<string, Vec3Tuple> = {};
  const tmp = new THREE.Vector3();
  for (const [name, b] of bones) {
    tmp.setFromMatrixPosition(b.matrixWorld);
    bonesMap[name] = [tmp.x, tmp.y, tmp.z];
  }
  const hips = bonesMap.hips;
  if (!hips) return undefined;

  let flowingHem: FlowingHemBounds | null = null;
  // Preserve full precision for the bounds; skinning uses float32 positions.
  const hemPositions = new Map<THREE.SkinnedMesh, Float32Array>();
  for (const [id, mesh] of garments) {
    if (!isFlowingHemGarment(id)) continue;
    const pos = mesh.geometry.getAttribute('position');
    if (!pos || pos.count === 0) continue;
    const worldPos = new Float32Array(pos.count * 3);
    hemPositions.set(mesh, worldPos);
    let minY = Infinity;
    let maxRx = 0;
    let maxRz = 0;
    for (let i = 0; i < pos.count; i++) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      tmp.toArray(worldPos, i * 3);
      if (tmp.y < minY) minY = tmp.y;
      if (tmp.y <= hips[1] + 0.02) {
        maxRx = Math.max(maxRx, Math.abs(tmp.x - hips[0]));
        maxRz = Math.max(maxRz, Math.abs(tmp.z - hips[2]));
      }
    }
    if (minY < hips[1] - 0.06) {
      if (!flowingHem) {
        flowingHem = { topY: hips[1], bottomY: minY, radiusX: maxRx, radiusZ: maxRz };
      } else {
        flowingHem.bottomY = Math.min(flowingHem.bottomY, minY);
        flowingHem.radiusX = Math.max(flowingHem.radiusX, maxRx);
        flowingHem.radiusZ = Math.max(flowingHem.radiusZ, maxRz);
      }
    }
  }

  const spec = buildSpringBoneSpec({
    flowingHem,
    bones: bonesMap,
    height,
  });
  if (spec.chains.length === 0) return undefined;

  const runtime = createSpringBoneRuntime(spec, bones);
  group.updateMatrixWorld(true);

  const hemChains = spec.chains.filter((c) => c.category === 'hem');
  const hemBones: THREE.Bone[] = [];
  for (const c of hemChains) {
    for (const j of c.joints) {
      const b = runtime.bones.get(j.name);
      if (b) hemBones.push(b);
    }
  }

  if (hemBones.length > 0) {
    const hemInverses = hemBones.map((b) => b.matrixWorld.clone().invert());
    const indices = new Map<THREE.Skeleton, Map<string, number>>();
    for (const [mesh, worldPos] of hemPositions) {
      const sk = mesh.skeleton;
      let idxMap = indices.get(sk);
      if (!idxMap) {
        // Append before the first render. Existing joint indices stay valid
        // for the body and all garments that don't use the extra joints.
        sk.bones.push(...hemBones);
        sk.boneInverses.push(...hemInverses);
        sk.init();
        idxMap = new Map(sk.bones.map((bone, idx) => [bone.name, idx]));
        indices.set(sk, idxMap);
      }

      const { skinJoints, skinWeights } = ownSkinning(mesh, owned);
      reweightHemVertices(worldPos, skinJoints, skinWeights, hemChains, idxMap, hips[0], hips[2]);
      mesh.geometry.getAttribute('skinIndex').needsUpdate = true;
      mesh.geometry.getAttribute('skinWeight').needsUpdate = true;
    }
  }

  return runtime;
}

/** Give a mesh its own index over the shared vertex data, so one
 *  rig can leave triangles out without touching another rig. */
function ownIndex(m: THREE.SkinnedMesh, owned?: Set<THREE.BufferGeometry>): ArrayLike<number> | null {
  const src = m.geometry;
  if (!src.index) return null;
  const geo = owned?.has(src) ? src : cloneGeometryShell(src);
  geo.setIndex(src.index.clone());
  m.geometry = geo;
  owned?.add(geo);
  return src.index.array;
}

/** Give a garment mesh its own position attribute over the shared
 *  vertex data so body-linked fit offsets never mutate assetCache. */
function ownPosition(m: THREE.SkinnedMesh, owned?: Set<THREE.BufferGeometry>): void {
  const src = m.geometry;
  const pos = src.getAttribute('position');
  if (!pos) return;
  const geo = owned?.has(src) ? src : cloneGeometryShell(src);
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos.array), 3));
  m.geometry = geo;
  owned?.add(geo);
  if (Object.keys(geo.morphAttributes).length > 0) m.updateMorphTargets();
}

const PROBE_HIDDEN = new THREE.MeshBasicMaterial({ color: '#000000', side: THREE.DoubleSide });
const PROBE_BODY = new THREE.MeshBasicMaterial({ color: '#ff00ff', toneMapped: false });
const PROBE_BASE = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, side: THREE.DoubleSide });

export function buildAvatar(
  initial: CharacterParams,
  figure: FigureId = 'a',
  legRatio: LegRatio = 'standard',
  /** Static exports keep the whole body and never run the live solvers. */
  live = true,
  /** Injected by the browser entry point; the GLB baker imports this module without Vite. */
  ClothWorker?: new () => Worker,
): AvatarRig {
  const root = new THREE.Group();
  root.name = 'avatar';
  const head = new THREE.Group();
  head.name = 'head';
  const hatAnchor = new THREE.Group();
  const glassesAnchor = new THREE.Group();
  const neckAnchor = new THREE.Group();
  const bagAnchor = new THREE.Group();
  const torsoAnchor = new THREE.Group();
  const bottomAnchor = new THREE.Group();
  const shoesAnchor = new THREE.Group();
  head.add(hatAnchor, glassesAnchor);
  root.add(head, neckAnchor, bagAnchor, torsoAnchor, bottomAnchor, shoesAnchor);
  const faceOverlay = buildFaceOverlay(initial);
  head.add(faceOverlay.root);
  // The stage podium's top surface sits at y=0.12 (see scene.ts).
  root.position.y = PODIUM_TOP;

  let character = { ...initial };
  let leg = legRatio;
  let current: LoadedFigure | null = null;
  let standY = 0;
  const footRest = new Map<string, THREE.Quaternion>();
  const heels = new THREE.Group();
  heels.name = 'pump-heels';
  root.add(heels);
  let worn: WornGarments | null = null;
  let scales: BoneScales | null = null;
  let fitCache: AccessoryFit | null = null;
  let probing = false;
  let maskedCount = 0;
  let target = poseTargets('stand');
  const now: JointAngles = poseTargets('stand');
  let gazeYaw = 0;
  let gazePitch = 0;
  let lastTickSec: number | null = null;

  const rig: AvatarRig = {
    root,
    head,
    hatAnchor,
    glassesAnchor,
    neckAnchor,
    bagAnchor,
    torsoAnchor,
    bottomAnchor,
    shoesAnchor,
    topMaterial: garmentMaterial('tee'),
    fit: () => (current ? (fitCache ??= measureFit(current)) : null),
    ready: Promise.resolve(),
    figure: () => current?.id ?? figure,
    applyPose(pose) {
      target = poseTargets(pose);
    },
    setCharacter(next) {
      character = { ...next };
      applyCharacter();
      if (current) rig.onMount?.();
    },
    setBody(fig, nextLeg) {
      leg = nextLeg;
      // Re-selecting the displayed figure also cancels a pending switch.
      figure = fig;
      if (current && current.id === fig) {
        applyCharacter();
        rig.onMount?.();
        rig.ready = Promise.resolve();
      } else {
        rig.ready = mount(fig);
      }
      return rig.ready;
    },
    setGarments(next, nextCharacter) {
      // The UI sends a fresh character even for a recolour. Recalibrating
      // would reset the moving hem and neural corrections to their rest pose.
      const sameFit =
        worn?.top === next.top &&
        worn.outer === next.outer &&
        worn.bottom === next.bottom &&
        worn.shoes === next.shoes &&
        worn.accessory === next.accessory &&
        (!nextCharacter || (Object.keys(nextCharacter) as (keyof CharacterParams)[]).every(
          (key) => character[key] === nextCharacter[key],
        ));
      worn = { ...next };
      if (!sameFit) {
        if (nextCharacter) {
          character = { ...nextCharacter };
          applyCharacter();
        } else {
          applyHeels();
        }
      }
      applyGarments();
      return !sameFit;
    },
    garmentLengths() {
      if (!current || !scales || !worn) return [];
      const lm = landmarks(character.height, leg);
      const out: GarmentLength[] = [];
      const add = (slot: GarmentLength['slot'], style: GarmentLength['style']) => {
        if (style === 'none' || !current || !scales) return;
        const y = mapSourceHeight(current.src, scales, GARMENT_HEM[style] * current.src.height);
        out.push({ slot, style, label: describeLength(y, lm) });
      };
      add('top', worn.top);
      add('outer', worn.outer);
      if (!isDress(worn.top)) add('bottom', worn.bottom);
      return out;
    },
    probeLeaks(on) {
      if (!current) return;
      probing = on;
      for (const [id, m] of current.garments) m.material = on ? (id === 'base' ? PROBE_BASE : PROBE_HIDDEN) : current.materials.get(id)!;
      for (const { mesh } of current.masked) if (mesh !== current.garments.get('base')) mesh.material = on ? PROBE_BODY : current.body;
      applyMask();
    },
    maskedTriangles: () => maskedCount,
    springState() {
      const active = current?.hemActive ? current.springs : undefined;
      return { segments: active?.segmentCount ?? 0, maxDeflectionRad: active?.maxDeflectionRad() ?? 0 };
    },
    tick,
  };

  function disposeFigure(f: LoadedFigure): void {
    // Shared asset geometries and cached textures remain intact.
    f.body.dispose();
    f.eye.dispose();
    for (const mat of f.materials.values()) mat.dispose();
    for (const geo of f.ownedGeometries) geo.dispose();
    for (const skeleton of f.skeletons) skeleton.dispose();
  }

  async function mount(fig: FigureId): Promise<void> {
    const asset = await loadFigure(fig, ClothWorker);
    if (figure !== fig) return;
    // Bind springs and compile neural fields while the WebPs are loading.
    // Only the finished rig may replace the currently displayed one.
    const loaded = prepare(fig, asset);
    const [normal, ao] = await asset.textures;
    if (figure !== fig) {
      disposeFigure(loaded);
      return;
    }
    loaded.body.normalMap = normal;
    loaded.body.aoMap = ao;
    if (current) {
      // Re-home anchors before the old figure is dropped.
      for (const a of [head, neckAnchor, bagAnchor, torsoAnchor, bottomAnchor, shoesAnchor]) root.add(a);
      root.remove(current.group);
      disposeFigure(current);
    }
    current = loaded;
    root.add(loaded.group);
    attachAnchors(loaded);
    applyCharacter();
    applyGarments();
    rig.onMount?.();
  }

  function prepare(fig: FigureId, asset: FigureAsset): LoadedFigure {
    // Clone per rig so the export path can build a throwaway rig
    // without disturbing the live one.
    const { group, skeletons } = cloneSkinned(asset.scene);
    group.name = `mannequin-${fig}`;
    group.updateMatrixWorld(true);
    const bones = new Map<string, THREE.Bone>();
    const garments = new Map<string, THREE.SkinnedMesh>();
    const materials = new Map<string, THREE.MeshPhysicalMaterial>();
    const body = new THREE.MeshPhysicalMaterial({
      name: 'mannequin',
      color: MANNEQUIN_BASE.clone(),
      roughness: 0.5,
      roughnessMap: satinRoughness(),
      metalness: 0,
      clearcoat: 0.2,
      clearcoatRoughness: 0.32,
      aoMapIntensity: 1,
      envMapIntensity: 0.75,
    });
    applySkinWrap(body);
    applySatinRoughness(body);
    const eye = eyeMaterial();
    const box = new THREE.Box3();
    let eyeBox: THREE.Box3 | null = null;
    const masked: LoadedFigure['masked'] = [];
    const ownedGeometries = new Set<THREE.BufferGeometry>();
    const neuralMeshes: THREE.SkinnedMesh[] = [];
    const mask = (m: THREE.SkinnedMesh, kind: 'body' | 'base') => {
      const full = live ? ownIndex(m, ownedGeometries) : null;
      if (full) masked.push({ mesh: m, full, cover: asset.cover[kind] });
    };
    group.traverse((o) => {
      if ((o as THREE.Bone).isBone) bones.set(o.name, o as THREE.Bone);
      const m = o as THREE.SkinnedMesh;
      if (!m.isSkinnedMesh) return;
      m.frustumCulled = false;
      // Even with culling off, Three.js skins every vertex on first draw
      // to find a sort centre. These opaque meshes only need the rest
      // centre; keep the sphere local in case a caller recomputes it.
      if (live && m.geometry.boundingSphere) m.boundingSphere = m.geometry.boundingSphere.clone();
      m.castShadow = true;
      m.receiveShadow = true;
      const matName = (m.material as THREE.Material).name;
      if (o.name.startsWith('G_') || o.parent?.name.startsWith('G_')) {
        const id = (o.name.startsWith('G_') ? o.name : o.parent!.name).slice(2);
        const mat = id === 'base' ? baseMaterial() : garmentMaterial(id, m.geometry);
        m.material = mat;
        materials.set(id, mat);
        garments.set(id, m);
        m.visible = id === 'base';
        const neuralTarget = NEURAL_CORRECTIVE_GARMENTS.has(id);
        if (asset.fitOffsets.has(id) || neuralTarget) ownPosition(m, ownedGeometries);
        if (neuralTarget) neuralMeshes.push(m);
        if (id === 'base') mask(m, 'base');
      } else if (isHairMesh(o, matName)) {
        if (Array.isArray(m.material)) {
          for (const mat of m.material) applyHairCutoutRule(mat);
        } else {
          applyHairCutoutRule(m.material);
        }
      } else {
        if (matName === 'mannequin') {
          mask(m, 'body');
          ownPosition(m, ownedGeometries);
          neuralMeshes.push(m);
        }
        m.material = matName === 'eye' ? eye : body;
        m.geometry.computeBoundingBox();
        const b = m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld);
        box.union(b);
        if (matName === 'eye') eyeBox = b;
      }
    });
    const bone = (n: string) => {
      const b = bones.get(n);
      if (!b) throw new Error(`mannequin bone missing: ${n}`);
      return b;
    };
    const wp = (n: string) => bone(n).getWorldPosition(new THREE.Vector3());
    const height = box.max.y;
    const hand = wp('leftHand');
    const lower = wp('leftLowerArm');
    const upper = wp('leftUpperArm');
    const src: SourceJoints = {
      height,
      ankle: wp('leftFoot').y,
      knee: wp('leftLowerLeg').y,
      hipJoint: wp('leftUpperLeg').y,
      spine: wp('spine').y,
      shoulderJoint: upper.y,
      head: wp('head').y,
      crotch: CROTCH_FRAC[fig] * height,
      upperArmLen: upper.distanceTo(lower),
      // forearm + hand (wrist to fingertip ≈ 0.096 H)
      lowerArmLen: lower.distanceTo(hand) + 0.096 * height,
    };
    const abd = (side: 'left' | 'right') => {
      const d = wp(`${side}LowerArm`).sub(wp(`${side}UpperArm`));
      return Math.atan2(Math.abs(d.x), -d.y);
    };
    const loaded: LoadedFigure = {
      id: fig,
      group,
      skeletons,
      bones,
      src,
      joints: {
        lua: makeJoint(bone('leftUpperArm')),
        rua: makeJoint(bone('rightUpperArm')),
        lla: makeJoint(bone('leftLowerArm')),
        rla: makeJoint(bone('rightLowerArm')),
        head: makeJoint(bone('head')),
      },
      restAbd: { l: abd('left'), r: abd('right') },
      body,
      eye,
      garments,
      materials,
      masked,
      ownedGeometries,
      fitFields: asset.fitOffsets,
    };
    if (live) {
      loaded.springs = attachSprings(group, bones, garments, height, ownedGeometries);
      loaded.neural = createNeuralCorrectiveRuntime(neuralMeshes, bones, asset.neuralCache);
    }
    (loaded as LoadedFigure & { eyeBox: THREE.Box3 | null; box: THREE.Box3 }).eyeBox = eyeBox;
    (loaded as LoadedFigure & { box: THREE.Box3 }).box = box;
    return loaded;
  }

  function layoutFaceOverlay(eye: THREE.Box3, hb: THREE.Vector3): void {
    // The GLB stores both eyeballs in one primitive. Their centers sit at
    // about 37% of the combined width out from the midline; measuring the
    // box keeps the overlay aligned across figures A/B.
    const width = eye.max.x - eye.min.x;
    const centerX = width * 0.367;
    const centerY = (eye.min.y + eye.max.y) / 2 - hb.y;
    const centerZ = (eye.min.z + eye.max.z) / 2 - hb.z;
    const scale = THREE.MathUtils.clamp(width / 0.0898, 0.9, 1.1);
    faceOverlay.eyeL.group.position.set(-centerX, centerY, centerZ);
    faceOverlay.eyeR.group.position.set(centerX, centerY, centerZ);
    faceOverlay.eyeL.group.scale.setScalar(scale);
    faceOverlay.eyeR.group.scale.setScalar(scale);
  }

  function refreshFaceOverlay(): void {
    faceOverlay.hairMat.color.set(character.hairColor);
    faceOverlay.irisMat.color.set(character.eyeColor);
    if (faceOverlay.style !== character.hairStyle) {
      faceOverlay.root.remove(faceOverlay.hair);
      disposeTreeGeometry(faceOverlay.hair);
      faceOverlay.hair = buildHairOverlay(character.hairStyle, faceOverlay.hairMat);
      faceOverlay.root.add(faceOverlay.hair);
      faceOverlay.style = character.hairStyle;
    }
  }

  function attachAnchors(f: LoadedFigure): void {
    // Anchors are placed at rest (identity root, unscaled bones) in
    // world space and then attached, so they inherit pose and
    // calibration from their bone.
    const g = f.group;
    const saved = { p: root.position.clone(), q: root.quaternion.clone(), s: root.scale.clone() };
    root.position.set(0, 0, 0);
    root.quaternion.identity();
    root.scale.set(1, 1, 1);
    g.position.set(0, 0, 0);
    g.scale.set(1, 1, 1);
    for (const b of f.bones.values()) b.scale.set(1, 1, 1);
    for (const j of Object.values(f.joints)) j.bone.quaternion.copy(j.rest);
    footRest.clear();
    for (const n of FOOT_BONES) {
      const bone = f.bones.get(n);
      if (bone) footRest.set(n, bone.quaternion.clone());
    }
    root.updateMatrixWorld(true);
    const ext = f as LoadedFigure & { eyeBox: THREE.Box3 | null; box: THREE.Box3 };
    const body = restPositions(bodyMeshes(f.group));
    const headBone = f.bones.get('head')!;
    const hb = headBone.getWorldPosition(new THREE.Vector3());
    const eye = ext.eyeBox ?? new THREE.Box3(new THREE.Vector3(-0.04, hb.y + 0.09, hb.z + 0.05), new THREE.Vector3(0.04, hb.y + 0.11, hb.z + 0.09));
    const place = (a: THREE.Object3D, parent: THREE.Object3D, x: number, y: number, z: number) => {
      root.add(a);
      a.position.set(x, y, z);
      a.quaternion.identity();
      a.scale.set(1, 1, 1);
      a.updateMatrixWorld(true);
      parent.attach(a);
    };
    place(head, headBone, 0, hb.y, hb.z);
    // hat and glasses are children of head: local offsets
    // The hats were modelled on a cranium centred 0.12 m below the
    // anchor with radii (0.079, 0.072, 0.096); fit that to this head.
    const top = ext.box.max.y;
    const sliceY = top - 0.08;
    const cran = slice(body, sliceY, 0.01, 0.12);
    const crz = (cran.maxZ - cran.minZ) / 2;
    const sx = (cran.maxX + 0.003) / 0.079;
    const sy = (top - sliceY + 0.003) / 0.072;
    const sz = (crz + 0.003) / 0.096;
    hatAnchor.scale.set(sx, sy, sz);
    hatAnchor.position.set(0, sliceY - hb.y + 0.12 * sy, (cran.minZ + cran.maxZ) / 2 - hb.z + 0.002 * sz);
    glassesAnchor.position.set(0, (eye.min.y + eye.max.y) / 2 - hb.y, eye.max.z - hb.z + 0.006);
    layoutFaceOverlay(eye, hb);
    const neck = f.bones.get('neck')!.getWorldPosition(new THREE.Vector3());
    place(neckAnchor, f.bones.get('upperChest')!, 0, neck.y - 0.005, neck.z + 0.005);
    const hips = f.bones.get('hips')!.getWorldPosition(new THREE.Vector3());
    place(bagAnchor, f.bones.get('hips')!, hips.x, hips.y, hips.z);
    place(torsoAnchor, f.bones.get('chest')!, 0, f.bones.get('chest')!.getWorldPosition(new THREE.Vector3()).y, 0);
    place(bottomAnchor, f.bones.get('hips')!, 0, hips.y, 0);
    place(shoesAnchor, g, 0, 0, 0);
    fitCache = null;
    root.position.copy(saved.p);
    root.quaternion.copy(saved.q);
    root.scale.copy(saved.s);
  }

  /** Body and worn-cloth surfaces as they stand now (calibrated,
   *  posed, morphed), in the avatar root's frame, for fitting
   *  accessories that drape over them. */
  function measureFit(f: LoadedFigure): AccessoryFit {
    root.updateMatrixWorld(true);
    const body = posedSurface(bodyMeshes(f.group), root);
    const clothes = posedSurface([...f.garments.values()].filter((m) => m.visible), root);
    const at = (name: string) => root.worldToLocal(f.bones.get(name)!.getWorldPosition(new THREE.Vector3()));
    const neck = at('neck');
    const hips = at('hips');
    const shoulderX = at('leftUpperArm').x * 0.75;
    // Just above the neck joint, clear of the shoulders and under the chin.
    const neckRing = slice(body.pos, neck.y + 0.03, 0.006, 0.08, frontOf(body, 0, neck.y, 0.02) + 0.008);
    // The front surface over whatever is worn. The search widens where
    // the mesh is sparse; a hit far behind the body means it only
    // found the back, so it widens further.
    const frontZ = (x: number, y: number) => {
      for (const r of [0.012, 0.024, 0.04]) {
        const z = Math.max(frontOf(body, x, y, r), frontOf(clothes, x, y, r));
        if (z > neck.z - 0.04) return z;
      }
      return neck.z + 0.06;
    };
    const into = (a: THREE.Object3D) => (v: THREE.Vector3) => a.worldToLocal(root.localToWorld(v.clone()));
    return {
      frontZ,
      toNeck: into(neckAnchor),
      toBag: into(bagAnchor),
      neck: {
        y: neck.y + 0.03,
        z: (neckRing.minZ + neckRing.maxZ) / 2,
        rx: Math.max(-neckRing.minX, neckRing.maxX),
        rz: (neckRing.maxZ - neckRing.minZ) / 2,
      },
      neckY: neck.y,
      hipsY: hips.y,
      shoulderTopY: topOf(body, shoulderX, neck.y + 0.02),
    };
  }

  function applyCharacter(): void {
    if (!current) return;
    const f = current;
    const s = solveBoneScales(f.src, character.height, leg);
    scales = s;
    const b = (n: string) => f.bones.get(n);
    f.group.scale.setScalar(s.root);
    // Feet stay on the floor: the pelvis rises by the leg change.
    const hipT = landmarks(character.height, leg).crotch + (f.src.hipJoint - f.src.crotch) * s.root;
    fitCache = null;
    standY = hipT - f.src.hipJoint * s.root;
    f.group.position.y = standY;
    for (const side of ['left', 'right']) {
      b(`${side}UpperLeg`)?.scale.setScalar(s.upperLeg);
      b(`${side}LowerLeg`)?.scale.setScalar(s.lowerLeg);
      b(`${side}Foot`)?.scale.setScalar(s.foot);
      b(`${side}Shoulder`)?.scale.setScalar(s.shoulder);
      b(`${side}UpperArm`)?.scale.setScalar(s.upperArm);
      b(`${side}LowerArm`)?.scale.setScalar(s.lowerArm);
      b(`${side}Hand`)?.scale.setScalar(s.hand);
    }
    b('spine')?.scale.setScalar(s.spine);
    b('neck')?.scale.setScalar(s.neck);
    b('head')?.scale.setScalar(s.head);
    // The satin finish takes a hint of the chosen tone; the sclerae stay
    // warm white so the overlay irises read as eyes rather than sockets.
    f.body.color.copy(MANNEQUIN_BASE).lerp(new THREE.Color(skinColorForTone(character.skinTone)), 0.55);
    refreshFaceOverlay();
    // Restore the last clean bind positions before recalibrating. Otherwise
    // the corrective pass already applied this frame would be captured as
    // the new baseline on every pose/character refresh and accumulate.
    f.neural?.reset();
    applyFitOffsets();
    f.neural?.captureBasePositions();
    applyHeels();
    root.updateMatrixWorld(true);
    if (f.hemActive) f.springs?.reset();
  }

  /** Shift clothing vertices along body normals in proportion to
   *  regional body-shape changes (backlog #12). */
  function applyFitOffsets(): void {
    if (!current || !scales) return;
    for (const [id, field] of current.fitFields) {
      const m = current.garments.get(id);
      if (!m) continue;
      const pos = m.geometry.getAttribute('position') as THREE.BufferAttribute;
      const offsets = computePartOffsets(character, scales, field.isOuter);
      applyFitField(field, offsets, pos.array as Float32Array);
      pos.needsUpdate = true;
    }
  }

  /** Pumps raise the heel: the feet flex at the ankle with the toes
   *  flat, the figure rises so the balls of the feet stay on the
   *  floor, and a heel post fills the gap under each heel. */
  function applyHeels(): void {
    if (!current) return;
    const f = current;
    for (const [n, q] of footRest) f.bones.get(n)?.quaternion.copy(q);
    f.group.position.y = standY;
    for (const c of [...heels.children]) {
      heels.remove(c);
      (c as THREE.Mesh).geometry.dispose();
    }
    const mat = f.materials.get('shoesLow');
    if (!worn || worn.shoes !== 'pumps' || !mat) return;
    root.updateMatrixWorld(true);
    const ball = (side: string) => f.bones.get(`${side}Toes`)!.getWorldPosition(new THREE.Vector3()).y;
    const before = ball('left') + ball('right');
    const across = new THREE.Vector3(1, 0, 0).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
    const flex = (bone: THREE.Bone, angle: number) => {
      const parentQ = bone.parent!.getWorldQuaternion(new THREE.Quaternion()).invert();
      bone.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(across.clone().applyQuaternion(parentQ), angle));
      bone.updateMatrixWorld(true);
    };
    for (const side of ['left', 'right']) {
      flex(f.bones.get(`${side}Foot`)!, PUMP_FLEX);
      flex(f.bones.get(`${side}Toes`)!, -PUMP_FLEX);
    }
    const drop = (before - ball('left') - ball('right')) / 2;
    f.group.position.y = standY + drop / root.getWorldScale(new THREE.Vector3()).y;
    root.updateMatrixWorld(true);
    // Each post stands under the back of the posed shoe's sole.
    const shoe = f.garments.get('shoesLow')!;
    const pos = shoe.geometry.getAttribute('position');
    const toRoot = root.matrixWorld.clone().invert();
    const pts = new Float64Array(pos.count * 3);
    const sample = createPoseSampler();
    sample(shoe, shoe.matrixWorld, (v, i) => v.applyMatrix4(toRoot).toArray(pts, 3 * i));
    for (const side of ['left', 'right']) {
      const fx = root.worldToLocal(f.bones.get(`${side}Foot`)!.getWorldPosition(new THREE.Vector3())).x;
      let back = Infinity;
      for (let i = 0; i < pts.length; i += 3) {
        if (Math.abs(pts[i] - fx) < 0.06) back = Math.min(back, pts[i + 2]);
      }
      let top = -1;
      for (let i = 0; i < pts.length; i += 3) {
        if (Math.abs(pts[i] - fx) >= 0.06 || pts[i + 2] >= back + 0.03) continue;
        if (top < 0 || pts[i + 1] < pts[top + 1]) top = i;
      }
      if (top < 0 || pts[top + 1] < 0.01) continue;
      const height = pts[top + 1] + 0.004;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.005, height, 14), mat);
      post.position.set(pts[top], height / 2, back + 0.016);
      post.castShadow = true;
      heels.add(post);
    }
  }

  /** Pack only the drawn triangles into the front of the index buffer,
   *  keeping the original order. The base layer itself is always
   *  drawn whole (LEGAL-ETHICS J-10). The probe draws the opposite
   *  body triangles and marks the covered base-layer vertices. */
  function applyMask(): void {
    if (!current) return;
    const active = [...current.garments].filter(([, g]) => g.visible).map(([id]) => id);
    const key = active.join('/');
    if (!probing && current.maskKey === key) return;
    current.maskKey = probing ? undefined : key;
    if (!probing) maskedCount = 0;
    for (const { mesh, full, cover } of current.masked) {
      const isBase = mesh === current.garments.get('base');
      if (isBase && !probing) continue;
      const count = mesh.geometry.getAttribute('position').count;
      const covered = new Uint8Array(count);
      for (const id of active) {
        const flags = cover.get(id);
        if (flags) for (let i = 0; i < count; i++) covered[i] |= flags[i];
      }
      if (isBase) {
        const color = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) if (covered[i]) color.set([0, 1, 1], 3 * i);
        mesh.geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
        continue;
      }
      const index = mesh.geometry.index!;
      const out = index.array;
      let used = 0;
      for (let t = 0; t < full.length; t += 3) {
        const a = full[t], b = full[t + 1], c = full[t + 2];
        const hidden = covered[a] && covered[b] && covered[c];
        if (probing ? !hidden : hidden) continue;
        out[used++] = a;
        out[used++] = b;
        out[used++] = c;
      }
      if (!probing) maskedCount += (full.length - used) / 3;
      mesh.geometry.setDrawRange(0, used);
      index.clearUpdateRanges();
      if (used) {
        index.addUpdateRange(0, used);
        index.needsUpdate = true;
      }
    }
  }

  function applyGarments(): void {
    if (!current || !worn) return;
    const show = new Set<string>(['base', worn.top]);
    if (worn.outer !== 'none') show.add(worn.outer);
    if (!isDress(worn.top) && worn.bottom !== 'none') show.add(worn.bottom);
    const shoe = worn.shoes === 'sneakers' ? 'sneakers' : worn.shoes === 'boots' ? 'boots' : 'shoesLow';
    show.add(shoe);
    let hemActive = false;
    for (const [id, m] of current.garments) {
      m.visible = show.has(id);
      if (m.visible && isFlowingHemGarment(id)) hemActive = true;
      if (m.morphTargetInfluences) m.morphTargetInfluences[0] = worn.outer !== 'none' && TOP_IDS.has(id) ? 1 : 0;
    }
    if (current.springs && hemActive !== current.hemActive) {
      current.hemActive = hemActive;
      // Only flowing garments use these bones. Freeze their world positions
      // too so an unworn hem cannot trigger the shadow motion gate.
      for (const bone of current.springs.bones.values()) {
        bone.matrixAutoUpdate = hemActive;
        bone.matrixWorldAutoUpdate = hemActive;
      }
      if (hemActive) {
        // Resume at the current pose, not where the last skirt was removed.
        root.updateMatrixWorld(true);
        current.springs.reset();
      }
    }
    const color = (id: string, c: string) => {
      const mat = current!.materials.get(id);
      if (!mat) return;
      mat.color.set(c);
      mat.sheenColor.set(c).lerp(new THREE.Color('#ffffff'), 0.35);
    };
    color(worn.top, worn.topColor);
    // The open armholes reveal the opaque lining when the arms lift.
    current.materials.get('base')?.color.set(isDress(worn.top) ? worn.topColor : BASE_COLOR);
    if (worn.outer !== 'none') color(worn.outer, worn.outerColor);
    if (worn.bottom !== 'none') color(worn.bottom, worn.bottomColor);
    color(shoe, worn.shoeColor);
    fitCache = null;
    applyMask();
    const shoeMat = current.materials.get('shoesLow');
    if (shoeMat) {
      // Pumps are patent; flats are a softer leather.
      const pumps = worn.shoes === 'pumps';
      shoeMat.roughness = pumps ? 0.16 : FABRIC.shoesLow.roughness;
      shoeMat.clearcoat = pumps ? 1 : (FABRIC.shoesLow.clearcoat ?? 0);
    }
    const top = current.materials.get(worn.top);
    if (top) rig.topMaterial = top;
  }

  const tickHeadPos = new THREE.Vector3();
  const tickGazeDiff = new THREE.Vector3();
  function easeVec3(a: Vec3, b: Vec3, k: number): void {
    a[0] += (b[0] - a[0]) * k;
    a[1] += (b[1] - a[1]) * k;
    a[2] += (b[2] - a[2]) * k;
  }

  function tick(timeSec: number, gazeTarget?: THREE.Vector3, worldRoot: THREE.Object3D = root): void {
    if (!current) {
      worldRoot.updateMatrixWorld(true);
      return;
    }
    const k = 0.12;
    easeVec3(now.ls, target.ls, k);
    easeVec3(now.rs, target.rs, k);
    easeVec3(now.le, target.le, k);
    easeVec3(now.re, target.re, k);
    easeVec3(now.head, target.head, k);
    const j = current.joints;
    // Breathing and a slow weight shift keep the figure alive.
    const breathPhase = Math.sin(timeSec * 1.6);
    const breath = breathPhase * 0.012;
    setJoint(j.lua, now.ls[0], 0, now.ls[2] - current.restAbd.l + breath);
    setJoint(j.rua, now.rs[0], 0, -(now.rs[2] - current.restAbd.r + breath));
    setJoint(j.lla, now.le[0], 0, 0);
    setJoint(j.rla, now.re[0], 0, 0);
    if (gazeTarget) {
      head.getWorldPosition(tickHeadPos);
      tickGazeDiff.copy(gazeTarget).sub(tickHeadPos);
      const yaw = THREE.MathUtils.clamp(Math.atan2(tickGazeDiff.x, tickGazeDiff.z), -0.45, 0.45);
      const pitch = THREE.MathUtils.clamp(
        -Math.atan2(tickGazeDiff.y, Math.hypot(tickGazeDiff.x, tickGazeDiff.z)),
        -0.2,
        0.2,
      );
      gazeYaw += (yaw * 0.6 - gazeYaw) * 0.05;
      gazePitch += (pitch * 0.5 - gazePitch) * 0.05;
    } else {
      gazeYaw *= 0.95;
      gazePitch *= 0.95;
    }
    setJoint(j.head, now.head[0] + gazePitch, now.head[1] + gazeYaw, now.head[2]);
    // The head already turns toward the camera; the irises add only the
    // small residual movement, which keeps eye contact without a doll stare.
    faceOverlay.eyeL.iris.rotation.set(-gazePitch * 0.28, gazeYaw * 0.34, 0);
    faceOverlay.eyeR.iris.rotation.set(-gazePitch * 0.28, gazeYaw * 0.34, 0);
    const dt = lastTickSec === null ? 0 : timeSec - lastTickSec;
    lastTickSec = timeSec;
    current.neural?.apply({
      leftShoulderFlex: now.ls[0],
      leftShoulderAbduction: now.ls[2] - current.restAbd.l,
      leftElbowFlexion: -now.le[0],
      rightShoulderFlex: now.rs[0],
      rightShoulderAbduction: now.rs[2] - current.restAbd.r,
      rightElbowFlexion: -now.re[0],
      breath: breathPhase,
    }, dt);
    current.group.rotation.y = Math.sin(timeSec * 0.31) * 0.015;
    worldRoot.updateMatrixWorld(true);
    if (current.hemActive) current.springs?.step(dt);
  }

  rig.ready = mount(figure);
  return rig;
}

function baseMaterial(): THREE.MeshPhysicalMaterial {
  const maps = fabricMaps({ roughness: 0.8, sheen: 0, sheenRoughness: 0.5, repeat: 16, bump: 0.2 });
  return new THREE.MeshPhysicalMaterial({
    name: 'base',
    color: BASE_COLOR,
    // Share the sneaker program without adding a pattern to the base.
    map: neutralMap,
    roughnessMap: neutralMap,
    bumpMap: maps.bump,
    bumpScale: 0.2,
    roughness: 0.78,
    sheen: 0.4,
    sheenRoughness: 0.7,
    sheenColor: new THREE.Color('#6b6560'),
    envMapIntensity: 0.4,
    side: THREE.DoubleSide,
  });
}

/** Keep one bone texture per glTF skin, never shared across avatar rigs.
 *  Object3D.clone keeps the original skeleton, so rebind to cloned bones. */
function cloneSkinned(src: THREE.Object3D): { group: THREE.Group; skeletons: THREE.Skeleton[] } {
  const map = new Map<THREE.Object3D, THREE.Object3D>();
  const skins = new Map<THREE.Skeleton, THREE.Skeleton>();
  const clone = src.clone(true);
  const a: THREE.Object3D[] = [];
  const b: THREE.Object3D[] = [];
  src.traverse((o) => a.push(o));
  clone.traverse((o) => b.push(o));
  a.forEach((o, i) => map.set(o, b[i]));
  clone.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isSkinnedMesh) return;
    const sk = m.skeleton;
    let local = skins.get(sk);
    if (!local) {
      const bones = sk.bones.map((bone) => map.get(bone) as THREE.Bone);
      local = new THREE.Skeleton(bones, sk.boneInverses.map((inverse) => inverse.clone()));
      skins.set(sk, local);
    }
    m.bind(local, m.bindMatrix);
  });
  return { group: clone as THREE.Group, skeletons: [...skins.values()] };
}
