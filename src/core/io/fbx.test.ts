import { describe, expect, it } from 'vitest';
import { zlibSync } from 'fflate';
import { importFbx, ImportError } from './modelImport';
import { parseFbxNodes, type FbxNode } from './fbx';
import { newProject } from '../scene/scene';
import { validateMesh } from '../mesh/validate';

// --- a tiny FBX writer (binary and ASCII) ----------------------------------------------------

type V = number | bigint | string | Uint8Array | { f64: number[] } | { i32: number[] };
interface N {
  name: string;
  props: V[];
  children?: N[];
}
const n = (name: string, props: V[] = [], children?: N[]): N => ({ name, props, children });
const P = (name: string, type: string, ...values: (number | string)[]) =>
  n('P', [name, type, '', 'A', ...values]);

function binaryFbx(nodes: N[], version = 7400, compress = true): Uint8Array {
  const wide = version >= 7500;
  const out: number[] = [];
  const u32 = (v: number) => out.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);
  const bytes = (b: ArrayLike<number>) => {
    for (let i = 0; i < b.length; i++) out.push(b[i]);
  };
  bytes(new TextEncoder().encode('Kaydara FBX Binary  \0'));
  out.push(0x1a, 0);
  u32(version);
  const prop = (v: V) => {
    if (typeof v === 'string' || v instanceof Uint8Array) {
      const b = typeof v === 'string' ? new TextEncoder().encode(v) : v;
      out.push(typeof v === 'string' ? 83 : 82);
      u32(b.length);
      bytes(b);
    } else if (typeof v === 'bigint') {
      out.push(76);
      bytes(new Uint8Array(new BigInt64Array([v]).buffer));
    } else if (typeof v === 'number') {
      if (Number.isInteger(v)) {
        out.push(73);
        bytes(new Uint8Array(new Int32Array([v]).buffer));
      } else {
        out.push(68);
        bytes(new Uint8Array(new Float64Array([v]).buffer));
      }
    } else {
      const isF = 'f64' in v;
      const arr = isF ? v.f64 : v.i32;
      let data = new Uint8Array((isF ? new Float64Array(arr) : new Int32Array(arr)).buffer);
      out.push(isF ? 100 : 105);
      u32(arr.length);
      if (compress) data = zlibSync(data);
      u32(compress ? 1 : 0);
      u32(data.length);
      bytes(data);
    }
  };
  const node = (nd: N) => {
    const start = out.length;
    const hdr = wide ? 25 : 13;
    for (let i = 0; i < hdr; i++) out.push(0);
    const name = new TextEncoder().encode(nd.name);
    out[start + hdr - 1] = name.length;
    bytes(name);
    const propStart = out.length;
    for (const v of nd.props) prop(v);
    const propLen = out.length - propStart;
    if (nd.children?.length) {
      for (const c of nd.children) node(c);
      for (let i = 0; i < hdr; i++) out.push(0);
    }
    const set = (o: number, v: number) => {
      out[o] = v & 255;
      out[o + 1] = (v >>> 8) & 255;
      out[o + 2] = (v >>> 16) & 255;
      out[o + 3] = (v >>> 24) & 255;
    };
    set(start, out.length);
    set(start + (wide ? 8 : 4), nd.props.length);
    set(start + (wide ? 16 : 8), propLen);
  };
  for (const nd of nodes) node(nd);
  for (let i = 0; i < (wide ? 25 : 13); i++) out.push(0);
  return Uint8Array.from(out);
}

