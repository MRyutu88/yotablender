// FBX reader (binary 7.x, including the 64-bit 7500+ layout, and ASCII 7.x).
//
// Only what the app can use, like the glTF reader: mesh geometry (polygons of any size, and
// 2-corner polygons as loose edges), the first UV set, the first color set, material slots with
// diffuse color / opacity / shininess and the diffuse texture (embedded or by file name). The
// model tree is flattened: each model with a mesh becomes one object with its world transform
// (pivots, pre/post rotation and geometric offsets included) baked in. The file's axes
// (GlobalSettings) are converted to Z-up and its unit to meters, the way Blender's importer
// does. Animation, skins and blend shapes are ignored (and reported).

import { unzlibSync } from 'fflate';
import { identity, invert, multiply, transformPoint, translation, type Mat4 } from '../math/mat4';
import { base64ToBytes } from './png';
import type { MtlMaterial, ObjObject } from './obj';

export interface FbxScene {
  objects: ObjObject[];
  /** Materials keyed by name (`ObjObject.faceMaterials`); `map` is a key into `images` or a file name. */
  materials: MtlMaterial[];
  /** Embedded textures (`Video` content), by the keys used in `materials[].map`. */
  images: Record<string, Uint8Array>;
  warnings: string[];
}

export class FbxError extends Error {}

type Prop = number | bigint | string | boolean | number[] | Uint8Array;
export interface FbxNode {
  name: string;
  props: Prop[];
  children: FbxNode[];
}

const BINARY_MAGIC = 'Kaydara FBX Binary';

/** Parses an FBX file into its node tree (binary or ASCII), with the file's version. */
export function parseFbxNodes(bytes: Uint8Array): { version: number; nodes: FbxNode[] } {
  const head = new TextDecoder().decode(bytes.subarray(0, BINARY_MAGIC.length));
  if (head === BINARY_MAGIC) return parseBinary(bytes);
  const text = new TextDecoder().decode(bytes);
  if (!/FBXHeaderExtension|Objects\s*:|^\s*;\s*FBX/m.test(text))
    throw new FbxError('That is not an FBX file');
  const nodes = parseAscii(text);
  const v = child(child(find(nodes, 'FBXHeaderExtension'), 'FBXVersion'))?.props[0];
  return { version: Number(v ?? 0), nodes };
}

// --- binary ----------------------------------------------------------------------------

