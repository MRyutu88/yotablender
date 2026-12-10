import { useEffect, useState } from 'preact/hooks';
import type { App } from '../app/app';
import * as S from '../app/state';
import { Icon } from './icons';
import { NumberField, Segmented, Sheet, Stepper, Toggle, IconButton } from './widgets';
import { PRIMITIVE_LABELS, type PrimitiveType } from '../core/primitives/primitives';
import { listProjects, setSetting, type ProjectMeta } from '../app/storage';
import type { MirrorModifier, SubsurfModifier } from '../core/modifiers/types';
import { objectMatrix } from '../core/scene/scene';
import { transformPoint } from '../core/math/mat4';

const PRIM_ICONS: Record<PrimitiveType, () => preact.JSX.Element> = {
  cube: () => Icon.cube({ size: 30 }),
  plane: () => Icon.plane({ size: 30 }),
  uvSphere: () => Icon.sphere({ size: 30 }),
  quadSphere: () => Icon.quadSphere({ size: 30 }),
  cylinder: () => Icon.cylinder({ size: 30 }),
  cone: () => Icon.cone({ size: 30 }),
  torus: () => Icon.torus({ size: 30 }),
};

export function AddSheet({ app }: { app: App }) {
  const types: PrimitiveType[] = ['cube', 'quadSphere', 'uvSphere', 'cylinder', 'cone', 'torus', 'plane'];
  return (
    <Sheet title="Add">
      <button class="tile wide accent" onClick={() => app.addCharacterStart()}>
        {Icon.person({ size: 30 })}
        <span>
          <b>Character start</b>
          <small>Half box · Mirror X · Subdivision 2</small>
        </span>
      </button>
      <div class="tile-grid">
        {types.map((t) => (
          <button key={t} class="tile" onClick={() => app.addPrimitive(t)}>
            {PRIM_ICONS[t]()}
            <span>{PRIMITIVE_LABELS[t]}</span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

export function OutlinerSheet({ app }: { app: App }) {
  void S.sceneRev.value;
  const [renaming, setRenaming] = useState<string | null>(null);
  const objs = app.project.objects;
  return (
    <Sheet title={`Objects (${objs.length})`}>
      {objs.length === 0 && <p class="empty">No objects yet. Tap Add to start with a primitive.</p>}
      <ul class="outliner">
        {objs.map((o) => {
          const selected = S.selectedIds.value.has(o.id);
          const active = S.activeId.value === o.id;
          return (
            <li key={o.id} class={`${selected ? 'selected' : ''} ${active ? 'active' : ''} ${o.visible ? '' : 'hidden'}`}>
              <button class="btn small ghost" aria-label={o.visible ? `Hide ${o.name}` : `Show ${o.name}`} onClick={() => app.toggleVisible(o.id)}>
                {o.visible ? Icon.eye({ size: 20 }) : Icon.eyeOff({ size: 20 })}
              </button>
              {renaming === o.id ? (
                <input
                  class="rename"
                  value={o.name}
                  ref={(el) => el?.focus()}
                  onBlur={(e) => {
                    app.renameObject(o.id, (e.target as HTMLInputElement).value);
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <button class="outliner-name" onClick={() => app.selectObjectFromList(o.id)} onDblClick={() => setRenaming(o.id)}>
                  {o.name}
                  {o.modifiers.length > 0 && <span class="badge">{o.modifiers.map((m) => (m.type === 'MIRROR' ? 'M' : 'S')).join('')}</span>}
                </button>
              )}
              <button class="btn small ghost" aria-label={`Rename ${o.name}`} onClick={() => setRenaming(o.id)}>
                {Icon.edit({ size: 18 })}
              </button>
              <button class="btn small ghost danger" aria-label={`Delete ${o.name}`} onClick={() => app.deleteObject(o.id)}>
                {Icon.trash({ size: 18 })}
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}

export function ModifiersSheet({ app }: { app: App }) {
  void S.sceneRev.value;
  const o = app.active;
  if (!o) {
    return (
      <Sheet title="Modifiers">
        <p class="empty">Select an object to see its modifiers.</p>
      </Sheet>
    );
  }
  const has = (t: 'MIRROR' | 'SUBSURF') => o.modifiers.some((m) => m.type === t);
  return (
    <Sheet title={`Modifiers · ${o.name}`}>
      {o.modifiers.map((m, i) =>
        m.type === 'MIRROR' ? (
          <MirrorCard key={i} m={m} onChange={(p) => app.updateModifier(i, p)} onRemove={() => app.removeModifier(i)} />
        ) : (
          <SubsurfCard key={i} m={m} onChange={(p) => app.updateModifier(i, p)} onRemove={() => app.removeModifier(i)} />
        ),
      )}
      <div class="row gap">
        {!has('MIRROR') && <IconButton icon={Icon.plus({ size: 20 })} label="Mirror" onClick={() => app.addModifier('MIRROR')} />}
        {!has('SUBSURF') && <IconButton icon={Icon.plus({ size: 20 })} label="Subdivision" onClick={() => app.addModifier('SUBSURF')} />}
      </div>
      <p class="note">Modifiers stay live (never applied) and export to Blender with the same settings.</p>
    </Sheet>
  );
}

function CardHead(props: { title: string; on: boolean; onToggle: () => void; onRemove: () => void }) {
  return (
    <div class="card-head">
      <button class="btn small ghost" aria-label={props.on ? 'Hide in viewport' : 'Show in viewport'} onClick={props.onToggle}>
        {props.on ? Icon.eye({ size: 20 }) : Icon.eyeOff({ size: 20 })}
      </button>
      <h3>{props.title}</h3>
      <button class="btn small ghost danger" aria-label={`Remove ${props.title}`} onClick={props.onRemove}>
        {Icon.close({ size: 18 })}
      </button>
    </div>
  );
}

function MirrorCard({ m, onChange, onRemove }: { m: MirrorModifier; onChange: (p: Partial<MirrorModifier>) => void; onRemove: () => void }) {
  return (
    <div class={`card ${m.show_viewport ? '' : 'off'}`}>
      <CardHead title="Mirror" on={m.show_viewport} onToggle={() => onChange({ show_viewport: !m.show_viewport })} onRemove={onRemove} />
      <div class="row gap">
        <span class="field-label">Axis</span>
        {(['X', 'Y', 'Z'] as const).map((a, i) => (
          <button
            key={a}
            class={`chip axis-${a.toLowerCase()} ${m.use_axis[i] ? 'active' : ''}`}
            aria-pressed={m.use_axis[i]}
            onClick={() => {
              const use = [...m.use_axis] as [boolean, boolean, boolean];
              use[i] = !use[i];
              onChange({ use_axis: use });
            }}
          >
            {a}
          </button>
        ))}
      </div>
      <div class="row gap wrap">
        <Toggle label="Clipping" value={m.use_clip} onChange={(v) => onChange({ use_clip: v })} />
        <Toggle label="Merge" value={m.use_mirror_merge} onChange={(v) => onChange({ use_mirror_merge: v })} />
      </div>
      {m.use_mirror_merge && (
        <div class="row">
          <span class="field-label">Merge distance</span>
          <NumberField value={m.merge_threshold} digits={4} suffix="m" onCommit={(v) => onChange({ merge_threshold: Math.max(0, v) })} />
        </div>
      )}
    </div>
  );
}

function SubsurfCard({ m, onChange, onRemove }: { m: SubsurfModifier; onChange: (p: Partial<SubsurfModifier>) => void; onRemove: () => void }) {
  return (
    <div class={`card ${m.show_viewport ? '' : 'off'}`}>
      <CardHead title="Subdivision" on={m.show_viewport} onToggle={() => onChange({ show_viewport: !m.show_viewport })} onRemove={onRemove} />
      <Stepper label="Viewport" value={m.levels} min={0} max={3} int onChange={(v) => onChange({ levels: v, drag_levels: Math.min(m.drag_levels, v) || v })} />
      <Stepper label="Render" value={m.render_levels} min={0} max={6} int onChange={(v) => onChange({ render_levels: v })} />
      <Stepper label="While dragging" value={Math.min(m.drag_levels, m.levels)} min={0} max={m.levels} int onChange={(v) => onChange({ drag_levels: v })} />
      <Toggle label="Limit surface (like Blender)" value={m.use_limit_surface} onChange={(v) => onChange({ use_limit_surface: v })} />
    </div>
  );
}

export function ItemSheet({ app }: { app: App }) {
  void S.sceneRev.value;
  const o = app.active;
  if (!o) {
    return (
      <Sheet title="Item">
        <p class="empty">Select an object.</p>
      </Sheet>
    );
  }
  if (S.mode.value === 'edit') {
    const verts = [...o.editSelection.verts];
    const m = objectMatrix(o);
    const med = [0, 0, 0];
    for (const v of verts) {
      const w = transformPoint(m, o.mesh.getVert(v));
      for (let k = 0; k < 3; k++) med[k] += w[k] / verts.length;
    }
    return (
      <Sheet title="Item · Selection">
        <p class="note">
          {o.editSelection.verts.size} verts · {o.editSelection.edges.size} edges · {o.editSelection.faces.size} faces selected
        </p>
        {verts.length > 0 && (
          <>
            <h3 class="section">Median (global)</h3>
            <div class="xyz">
              {['X', 'Y', 'Z'].map((a, i) => (
                <NumberField key={a} label={a} value={med[i]} onCommit={(v) => app.setMedian(i, v)} suffix="m" />
              ))}
            </div>
          </>
        )}
      </Sheet>
    );
  }
  const deg = (r: number) => (r * 180) / Math.PI;
  return (
    <Sheet title={`Item · ${o.name}`}>
      <h3 class="section">Location</h3>
      <div class="xyz">
        {['X', 'Y', 'Z'].map((a, i) => (
          <NumberField key={a} label={a} value={o.location[i]} suffix="m" onCommit={(v) => app.setObjectTransform('location', i, v)} />
        ))}
      </div>
      <h3 class="section">Rotation</h3>
      <div class="xyz">
        {['X', 'Y', 'Z'].map((a, i) => (
          <NumberField key={a} label={a} value={deg(o.rotation_euler[i])} digits={2} suffix="°" onCommit={(v) => app.setObjectTransform('rotation', i, v)} />
        ))}
      </div>
      <h3 class="section">Scale</h3>
      <div class="xyz">
        {['X', 'Y', 'Z'].map((a, i) => (
          <NumberField key={a} label={a} value={o.scale[i]} onCommit={(v) => app.setObjectTransform('scale', i, v)} />
        ))}
      </div>
      <div class="row gap">
        <IconButton icon={Icon.smooth({ size: 20 })} label="Shade Smooth" active={o.shade_smooth} onClick={() => app.setShadeSmooth(true)} />
        <IconButton icon={Icon.flat({ size: 20 })} label="Flat" active={!o.shade_smooth} onClick={() => app.setShadeSmooth(false)} />
      </div>
    </Sheet>
  );
}

export function MenuSheet({ app, installPrompt }: { app: App; installPrompt: (() => void) | null }) {
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [applyMirror, setApplyMirror] = useState(false);
  const [zip, setZip] = useState(true);
  const [name, setName] = useState(S.projectName.value);
  const refresh = () => listProjects().then(setProjects).catch(() => setProjects([]));
  useEffect(() => {
    void refresh();
  }, [S.saveState.value]);
  const snap = S.snapSettings.value;
  return (
    <Sheet title="YotaBlender">
      <h3 class="section">Project</h3>
      <div class="row gap">
        <input class="text" value={name} aria-label="Project name" onInput={(e) => setName((e.target as HTMLInputElement).value)} onBlur={() => app.renameProject(name)} />
        <span class={`save-dot ${S.saveState.value}`} title={S.saveState.value} />
      </div>
      <div class="row gap wrap">
        <IconButton icon={Icon.plus({ size: 20 })} label="New" onClick={() => app.newProject(true)} />
        <IconButton icon={Icon.share({ size: 20 })} label="Save file" onClick={() => void app.saveProjectFile()} />
        <IconButton icon={Icon.folder({ size: 20 })} label="Open file" onClick={() => void app.openProjectFile()} />
      </div>

      <h3 class="section">Import</h3>
      <div class="row gap wrap">
        <IconButton icon={Icon.cube({ size: 20 })} label="Import model" onClick={() => void app.importModel()} />
      </div>
      <p class="note">
        OBJ, STL, glTF (.glb) or FBX. Pick the model alone, with its .mtl/.bin and textures, or one .zip of them. Up to 20,000 faces, 32
        objects and 25 MB. Materials, vertex colors, UVs and one texture per object come along (it becomes the paint texture, up to
        2K); triangles are joined into quads where they fit. Broken faces are repaired or removed; huge or tiny models are scaled to
        fit. Animation, armatures and shape keys are not imported.
      </p>

      <h3 class="section">Export to Blender</h3>
      <div class="row gap wrap">
        <Toggle label="Apply Mirror" value={applyMirror} onChange={setApplyMirror} />
        <Toggle label="Zip OBJ + MTL" value={zip} onChange={setZip} />
      </div>
      <div class="row gap wrap">
        <IconButton icon={Icon.download({ size: 20 })} label="Export OBJ" onClick={() => void app.exportObj(applyMirror, zip)} />
        <IconButton icon={Icon.download({ size: 20 })} label="Export JSON" onClick={() => void app.saveProjectFile()} />
      </div>
      <p class="note">
        OBJ is the cage (quads and n-gons kept), with UVs and a flattened PNG per painted object. JSON keeps everything (modifiers,
        transforms, materials, vertex colors, UVs and paint) for the Blender add-on: File → Import → YotaBlender.
      </p>
      <div class="row gap wrap">
        <a class="btn" href={`${import.meta.env.BASE_URL}yotablender_import.zip`} download="yotablender_import.zip">
          {Icon.download({ size: 20 })}
          <span class="btn-label">Blender add-on (.zip)</span>
        </a>
      </div>

      <h3 class="section">Recent projects</h3>
      <ul class="projects">
        {projects.map((p) => (
          <li key={p.id} class={p.id === app.project.id ? 'active' : ''}>
            <button class="outliner-name" onClick={() => void app.openProject(p.id).then(() => (S.sheet.value = null))}>
              <b>{p.name}</b>
              <small>
                {p.objects} objects · {new Date(p.modified).toLocaleString()}
              </small>
            </button>
            <button
              class="btn small ghost danger"
              aria-label={`Delete project ${p.name}`}
              onClick={() => {
                if (confirm(`Delete "${p.name}"? This can't be undone.`)) void app.removeProject(p.id).then(refresh);
              }}
            >
              {Icon.trash({ size: 18 })}
            </button>
          </li>
        ))}
      </ul>

      <h3 class="section">Snapping increments</h3>
      <div class="xyz">
        <NumberField label="Move" value={snap.move} suffix="m" onCommit={(v) => (S.snapSettings.value = { ...snap, move: Math.max(0.001, v) })} />
        <NumberField label="Rot" value={snap.rotateDeg} digits={1} suffix="°" onCommit={(v) => (S.snapSettings.value = { ...snap, rotateDeg: Math.max(0.1, v) })} />
        <NumberField label="Scale" value={snap.scale} onCommit={(v) => (S.snapSettings.value = { ...snap, scale: Math.max(0.001, v) })} />
      </div>

      <h3 class="section">Game feel</h3>
      <div class="row gap wrap">
        <Toggle
          label="Sounds"
          value={S.soundOn.value}
          onChange={(v) => {
            S.soundOn.value = v;
            void setSetting('sound', v);
          }}
        />
      </div>
      <div class="row gap">
        <span class="field-label">Menus</span>
        <Segmented
          value={S.menuLayout.value}
          onChange={(v) => {
            S.menuLayout.value = v;
            void setSetting('menuLayout', v);
          }}
          options={[
            { value: 'ring', label: 'Ring', title: 'Menus as a ring of slices around the button' },
            { value: 'list', label: 'List', title: 'Menus as a list of buttons above the button' },
          ]}
        />
      </div>
      <p class="note">Ring: slide toward a slice and lift. List: slide up or down the list (then across to its tools) and lift. Tapping works in both.</p>

      <h3 class="section">App</h3>
      <div class="row gap wrap">
        <Toggle label="Performance HUD" value={S.hudVisible.value} onChange={(v) => (S.hudVisible.value = v)} />
        <Toggle
          label="Auto perspective"
          value={app.vp.cam.autoPerspective}
          onChange={(v) => {
            app.vp.cam.autoPerspective = v;
            S.sceneRev.value++;
          }}
        />
      </div>
      <div class="row gap wrap">
        <IconButton icon={Icon.help({ size: 20 })} label="Gestures" onClick={() => (S.sheet.value = 'help')} />
        {installPrompt && <IconButton icon={Icon.download({ size: 20 })} label="Install app" onClick={installPrompt} />}
        <IconButton
          icon={Icon.rotate({ size: 20 })}
          label={S.checkingUpdate.value ? 'Checking…' : S.updateReady.value ? 'Reload to update' : 'Check for update'}
          disabled={S.checkingUpdate.value}
          onClick={() => window.dispatchEvent(new Event(S.updateReady.value ? 'yb-apply-update' : 'yb-check-update'))}
        />
      </div>
      <p class="note">Version {__APP_VERSION__} · works offline · projects stay on this device</p>
    </Sheet>
  );
}

export function HelpSheet() {
  const rows: [string, string][] = [
    ['1 finger drag', 'Orbit · with Move/Rotate/Scale: on the model = transform, on empty space = orbit'],
    ['2 fingers', 'Pan and pinch to zoom'],
    ['Tap', 'Select (tap empty space to deselect)'],
    ['Touch & hold (Edit Mode)', 'Magnifier: slide to the exact vertex, lift to select'],
    ['2-finger tap', 'Undo'],
    ['3-finger tap', 'Redo'],
    ['2nd finger while dragging', 'Precision: 10× slower'],
    ['＋ / − chips', 'Add to / remove from the selection'],
    ['X Y Z chips', 'Tap: lock to an axis · double-tap: lock to the other two'],
    ['Hold X / Y / Z and slide', 'Slide right/left or up/down on the letter (or hold it and drag the view with another finger): moves the selection along that axis (rotates/scales with those tools)'],
    ['Gizmo handles', 'Drag an arrow, ring or square to constrain'],
    ['Nav ball (top right)', 'Drag to orbit · tap an axis for that view'],
    ['Tap a tool again', 'Back to the Select tool'],
    ['Double-tap an edge', 'Select its edge loop (a vertex or face: the whole piece)'],
    ['◎ chip (Edit Mode)', 'Proportional editing: nearby vertices follow; set the falloff with the slider'],
    ['Brush mode (top bar)', 'Paint: Vertex (Color attribute) or Texture (unwrapped, symmetric with Mirror) · Pick samples a color'],
  ];
  return (
    <Sheet title="Gestures">
      <dl class="help">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <button
        class="btn wide"
        onClick={() => {
          void setSetting('seenHelp', true);
          S.sheet.value = null;
        }}
      >
        {Icon.check({ size: 20 })}
        <span class="btn-label">Got it</span>
      </button>
    </Sheet>
  );
}

/** Texture Paint options for the active object: size, unwrap again, export, remove. */
export function TextureSheet({ app }: { app: App }) {
  void S.sceneRev.value;
  const o = app.active;
  const img = o?.texture ? app.project.images.find((i) => i.id === o.texture) : undefined;
  return (
    <Sheet title="Paint texture">
      {o && img ? (
        <>
          <p class="note">
            <b>{img.name}</b> · {img.width}×{img.height} px · painted over the colors of <b>{o.name}</b>. Mirror halves share their UVs, so
            painting is symmetric.
          </p>
          <div class="row gap wrap">
            <IconButton icon={Icon.share({ size: 20 })} label="Export PNG" onClick={() => void app.exportTexturePng()} />
            <IconButton
              icon={Icon.sphere({ size: 20 })}
              label="Unwrap again"
              onClick={() => {
                if (confirm('Unwrap again? The islands move, so the paint is cleared (Undo brings it back).')) app.reunwrap();
              }}
            />
            <IconButton
              icon={Icon.trash({ size: 20 })}
              label="Remove"
              onClick={() => {
                app.removePaintTexture();
                S.sheet.value = null;
              }}
            />
          </div>
          <p class="note">
            The Blender add-on brings the texture in packed, mixed over the base color by its alpha. OBJ export writes a flattened PNG
            (paint over colors) per painted object.
          </p>
        </>
      ) : (
        <p class="note">This object has no paint texture.</p>
      )}
    </Sheet>
  );
}