function asciiFbx(nodes: N[]): string {
  const val = (v: V): string =>
    typeof v === 'string'
      ? `"${v.replace('\0\x01', '::')}"`
      : typeof v === 'number' || typeof v === 'bigint'
        ? String(v)
        : v instanceof Uint8Array
          ? `"${btoa(String.fromCharCode(...v))}"`
          : '';
  const line = (nd: N, ind: string): string => {
    const arr = nd.props.find((v) => typeof v === 'object' && !(v instanceof Uint8Array)) as
      { f64: number[] } | { i32: number[] } | undefined;
    if (arr) {
      const a = 'f64' in arr ? arr.f64 : arr.i32;
      return `${ind}${nd.name}: *${a.length} {\n${ind}\ta: ${a.join(',')}\n${ind}}\n`;
    }
    // ASCII names read "Class::Name"; our binary-style "Name\0\x01Class" is turned around.
    const props = nd.props.map((v) =>
      typeof v === 'string' && v.includes('\0\x01')
        ? `"${v.split('\0\x01')[1]}::${v.split('\0\x01')[0]}"`
        : val(v),
    );
    const head = `${ind}${nd.name}: ${props.join(', ')}`;
    if (!nd.children?.length) return head + '\n';
    return `${head} {\n${nd.children.map((c) => line(c, ind + '\t')).join('')}${ind}}\n`;
  };
  return `; FBX 7.4.0 project file\n; ----------------------------------------------------\n\n${nodes.map((x) => line(x, '')).join('')}`;
}

// A unit cube (quads), Y-up like most FBX files: 8 control points, 6 quads, per-corner UVs.
const CUBE_V = [-1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1, -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1].map(
  (x) => x / 2,
);
const CUBE_F = [
  [0, 1, 2, 3],
  [5, 4, 7, 6],
  [4, 0, 3, 7],
  [1, 5, 6, 2],
  [3, 2, 6, 7],
  [4, 5, 1, 0],
];
const pvi = (faces: number[][]) => faces.flatMap((f) => f.map((v, i) => (i === f.length - 1 ? ~v : v)));

function cubeGeometry(id: bigint, opts: { smooth?: boolean; colors?: boolean; mats?: number[] } = {}): N {
  const corners = CUBE_F.flat();
  const children: N[] = [
    n('Vertices', [{ f64: CUBE_V }]),
    n('PolygonVertexIndex', [{ i32: pvi(CUBE_F) }]),
    n(
      'LayerElementNormal',
      [0],
      [
        n('MappingInformationType', ['ByPolygonVertex']),
        n('ReferenceInformationType', ['Direct']),
        n('Normals', [
          {
            f64: opts.smooth
              ? corners.flatMap((v) => CUBE_V.slice(v * 3, v * 3 + 3).map((x) => x * 2))
              : CUBE_F.flatMap((f) => {
                  const c = [0, 1, 2].map((k) => f.reduce((s, v) => s + CUBE_V[v * 3 + k], 0) / 4 / 0.5);
                  return f.flatMap(() => c);
                }),
          },
        ]),
      ],
    ),
    n(
      'LayerElementUV',
      [0],
      [
        n('Name', ['UVMap']),
        n('MappingInformationType', ['ByPolygonVertex']),
        n('ReferenceInformationType', ['IndexToDirect']),
        n('UV', [{ f64: [0, 0, 1, 0, 1, 1, 0, 1] }]),
        n('UVIndex', [{ i32: CUBE_F.flatMap(() => [0, 1, 2, 3]) }]),
      ],
    ),
  ];
  if (opts.colors)
    children.push(
      n(
        'LayerElementColor',
        [0],
        [
          n('MappingInformationType', ['ByPolygonVertex']),
          n('ReferenceInformationType', ['IndexToDirect']),
          n('Colors', [{ f64: [1, 0, 0, 1, 1, 1, 1, 1] }]),
          n('ColorIndex', [{ i32: corners.map((v) => (v === 0 ? 0 : 1)) }]),
        ],
      ),
    );
  if (opts.mats)
    children.push(
      n(
        'LayerElementMaterial',
        [0],
        [
          n('MappingInformationType', [opts.mats.length === 1 ? 'AllSame' : 'ByPolygon']),
          n('ReferenceInformationType', ['IndexToDirect']),
          n('Materials', [{ i32: opts.mats }]),
        ],
      ),
    );
  return n('Geometry', [id, 'Cube\0\x01Geometry', 'Mesh'], children);
}

function model(id: bigint, name: string, p: N[] = []): N {
  return n('Model', [id, `${name}\0\x01Model`, 'Mesh'], [n('Version', [232]), n('Properties70', [], p)]);
}