function parseBinary(bytes: Uint8Array): { version: number; nodes: FbxNode[] } {
  if (bytes.length < 27) throw new FbxError('That FBX file is cut short');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(23, true);
  const wide = version >= 7500;
  const utf8 = new TextDecoder();
  let pos = 27;
  const need = (n: number) => {
    if (pos + n > bytes.length) throw new FbxError('That FBX file is cut short');
  };
  const u64 = (o: number) => Number(dv.getBigUint64(o, true));

  const readArray = (type: string): number[] => {
    need(12);
    const len = dv.getUint32(pos, true),
      enc = dv.getUint32(pos + 4, true),
      clen = dv.getUint32(pos + 8, true);
    pos += 12;
    need(clen);
    let raw = bytes.subarray(pos, pos + clen);
    pos += clen;
    if (enc === 1) {
      try {
        raw = unzlibSync(raw);
      } catch {
        throw new FbxError('That FBX file has damaged data');
      }
    }
    const size = { f: 4, d: 8, l: 8, i: 4, b: 1 }[type]!;
    if (raw.length < len * size) throw new FbxError('That FBX file has damaged data');
    const a = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const out = new Array<number>(len);
    for (let k = 0; k < len; k++) {
      const o = k * size;
      out[k] =
        type === 'f'
          ? a.getFloat32(o, true)
          : type === 'd'
            ? a.getFloat64(o, true)
            : type === 'l'
              ? Number(a.getBigInt64(o, true))
              : type === 'i'
                ? a.getInt32(o, true)
                : a.getUint8(o);
    }
    return out;
  };

  const readProp = (): Prop => {
    need(1);
    const t = String.fromCharCode(bytes[pos++]);
    switch (t) {
      case 'Y':
        need(2);
        return ((pos += 2), dv.getInt16(pos - 2, true));
      case 'C':
        need(1);
        return bytes[pos++] !== 0;
      case 'I':
        need(4);
        return ((pos += 4), dv.getInt32(pos - 4, true));
      case 'F':
        need(4);
        return ((pos += 4), dv.getFloat32(pos - 4, true));
      case 'D':
        need(8);
        return ((pos += 8), dv.getFloat64(pos - 8, true));
      case 'L':
        need(8);
        return ((pos += 8), dv.getBigInt64(pos - 8, true));
      case 'f':
      case 'd':
      case 'l':
      case 'i':
      case 'b':
        return readArray(t);
      case 'S':
      case 'R': {
        need(4);
        const len = dv.getUint32(pos, true);
        pos += 4;
        need(len);
        const data = bytes.subarray(pos, pos + len);
        pos += len;
        return t === 'S' ? utf8.decode(data) : data;
      }
      default:
        throw new FbxError('That FBX file has damaged data');
    }
  };

  const readNode = (depth: number): FbxNode | null => {
    const hdr = wide ? 25 : 13;
    need(hdr);
    const end = wide ? u64(pos) : dv.getUint32(pos, true);
    const numProps = wide ? u64(pos + 8) : dv.getUint32(pos + 4, true);
    const nameLen = bytes[pos + hdr - 1];
    pos += hdr;
    if (end === 0) return null;
    if (end > bytes.length || end < pos || depth > 64) throw new FbxError('That FBX file has damaged data');
    need(nameLen);
    const name = utf8.decode(bytes.subarray(pos, pos + nameLen));
    pos += nameLen;
    const props: Prop[] = [];
    for (let k = 0; k < numProps; k++) props.push(readProp());
    const children: FbxNode[] = [];
    while (pos < end) {
      const c = readNode(depth + 1);
      if (!c) break;
      children.push(c);
    }
    pos = end;
    return { name, props, children };
  };

  const nodes: FbxNode[] = [];
  while (pos < bytes.length) {
    const n = readNode(0);
    if (!n) break;
    nodes.push(n);
  }
  return { version, nodes };
}

// --- ASCII -----------------------------------------------------------------------------

type Tok =
  | { t: 'key' | 'str' | 'word'; v: string }
  | { t: 'num'; v: number | bigint }
  | { t: '{' | '}' | ',' | '*' | 'eof' };

function parseAscii(text: string): FbxNode[] {
  let i = 0;
  const n = text.length;
  let peeked: Tok | null = null;
  const lex = (): Tok => {
    for (;;) {
      while (i < n && /\s/.test(text[i])) i++;
      if (text[i] === ';') {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      break;
    }
    if (i >= n) return { t: 'eof' };
    const c = text[i];
    if (c === '{' || c === '}' || c === ',') return (i++, { t: c });
    if (c === '"') {
      const e = text.indexOf('"', i + 1);
      const v = text.slice(i + 1, e < 0 ? n : e);
      i = e < 0 ? n : e + 1;
      return { t: 'str', v: v.replace(/&quot;/g, '"') };
    }
    if (c === '*') {
      i++;
      while (i < n && /\d/.test(text[i])) i++;
      return { t: '*' };
    }
    if (/[-+.\d]/.test(c)) {
      const s = i;
      while (i < n && /[-+.\deE]/.test(text[i])) i++;
      const raw = text.slice(s, i);
      const v = /^-?\d{16,}$/.test(raw) ? BigInt(raw) : Number(raw);
      return { t: 'num', v };
    }
    const s = i;
    while (i < n && /[^\s:,{}";]/.test(text[i])) i++;
    if (i === s) return (i++, lex());
    const word = text.slice(s, i);
    let j = i;
    while (j < n && (text[j] === ' ' || text[j] === '\t')) j++;
    if (text[j] === ':') {
      i = j + 1;
      return { t: 'key', v: word };
    }
    return { t: 'word', v: word };
  };
  const peek = () => (peeked ??= lex());
  const take = () => {
    const t = peek();
    peeked = null;
    return t;
  };
  const isValue = (t: Tok) => t.t === 'str' || t.t === 'num' || t.t === 'word' || t.t === '*';

  const node = (name: string, depth: number): FbxNode => {
    const out: FbxNode = { name, props: [], children: [] };
    let array = false;
    if (peek().t === ',') take(); // "Content: ,"
    while (isValue(peek())) {
      const t = take();
      if (t.t === '*') array = true;
      else out.props.push((t as { v: Prop }).v);
      if (peek().t !== ',') break;
      take();
    }
    if (peek().t === '{') {
      take();
      for (;;) {
        const t = take();
        if (t.t === '}' || t.t === 'eof') break;
        if (t.t === 'key' && depth < 64) out.children.push(node(t.v, depth + 1));
      }
    }
    // "Vertices: *24 { a: 1,2,3,... }": the values live in the "a" child.
    if (array) {
      const a = out.children.find((c) => c.name === 'a');
      out.props = [(a?.props ?? []).map(Number)];
      out.children = out.children.filter((c) => c !== a);
    }
    return out;
  };

  const nodes: FbxNode[] = [];
  for (;;) {
    const t = take();
    if (t.t === 'eof') break;
    if (t.t === 'key') nodes.push(node(t.v, 0));
  }
  return nodes;
}

// --- scene -----------------------------------------------------------------------------

const find = (nodes: FbxNode[] | undefined, name: string) => nodes?.find((c) => c.name === name);
const child = (n: FbxNode | undefined, name?: string) =>
  name === undefined ? n : n?.children.find((c) => c.name === name);
const str = (n: FbxNode | undefined) => (typeof n?.props[0] === 'string' ? (n.props[0] as string) : '');
const nums = (n: FbxNode | undefined): number[] => {
  const p = n?.props[0];
  if (Array.isArray(p)) return p;
  // Old-style inline lists ("Vertices: 1,2,3"), or the same values spread over the props.
  return n ? n.props.filter((x) => typeof x === 'number' || typeof x === 'bigint').map(Number) : [];
};
const idOf = (p: Prop | undefined) => String(p);
/** "Name\0\x01Class" (binary) or "Class::Name" (ASCII) → "Name". */
function nameOf(p: Prop | undefined): string {
  const s = typeof p === 'string' ? p : '';
  const z = s.indexOf('\0\x01');
  if (z >= 0) return s.slice(0, z);
  const c = s.indexOf('::');
  return c >= 0 ? s.slice(c + 2) : s;
}
/** Properties70 → name → values. */
function props70(n: FbxNode | undefined): Map<string, Prop[]> {
  const out = new Map<string, Prop[]>();
  for (const p of child(n, 'Properties70')?.children ?? [])
    if (p.name === 'P' && typeof p.props[0] === 'string') out.set(p.props[0], p.props.slice(4));
  return out;
}
const vec3 = (m: Map<string, Prop[]>, key: string, def: number[]): number[] => {
  const v = m.get(key);
  return v && v.length >= 3 ? v.slice(0, 3).map(Number) : def;
};
const num = (m: Map<string, Prop[]>, key: string, def: number): number => {
  const v = m.get(key)?.[0];
  return v === undefined ? def : Number(v);
};

export function parseFbx(bytes: Uint8Array): FbxScene {
  const { version, nodes } = parseFbxNodes(bytes);
  if (version && version < 7000)
    throw new FbxError('That FBX file is too old (before FBX 2011). Export it again as FBX 7.x.');
  const objectsNode = find(nodes, 'Objects');
  if (!objectsNode) throw new FbxError('That FBX file has no scene data');
  const warnings: string[] = [];

  // Axes and unit (GlobalSettings), as Blender reads them.
  const gs = props70(find(nodes, 'GlobalSettings'));
  const up = num(gs, 'UpAxis', 1),
    upSign = num(gs, 'UpAxisSign', 1),
    front = num(gs, 'FrontAxis', 2),
    frontSign = num(gs, 'FrontAxisSign', 1),
    coord = num(gs, 'CoordAxis', 0),
    coordSign = num(gs, 'CoordAxisSign', 1);
  const unit = num(gs, 'UnitScaleFactor', 1) / 100;
  // Right → +X, up → +Z, front → -Y (so the default Y-up file maps (x, y, z) to (x, -z, y)).
  const axes = new Float64Array(16);
  axes[15] = 1;
  const valid = new Set([up, front, coord]).size === 3 && [up, front, coord].every((a) => a >= 0 && a <= 2);
  const [cA, fA, uA] = valid ? [coord, front, up] : [0, 2, 1];
  axes[cA * 4 + 0] = (coordSign < 0 ? -1 : 1) * unit;
  axes[fA * 4 + 1] = -(frontSign < 0 ? -1 : 1) * unit;
  axes[uA * 4 + 2] = (upSign < 0 ? -1 : 1) * unit;

  // Objects by id.
  const geoms = new Map<string, FbxNode>();
  const models = new Map<string, FbxNode>();
  const mats = new Map<string, FbxNode>();
  const textures = new Map<string, FbxNode>();
  const videos = new Map<string, FbxNode>();
  let rigged = false,
    curves = false;
  for (const o of objectsNode.children) {
    const id = idOf(o.props[0]);
    const cls = typeof o.props[2] === 'string' ? o.props[2] : '';
    if (o.name === 'Geometry') {
      if (cls === 'Mesh') geoms.set(id, o);
      else if (cls === 'Shape') rigged = true;
      else if (cls) curves = true;
    } else if (o.name === 'Model') models.set(id, o);
    else if (o.name === 'Material') mats.set(id, o);
    else if (o.name === 'Texture') textures.set(id, o);
    else if (o.name === 'Video') videos.set(id, o);
    else if (o.name === 'Deformer') rigged = true;
    else if (o.name === 'AnimationCurve' && nums(child(o, 'KeyTime')).length > 1) rigged = true;
  }

  // Connections: child → parent ("OO"), or child → parent's property ("OP").
  const geomOf = new Map<string, string>();
  const parentOf = new Map<string, string>();
  const matsOf = new Map<string, string[]>();
  const texOf = new Map<string, { id: string; prop: string }[]>();
  const videoOf = new Map<string, string>();
  for (const c of find(nodes, 'Connections')?.children ?? []) {
    if (c.name !== 'C') continue;
    const [kind, a, b, prop] = c.props;
    const from = idOf(a),
      to = idOf(b);
    if (kind !== 'OO' && kind !== 'OP') continue;
    if (geoms.has(from) && models.has(to)) geomOf.set(to, from);
    else if (models.has(from) && models.has(to)) parentOf.set(from, to);
    else if (mats.has(from) && models.has(to)) matsOf.set(to, [...(matsOf.get(to) ?? []), from]);
    else if (textures.has(from) && mats.has(to))
      texOf.set(to, [...(texOf.get(to) ?? []), { id: from, prop: typeof prop === 'string' ? prop : '' }]);
    else if (videos.has(from) && textures.has(to)) videoOf.set(to, from);
  }

  // Materials (unique names) and their diffuse textures.
  const images: Record<string, Uint8Array> = {};
  const textureKey = (texId: string): string | undefined => {
    const tex = textures.get(texId)!;
    const vid = videos.get(videoOf.get(texId) ?? '');
    const file =
      str(child(tex, 'RelativeFilename')) ||
      str(child(tex, 'FileName')) ||
      str(child(vid, 'RelativeFilename')) ||
      str(child(vid, 'Filename'));
    const base = file.split(/[\\/]/).pop() ?? '';
    const content = child(vid, 'Content');
    let data: Uint8Array | undefined;
    if (content?.props[0] instanceof Uint8Array) data = content.props[0];
    else if (content && content.props.some((p) => typeof p === 'string' && p)) {
      try {
        data = base64ToBytes(content.props.filter((p) => typeof p === 'string').join(''));
      } catch {
        /* reported by the app as a texture that could not be loaded */
      }
    }
    if (data?.length) {
      const key = base || `#video${videoOf.get(texId)}`;
      images[key] = data;
      return key;
    }
    return base || undefined;
  };
  const usedNames = new Set<string>();
  const matByName = new Map<string, MtlMaterial>();
  const matName = new Map<string, string>();
  for (const [id, m] of mats) {
    const raw = nameOf(m.props[1]).trim();
    let name = raw || 'Material';
    for (let k = 1; usedNames.has(name); k++) name = `${raw || 'Material'}.${String(k).padStart(3, '0')}`;
    usedNames.add(name);
    const p = props70(m);
    const color = vec3(p, 'DiffuseColor', vec3(p, 'Diffuse', [0.8, 0.8, 0.8])) as [number, number, number];
    const shininess = num(p, 'ShininessExponent', num(p, 'Shininess', 20));
    const texs = texOf.get(id) ?? [];
    const diffuse =
      texs.find((t) => /diffuse|base ?color/i.test(t.prop)) ??
      texs.find((t) => !t.prop || t.prop === '') ??
      undefined;
    const mat: MtlMaterial = {
      name,
      color,
      alpha: Math.min(1, Math.max(0, num(p, 'Opacity', 1))),
      roughness: Math.min(1, Math.max(0, 1 - Math.sqrt(Math.max(0, shininess)) / 10)),
      metallic: Math.min(1, Math.max(0, num(p, 'ReflectionFactor', 0))),
      map: diffuse ? textureKey(diffuse.id) : undefined,
    };
    matByName.set(name, mat);
    matName.set(id, name);
  }

  // World transforms of the model tree.
  const worldCache = new Map<string, Mat4>();
  const world = (id: string, depth = 0): Mat4 => {
    let w = worldCache.get(id);
    if (w) return w;
    const parent = parentOf.get(id);
    const local = localMatrix(props70(models.get(id)));
    w = parent && models.has(parent) && depth < 64 ? multiply(world(parent, depth + 1), local) : local;
    worldCache.set(id, w);
    return w;
  };

  const objects: ObjObject[] = [];
  for (const [modelId, model] of models) {
    const geom = geoms.get(geomOf.get(modelId) ?? '');
    if (!geom) continue;
    const p = props70(model);
    const geo = multiply(
      multiply(
        translation(vec3(p, 'GeometricTranslation', [0, 0, 0]) as [number, number, number]),
        euler(vec3(p, 'GeometricRotation', [0, 0, 0]), 0),
      ),
      scaling(vec3(p, 'GeometricScaling', [1, 1, 1])),
    );
    const m = multiply(axes, multiply(world(modelId), geo));
    const slots = (matsOf.get(modelId) ?? []).map((id) => matName.get(id) ?? '');
    const o = meshObject(
      geom,
      m,
      slots,
      nameOf(model.props[1]).trim() || nameOf(geom.props[1]).trim() || 'Mesh',
    );
    if (o.faces.length || o.lines.length) objects.push(o);
  }

  if (rigged) warnings.push('animation, armatures and shape keys are not imported');
  if (curves) warnings.push('curves and NURBS are not imported');
  return { objects, materials: [...matByName.values()], images, warnings };
}

/** One element layer (UV, color, normal...): which data index a polygon corner uses. */
function layer(el: FbxNode | undefined, dataName: string, indexName: string) {
  if (!el) return null;
  const mapping = str(child(el, 'MappingInformationType'));
  const ref = str(child(el, 'ReferenceInformationType'));
  const data = nums(child(el, dataName));
  const index = /index/i.test(ref) ? nums(child(el, indexName)) : null;
  const at = (poly: number, corner: number, vert: number): number => {
    const k =
      mapping === 'ByPolygonVertex'
        ? corner
        : mapping === 'ByPolygon'
          ? poly
          : mapping === 'AllSame'
            ? 0
            : vert; // ByVertice / ByVertex / ByControlPoint
    return index && index.length ? (index[k] ?? -1) : k;
  };
  return { data, at, mapping };
}

function meshObject(geom: FbxNode, m: Mat4, slots: string[], name: string): ObjObject {
  const o: ObjObject = { name, positions: [], faces: [], lines: [], faceMaterials: [] };
  const verts = nums(child(geom, 'Vertices'));
  const nV = Math.floor(verts.length / 3);
  for (let v = 0; v < nV; v++)
    o.positions.push(...transformPoint(m, [verts[v * 3], verts[v * 3 + 1], verts[v * 3 + 2]]));
  const flip = det3(m) < 0;

  const uvL = layer(child(geom, 'LayerElementUV'), 'UV', 'UVIndex');
  const colL = layer(child(geom, 'LayerElementColor'), 'Colors', 'ColorIndex');
  const nrmL = layer(child(geom, 'LayerElementNormal'), 'Normals', 'NormalsIndex');
  const smL = layer(child(geom, 'LayerElementSmoothing'), 'Smoothing', 'SmoothingIndex');
  const matEl = child(geom, 'LayerElementMaterial');
  const matIdx = nums(child(matEl, 'Materials'));
  const matAll = str(child(matEl, 'MappingInformationType')) === 'AllSame';

  // Vertex colors: FBX stores them per corner, we keep one per vertex (the average), sRGB → linear.
  const colSum = colL?.data.length ? new Float64Array(nV * 4) : null;
  const uvs: number[][] = [];
  let smoothVotes = 0,
    flatVotes = 0;
  const pvi = nums(child(geom, 'PolygonVertexIndex'));
  let poly = 0;
  let start = 0;
  for (let c = 0; c < pvi.length; c++) {
    if (pvi[c] >= 0 && c + 1 < pvi.length) continue;
    const corners = Array.from({ length: c - start + 1 }, (_, k) => start + k);
    const vs = corners.map((k) => (pvi[k] < 0 ? ~pvi[k] : pvi[k]));
    const ok = vs.every((v) => v >= 0 && v < nV);
    if (ok && vs.length === 2) o.lines.push([vs[0], vs[1]]);
    else if (ok && vs.length >= 3) {
      const order = flip ? [0, ...vs.map((_, k) => vs.length - 1 - k).slice(0, -1)] : vs.map((_, k) => k);
      o.faces.push(order.map((k) => vs[k]));
      const mi = matIdx.length ? (matAll ? matIdx[0] : (matIdx[poly] ?? 0)) : -1;
      o.faceMaterials.push(slots[mi] ?? '');
      if (uvL?.data.length)
        uvs.push(
          order.flatMap((k) => {
            const e = uvL.at(poly, corners[k], vs[k]);
            return [uvL.data[e * 2] ?? 0, uvL.data[e * 2 + 1] ?? 0];
          }),
        );
      if (colSum)
        for (let k = 0; k < vs.length; k++) {
          const e = colL!.at(poly, corners[k], vs[k]);
          for (let q = 0; q < 3; q++) colSum[vs[k] * 4 + q] += srgbToLin(colL!.data[e * 4 + q] ?? 1);
          colSum[vs[k] * 4 + 3]++;
        }
      // Smooth when a polygon's corner normals differ (flat shading repeats one normal).
      if (nrmL?.data.length) {
        if (nrmL.mapping === 'ByPolygon' || nrmL.mapping === 'AllSame') flatVotes++;
        else if (nrmL.mapping !== 'ByPolygonVertex') smoothVotes++;
        else {
          const e0 = nrmL.at(poly, corners[0], vs[0]);
          const same = corners.every((cc, k) => {
            const e = nrmL.at(poly, cc, vs[k]);
            return [0, 1, 2].every(
              (q) => Math.abs((nrmL.data[e * 3 + q] ?? 0) - (nrmL.data[e0 * 3 + q] ?? 0)) < 1e-3,
            );
          });
          if (same) flatVotes++;
          else smoothVotes++;
        }
      } else if (smL?.data.length && smL.mapping === 'ByPolygon') {
        if (smL.data[smL.at(poly, 0, 0)]) smoothVotes++;
        else flatVotes++;
      }
    }
    poly++;
    start = c + 1;
  }
  if (uvs.length && uvs.length === o.faces.length) o.uvs = uvs;
  if (colSum) {
    o.colors = [];
    for (let v = 0; v < nV; v++) {
      const n = colSum[v * 4 + 3];
      for (let q = 0; q < 3; q++) o.colors.push(n ? colSum[v * 4 + q] / n : 1);
    }
  }
  o.smooth = smoothVotes > flatVotes;
  return o;
}

const srgbToLin = (c: number) => {
  c = Math.min(1, Math.max(0, c));
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

const ORDERS = ['XYZ', 'XZY', 'YZX', 'YXZ', 'ZXY', 'ZYX'];

/** Rotation from Euler angles in degrees; order 'XYZ' applies X first (R = Rz·Ry·Rx). */
function euler(deg: number[], order: number): Mat4 {
  const axis = (k: number, a: number): Mat4 => {
    const m = identity();
    const c = Math.cos(a),
      s = Math.sin(a);
    const [i, j] = k === 0 ? [1, 2] : k === 1 ? [2, 0] : [0, 1];
    m[i * 4 + i] = c;
    m[j * 4 + j] = c;
    m[i * 4 + j] = s;
    m[j * 4 + i] = -s;
    return m;
  };
  let m = identity();
  for (const ch of ORDERS[order] ?? 'XYZ') {
    const k = 'XYZ'.indexOf(ch);
    m = multiply(axis(k, (deg[k] * Math.PI) / 180), m);
  }
  return m;
}

function scaling(s: number[]): Mat4 {
  const m = identity();
  m[0] = s[0];
  m[5] = s[1];
  m[10] = s[2];
  return m;
}

/** FBX local transform: T·Roff·Rp·Rpre·R·Rpost⁻¹·Rp⁻¹·Soff·Sp·S·Sp⁻¹. */
function localMatrix(p: Map<string, Prop[]>): Mat4 {
  const t = (key: string) => translation(vec3(p, key, [0, 0, 0]) as [number, number, number]);
  const rp = t('RotationPivot'),
    sp = t('ScalingPivot');
  const chain = [
    t('Lcl Translation'),
    t('RotationOffset'),
    rp,
    euler(vec3(p, 'PreRotation', [0, 0, 0]), 0),
    euler(vec3(p, 'Lcl Rotation', [0, 0, 0]), num(p, 'RotationOrder', 0)),
    invert(euler(vec3(p, 'PostRotation', [0, 0, 0]), 0)),
    invert(rp),
    t('ScalingOffset'),
    sp,
    scaling(vec3(p, 'Lcl Scaling', [1, 1, 1])),
    invert(sp),
  ];
  return chain.reduce((a, b) => multiply(a, b), identity());
}

const det3 = (m: Mat4) =>
  m[0] * (m[5] * m[10] - m[9] * m[6]) -
  m[4] * (m[1] * m[10] - m[9] * m[2]) +
  m[8] * (m[1] * m[6] - m[5] * m[2]);