function globalSettings(p: N[] = []): N {
  return n(
    'GlobalSettings',
    [],
    [
      n('Version', [1000]),
      n(
        'Properties70',
        [],
        [
          P('UpAxis', 'int', 1),
          P('UpAxisSign', 'int', 1),
          P('FrontAxis', 'int', 2),
          P('FrontAxisSign', 'int', 1),
          P('CoordAxis', 'int', 0),
          P('CoordAxisSign', 'int', 1),
          P('UnitScaleFactor', 'double', 100.5 - 0.5),
          ...p,
        ],
      ),
    ],
  );
}

const header = (version: number) => n('FBXHeaderExtension', [], [n('FBXVersion', [version])]);
const C = (kind: string, a: bigint, b: bigint, prop?: string) =>
  n('C', prop ? [kind, a, b, prop] : [kind, a, b]);

/** Cube scene: a red textured material, the model 2 units up (Y), and an embedded PNG. */
function cubeScene(version = 7400): N[] {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  return [
    header(version),
    globalSettings(),
    n(
      'Objects',
      [],
      [
        cubeGeometry(10n, { colors: true, mats: [0] }),
        model(20n, 'Crate', [P('Lcl Translation', 'Lcl Translation', 0, 2, 0)]),
        n(
          'Material',
          [30n, 'Paint\0\x01Material', ''],
          [
            n(
              'Properties70',
              [],
              [P('DiffuseColor', 'Color', 1, 0, 0), P('ShininessExponent', 'Number', 49.5 + 0.5)],
            ),
          ],
        ),
        n('Texture', [40n, 'Tex\0\x01Texture', ''], [n('RelativeFilename', ['textures\\crate.png'])]),
        n(
          'Video',
          [50n, 'Tex\0\x01Video', 'Clip'],
          [n('RelativeFilename', ['textures\\crate.png']), n('Content', [png])],
        ),
      ],
    ),
    n(
      'Connections',
      [],
      [
        C('OO', 20n, 0n),
        C('OO', 10n, 20n),
        C('OO', 30n, 20n),
        C('OP', 40n, 30n, 'DiffuseColor'),
        C('OO', 50n, 40n),
      ],
    ),
  ];
}

const zs = (pos: number[]) => pos.filter((_, i) => i % 3 === 2);
const ys = (pos: number[]) => pos.filter((_, i) => i % 3 === 1);
const xs = (pos: number[]) => pos.filter((_, i) => i % 3 === 0);

function expectOutward(mesh: {
  positions: number[];
  faces: number[][];
  vertCount: number;
  getVert(v: number): number[];
}) {
  const c = [0, 1, 2].map(
    (k) => mesh.positions.filter((_, i) => i % 3 === k).reduce((s, x) => s + x, 0) / mesh.vertCount,
  );
  for (const f of mesh.faces) {
    const [p0, p1, p2] = f.slice(0, 3).map((v) => mesh.getVert(v));
    const u = [0, 1, 2].map((k) => p1[k] - p0[k]),
      v = [0, 1, 2].map((k) => p2[k] - p0[k]);
    const nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    expect(nn[0] * (p0[0] - c[0]) + nn[1] * (p0[1] - c[1]) + nn[2] * (p0[2] - c[2])).toBeGreaterThan(0);
  }
}

describe('FBX import', () => {
  for (const [label, make] of [
    ['binary 7400 (zlib arrays)', () => binaryFbx(cubeScene(7400), 7400, true)],
    ['binary 7500 (64-bit offsets)', () => binaryFbx(cubeScene(7500), 7500, false)],
    ['ASCII', () => new TextEncoder().encode(asciiFbx(cubeScene(7400)))],
  ] as const)
    it(`reads a ${label} cube: quads, Y-up to Z-up, material, colors and embedded texture`, () => {
      const r = importFbx(newProject(), make(), 'crate.fbx');
      expect(r.objects).toHaveLength(1);
      const o = r.objects[0];
      expect(o.name).toBe('Crate');
      expect(o.mesh.vertCount).toBe(8);
      expect(o.mesh.faces.map((f) => f.length)).toEqual([4, 4, 4, 4, 4, 4]);
      expect(validateMesh(o.mesh).ok).toBe(true);
      expectOutward(o.mesh);
      expect(o.shade_smooth).toBe(false);
      // +Y (up) becomes +Z: the translation (0, 2, 0) lifts the cube to z 1.5..2.5.
      expect(Math.min(...zs(o.mesh.positions))).toBeCloseTo(1.5);
      expect(Math.max(...zs(o.mesh.positions))).toBeCloseTo(2.5);
      expect(r.materials).toHaveLength(1);
      expect(r.materials[0]).toMatchObject({ name: 'Paint', base_color: [1, 0, 0, 1], metallic: 0 });
      expect(r.materials[0].roughness).toBeCloseTo(1 - Math.sqrt(50) / 10);
      expect(o.materialSlots).toEqual([r.materials[0].id]);
      expect(r.textureFiles[o.id]).toBe('crate.png');
      expect(r.embeddedImages!['crate.png']).toEqual(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
      expect(o.mesh.uvs!.flat().every((x) => x === 0 || x === 1)).toBe(true);
      // Vertex 0 is red in every corner, the others white.
      const red = o.mesh.colors!.filter((_, i) => i % 4 === 1).filter((g) => g === 0);
      expect(red).toHaveLength(1);
      expect(r.warnings).toEqual([]);
    });

  it('bakes parents, rotation order, pivots and geometric offsets; mirrors winding for negative scale', () => {
    const nodes: N[] = [
      header(7400),
      globalSettings(),
      n(
        'Objects',
        [],
        [
          cubeGeometry(10n, { smooth: true }),
          model(20n, 'Parent', [P('Lcl Scaling', 'Lcl Scaling', 2, 2, 2)]),
          model(21n, 'Child', [
            P('Lcl Translation', 'Lcl Translation', 1, 0, 0),
            P('Lcl Rotation', 'Lcl Rotation', 0, 90, 0),
            P('RotationOrder', 'enum', 4),
            P('GeometricTranslation', 'Vector3D', 0, 0.5, 0),
          ]),
          model(22n, 'Mirrored', [P('Lcl Scaling', 'Lcl Scaling', -1, 1, 1)]),
        ],
      ),
      n(
        'Connections',
        [],
        [C('OO', 20n, 0n), C('OO', 21n, 20n), C('OO', 22n, 0n), C('OO', 10n, 21n), C('OO', 10n, 22n)],
      ),
    ];
    const r = importFbx(newProject(), binaryFbx(nodes));
    expect(r.objects.map((o) => o.name)).toEqual(['Child', 'Mirrored']);
    const child = r.objects[0].mesh;
    // Parent scale 2 × (offset 1 ± 0.5): x 1..3; the geometric +0.5 Y (up) lifts z to 0..2.
    expect(Math.min(...xs(child.positions))).toBeCloseTo(1);
    expect(Math.max(...xs(child.positions))).toBeCloseTo(3);
    expect(Math.min(...zs(child.positions))).toBeCloseTo(0);
    expect(Math.max(...ys(child.positions))).toBeCloseTo(1);
    expect(r.objects[0].shade_smooth).toBe(true);
    for (const o of r.objects) {
      expect(validateMesh(o.mesh).ok).toBe(true);
      expectOutward(o.mesh);
    }
  });

  it('follows the file axes and unit (Z-up, centimeters), slots per polygon, and joins triangulated files', () => {
    const tris = CUBE_F.flatMap((f) => [
      [f[0], f[1], f[2]],
      [f[0], f[2], f[3]],
    ]);
    const geom = cubeGeometry(10n, { mats: [0, 0, 1, 1, 1, 1] });
    geom.children = geom.children!.filter((c) => !c.name.startsWith('LayerElement'));
    geom.children.push(
      n(
        'LayerElementMaterial',
        [0],
        [
          n('MappingInformationType', ['ByPolygon']),
          n('ReferenceInformationType', ['IndexToDirect']),
          n('Materials', [{ i32: tris.map((_, i) => (i < 4 ? 0 : 1)) }]),
        ],
      ),
    );
    geom.children.find((c) => c.name === 'PolygonVertexIndex')!.props = [{ i32: pvi(tris) }];
    const nodes: N[] = [
      header(7400),
      n(
        'GlobalSettings',
        [],
        [
          n(
            'Properties70',
            [],
            [
              P('UpAxis', 'int', 2),
              P('UpAxisSign', 'int', 1),
              P('FrontAxis', 'int', 1),
              P('FrontAxisSign', 'int', -1),
              P('CoordAxis', 'int', 0),
              P('CoordAxisSign', 'int', 1),
              P('UnitScaleFactor', 'double', 2.5 * 2),
            ],
          ),
        ],
      ),
      n(
        'Objects',
        [],
        [
          geom,
          model(20n, 'Box', [P('Lcl Translation', 'Lcl Translation', 0, 0, 10)]),
          n(
            'Material',
            [30n, 'A\0\x01Material', ''],
            [n('Properties70', [], [P('DiffuseColor', 'Color', 0, 1, 0)])],
          ),
          n(
            'Material',
            [31n, 'B\0\x01Material', ''],
            [n('Properties70', [], [P('Opacity', 'Number', 0.25)])],
          ),
          n('Deformer', [40n, 'Skin\0\x01Deformer', 'Skin']),
        ],
      ),
      n('Connections', [], [C('OO', 20n, 0n), C('OO', 10n, 20n), C('OO', 30n, 20n), C('OO', 31n, 20n)]),
    ];
    const r = importFbx(newProject(), binaryFbx(nodes));
    const o = r.objects[0];
    // Unit 5 cm: the cube is 0.05 wide and 0.5 up (Z stays up).
    expect(Math.max(...xs(o.mesh.positions)) - Math.min(...xs(o.mesh.positions))).toBeCloseTo(0.05);
    expect(Math.min(...zs(o.mesh.positions))).toBeCloseTo(0.475);
    expect(o.mesh.faces.map((f) => f.length)).toEqual([4, 4, 4, 4, 4, 4]);
    expectOutward(o.mesh);
    expect(r.materials.map((m) => m.name)).toEqual(['A', 'B']);
    expect(r.materials[1].base_color[3]).toBeCloseTo(0.25);
    expect(o.mesh.faceMats).toEqual([0, 0, 1, 1, 1, 1]);
    expect(r.warnings.join(' ')).toMatch(/armatures/);
  });

  it('keeps loose edges, refuses old and non-FBX files', () => {
    const geom = n(
      'Geometry',
      [10n, 'Wire\0\x01Geometry', 'Mesh'],
      [
        n('Vertices', [{ f64: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0] }]),
        n('PolygonVertexIndex', [{ i32: [0, 1, 2, ~3, 0, ~2] }]),
      ],
    );
    const scene = (v: number): N[] => [
      header(v),
      globalSettings(),
      n('Objects', [], [geom, model(20n, 'Wire')]),
      n('Connections', [], [C('OO', 20n, 0n), C('OO', 10n, 20n)]),
    ];
    const o = importFbx(newProject(), binaryFbx(scene(7400))).objects[0];
    expect(o.mesh.faces).toHaveLength(1);
    expect(o.mesh.looseEdges).toHaveLength(1);
    expect(() => importFbx(newProject(), binaryFbx(scene(6100), 6100))).toThrow(/too old/);
    expect(() => importFbx(newProject(), new TextEncoder().encode('hello'))).toThrow(ImportError);
    expect(() => importFbx(newProject(), binaryFbx(scene(7400)).subarray(0, 200))).toThrow(ImportError);
  });

  it('parses ASCII quirks: comments, bare words, big ids and split base64 content', () => {
    const text = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXVersion: 7400 ; the version
}
Objects:  {
\tVideo: 2365327104729734371, "Video::tex", "Clip" {
\t\tUseMipMap: 0
\t\tContent: , "iVBO"
\t\t,"Rw=="
\t}
\tModel: 2365327104729734372, "Model::Thing", "Mesh" {
\t\tShading: Y
\t}
}
`;
    const { version, nodes } = parseFbxNodes(new TextEncoder().encode(text));
    expect(version).toBe(7400);
    const objs = nodes.find((x) => x.name === 'Objects')!.children;
    const video = objs[0] as FbxNode;
    expect(String(video.props[0])).toBe('2365327104729734371');
    expect(video.children.find((c) => c.name === 'Content')!.props).toEqual(['iVBO', 'Rw==']);
    expect(objs[1].children[0].props).toEqual(['Y']);
  });
});
