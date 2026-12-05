"""
Builds the realistic guide hand for Easy Piano from the MakeHuman base mesh (CC0), using MPFB in Blender.

Run (no rendering, takes a few seconds):
  blender --background --python tools/hand/export_hand.py

Writes
  public/models/hand.bin        skinned right-hand mesh, in the app's hand space at its bind pose
  tools/hand/hand-rig.json      joint positions, lengths and bind angles for src/three/HandRig.ts

App hand space: 1 unit = one white key (23.5 mm), +y = back of the hand, -z = toward the fingertips,
the thumb on -x (right hand). Bones: 0 = hand (palm, wrist, forearm), then for chain c (0 thumb, 1 index,
2 middle, 3 ring, 4 pinky) joint k (0..2): 1 + 3c + k.
"""
import bpy
import bmesh
import json
import math
import os
import struct
from mathutils import Matrix, Vector

from bl_ext.user_default.mpfb.services.humanservice import HumanService

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
KEY = 0.0235 / 1.08  # metres per app unit: a white key is 23.5 mm, and the hand is a pianist-sized 8% larger than the average MakeHuman hand
SCALE = 1.0 / KEY
FOREARM = 0.075  # metres of forearm kept behind the wrist joint (it fades out)
PAD = 0.27  # fingertip pad radius in app units: the tip target sits this far inside the end of the finger
KNUCKLE_CENTRE = Vector((0.0, 0.0, -3.1))  # where the middle of the knuckle line sits in hand space

bm_obj = HumanService.create_human()
rig = HumanService.add_builtin_rig(bm_obj, 'default')
bpy.context.view_layer.update()
W = rig.matrix_world
B = {b.name: (W @ b.head_local, W @ b.tail_local) for b in rig.data.bones}

# ---------- the bones we use ----------
CHAINS = [[f'finger{c + 1}-{k + 1}.R' for k in range(3)] for c in range(5)]
APP_BONE = {}
for c, chain in enumerate(CHAINS):
    for k, name in enumerate(chain):
        APP_BONE[name] = 1 + 3 * c + k
for name in ['wrist.R', 'metacarpal1.R', 'metacarpal2.R', 'metacarpal3.R', 'metacarpal4.R', 'lowerarm02.R', 'lowerarm01.R']:
    APP_BONE[name] = 0

# ---------- hand frame (from the skeleton) ----------
knuckles = [B[CHAINS[c][0]][0] for c in range(1, 5)]
kc = sum(knuckles, Vector()) / 4
wrist = B['wrist.R'][0]
F = (kc - wrist).normalized()  # toward the fingers
L = (knuckles[0] - knuckles[3])  # pinky -> index, toward the thumb side
L = (L - L.dot(F) * F).normalized()
D = F.cross(L).normalized()  # back of the hand (right hand)
# app axes in Blender coordinates: x = -L, y = D, z = -F
R = Matrix((-L, D, -F))  # rows: dot products give app coordinates


def to_app(p):
    return Vector(R @ ((p - kc) * SCALE)) + KNUCKLE_CENTRE


# ---------- the mesh: keep the hand and a bit of forearm ----------
for m in list(bm_obj.modifiers):
    if m.type == 'MASK':
        bm_obj.modifiers.remove(m)
bpy.context.view_layer.update()


def evaluated_coords():
    """Vertex positions with the body shape (shape keys) and the current pose applied."""
    dg = bpy.context.evaluated_depsgraph_get()
    ev = bm_obj.evaluated_get(dg)
    me_eval = ev.to_mesh()
    out = [ev.matrix_world @ v.co for v in me_eval.vertices]
    ev.to_mesh_clear()
    return out


coords = evaluated_coords()

gname = {g.index: g.name for g in bm_obj.vertex_groups}
body_idx = bm_obj.vertex_groups['body'].index
keep = set()
weights = {}
for v in bm_obj.data.vertices:
    in_body = any(g.group == body_idx and g.weight > 0.5 for g in v.groups)
    if not in_body:
        continue
    ws = {}
    for g in v.groups:
        n = gname[g.group]
        if n in B and g.weight > 0:
            ws[n] = ws.get(n, 0) + g.weight
    if not ws:
        continue
    dom = max(ws, key=ws.get)
    p = coords[v.index]
    is_hand = dom in APP_BONE and not dom.startswith('lowerarm')
    near_wrist = dom.startswith('lowerarm02') and (p - wrist).dot(-F) < FOREARM
    if dom == 'lowerarm02.R' and (p - wrist).dot(-F) < FOREARM:
        is_hand = True
    if is_hand or near_wrist:
        keep.add(v.index)
        app = {}
        for n, w in ws.items():
            if n in APP_BONE:
                app[APP_BONE[n]] = app.get(APP_BONE[n], 0) + w
        weights[v.index] = app


# ---------- chain specs (app space, bind pose) ----------
def rot_y(a):
    return Matrix.Rotation(a, 3, 'Y')


def rot_x(a):
    return Matrix.Rotation(a, 3, 'X')


tipdist = {}
for c in range(5):
    name = CHAINS[c][2]
    h, t = B[name]
    d = (t - h).normalized()
    best = 0
    for vi, ws in weights.items():
        b = 1 + 3 * c + 2
        if ws.get(b, 0) >= max(ws.values()) - 1e-9:
            best = max(best, (coords[vi] - h).dot(d))
    tipdist[c] = best

specs = []
chain_points = []  # joint positions of each chain at the bind pose (app space)
frames = []  # bind frames of each joint: (rotation 3x3, position) in app space


def chain_frame(pts, along_first=False):
    """A frame for the chain whose y axis lies in the plane the finger bends in, as close to the back of the hand as possible."""
    import numpy as np
    P = np.array([list(p) for p in pts])
    P = P - P.mean(axis=0)
    nrm = Vector(np.linalg.svd(P)[2][2].tolist())
    up = Vector((0, 1, 0))
    if along_first:
        # the thumb: its first bone points straight ahead in its frame, and it curls toward -y
        d1 = (pts[1] - pts[0]).normalized()
        y = nrm.cross(d1).normalized()
        if y.dot(pts[3] - pts[0]) > 0:  # it curls toward -y at rest, like the fingers
            y = -y
        z = -d1
        x = y.cross(z).normalized()
        return Matrix((x, y, z)).transposed()
    y = (up - up.dot(nrm) * nrm).normalized()
    fwd = (pts[3] - pts[0])
    z = -(fwd - fwd.dot(y) * y).normalized()  # roughly along the finger, pointing back
    x = y.cross(z).normalized()
    z = x.cross(y).normalized()
    return Matrix((x, y, z)).transposed()  # columns: frame axes in hand space


for c in range(5):
    heads = [to_app(B[n][0]) for n in CHAINS[c]]
    tail3 = to_app(B[CHAINS[c][2]][1])
    d3 = (tail3 - heads[2]).normalized()
    tip = heads[2] + d3 * (tipdist[c] * SCALE - PAD)
    pts = heads + [tip]
    lens = [(pts[k + 1] - pts[k]).length for k in range(3)]
    Rf = chain_frame(pts, along_first=(c == 0))
    lp = [Rf.transposed() @ (p - pts[0]) for p in pts]  # in the chain frame
    d1 = (lp[1] - lp[0]).normalized()
    yaw = math.atan2(-d1.x, -d1.z)
    m = math.asin(max(-1, min(1, -d1.y)))
    R0 = rot_y(yaw) @ rot_x(-m)
    d2l = R0.transposed() @ (lp[2] - lp[1]).normalized()
    b1 = math.atan2(-d2l.y, -d2l.z)
    R1 = R0 @ rot_x(-b1)
    d3l = R1.transposed() @ (lp[3] - lp[2]).normalized()
    b2 = math.atan2(-d3l.y, -d3l.z)
    R2 = R1 @ rot_x(-b2)
    q0 = Vector((0, 0, 0))
    q1 = q0 + R0 @ Vector((0, 0, -lens[0]))
    q2 = q1 + R1 @ Vector((0, 0, -lens[1]))
    q3 = q2 + R2 @ Vector((0, 0, -lens[2]))
    p0 = pts[0]
    quat = Rf.to_quaternion()
    print(f'chain {c}: pos {tuple(round(x, 3) for x in p0)} lens {[round(x, 3) for x in lens]} tilt {[round(x, 3) for x in Rf.to_euler("YXZ")]} '
          f'bind yaw {yaw:.3f} m {m:.3f} b1 {b1:.3f} b2 {b2:.3f}  error {(q2 - lp[2]).length:.3f}/{(q3 - lp[3]).length:.3f}')
    specs.append({
        'pos': [round(x, 4) for x in p0],
        'frame': [round(quat.x, 5), round(quat.y, 5), round(quat.z, 5), round(quat.w, 5)],
        'lens': [round(x, 4) for x in lens],
        'bind': [round(yaw, 4), round(m, 4), round(b1, 4), round(b2, 4)],
    })
    frames.append([(Rf @ R, p0 + Rf @ q) for R, q in ((R0, q0), (R1, q1), (R2, q2))])
    chain_points.append([p0 + Rf @ q for q in (q0, q1, q2, q3)])

# ---------- pose the fingers into the planes the app bends them in ----------
def to_blender(p):
    return kc + R.transposed() @ ((p - KNUCKLE_CENTRE) / SCALE)


bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='POSE')
Wi = rig.matrix_world.inverted()
for c in range(5):
    targets = [to_blender(p) for p in chain_points[c]]
    for k, name in enumerate(CHAINS[c]):
        pb = rig.pose.bones[name]
        bpy.context.view_layer.update()
        M = pb.matrix.copy()  # armature space
        head = M.translation.copy()
        cur = (M.to_3x3() @ Vector((0, 1, 0))).normalized()
        want = (Wi.to_3x3() @ (targets[k + 1] - targets[k])).normalized()
        Q = cur.rotation_difference(want).to_matrix().to_4x4()
        pb.matrix = Matrix.Translation(head) @ Q @ Matrix.Translation(-head) @ M
bpy.context.view_layer.update()
bpy.ops.object.mode_set(mode='OBJECT')
coords = evaluated_coords()
for c in range(5):
    for k, name in enumerate(CHAINS[c]):
        pb = rig.pose.bones[name]
        h = to_app(rig.matrix_world @ pb.head)
        assert (h - chain_points[c][k]).length < 0.05, (name, h, chain_points[c][k])

# new object with just the hand
mesh = bpy.data.meshes.new('hand')
bmh = bmesh.new()
src = bmesh.new()
src.from_mesh(bm_obj.data)
src.verts.ensure_lookup_table()
newv = {}
for i in sorted(keep):
    newv[i] = bmh.verts.new(coords[i])
for f in src.faces:
    ids = [v.index for v in f.verts]
    if all(i in newv for i in ids):
        try:
            bmh.faces.new([newv[i] for i in ids])
        except ValueError:
            pass
# drop loose vertices
for v in [v for v in bmh.verts if not v.link_faces]:
    bmh.verts.remove(v)
order = [i for i in sorted(keep) if newv[i].is_valid]
bmh.to_mesh(mesh)
bmh.free()
src.free()
hand = bpy.data.objects.new('hand', mesh)
bpy.context.scene.collection.objects.link(hand)
groups = [hand.vertex_groups.new(name=f'b{j}') for j in range(16)]
for new_i, old_i in enumerate(order):
    for b, w in weights[old_i].items():
        groups[b].add([new_i], w, 'REPLACE')

# ---------- fingernails ----------
# The MakeHuman fingertips have the nail modelled in: a fold (a groove in the surface) runs around
# each nail. Each fingertip is rolled about its bone by a different amount, so the nail is not
# simply "on top": a nail outline (roll, width, where the cuticle sits) is fitted to that fold,
# finger by finger: the outline that runs along the most groove without taking any in.


def nail_field(q, L3, nl):
    """Signed distance-like value to the nail's outline at a point q in the last bone's frame:
    0 on the outline, > 0 on the nail."""
    cx, cy = nl['centre']
    qx, qy = q.x - cx, q.y - cy
    facing = (qx * math.sin(nl['roll']) + qy * math.cos(nl['roll'])) / (math.hypot(qx, qy) or 1)
    along = -q.z
    side = (facing - nl['side']) / 0.22  # across the finger
    base = (along - L3 * nl['base']) / 0.22  # the cuticle
    tip = (L3 + PAD * 0.75 - along) / 0.12  # the free edge, just past the fingertip
    k = 4.0
    return -math.log(math.exp(-k * side) + math.exp(-k * base) + math.exp(-k * tip)) / k


def fit_nails():
    bmn = bmesh.new()
    bmn.from_mesh(mesh)
    bmn.normal_update()
    dominant = [max(weights[order[v.index]].items(), key=lambda t: t[1])[0] for v in bmn.verts]
    out = []
    for c in range(5):
        tip_bone = 3 + 3 * c
        Rj, pj = frames[c][2]
        L3 = specs[c]['lens'][2]

        def local(co):
            return Rj.transposed() @ (to_app(co) - pj)

        # the middle of the fingertip (the bone runs a little off it)
        pts = [local(v.co) for v in bmn.verts if dominant[v.index] == tip_bone]
        mid = [q for q in pts if L3 * 0.35 < -q.z < L3 * 0.85]
        centre = (sum(q.x for q in mid) / len(mid), sum(q.y for q in mid) / len(mid))
        # the grooves on the fingertip, weighted by how deep they are
        grooves = []
        for e in bmn.edges:
            if len(e.link_faces) != 2 or any(dominant[v.index] != tip_bone for v in e.verts):
                continue
            bend = e.calc_face_angle_signed(0)  # > 0: a groove, as Blender counts it here
            if bend > math.radians(3):
                q = local((e.verts[0].co + e.verts[1].co) / 2)
                if -q.z > L3 * 0.2:
                    grooves.append((q, bend * e.calc_length()))
        best = None
        for roll in range(-90, 91, 3):
            for side in (0.25, 0.35, 0.45, 0.55, 0.65):
                for base in (0.3, 0.4, 0.5, 0.6, 0.7):
                    nl = {'centre': centre, 'roll': math.radians(roll), 'side': side, 'base': base}
                    on = inside = 0.0
                    for q, w in grooves:
                        f = nail_field(q, L3, nl)
                        if abs(f) < 0.3:
                            on += w
                        elif f > 0.3:
                            inside += w
                    score = on - 2 * inside
                    if best is None or score > best[0]:
                        best = (score, nl, on, inside)
        score, nl, on, inside = best
        out.append(nl)
        print(f'nail {c}: rolled {math.degrees(nl["roll"]):+.0f} deg, side {nl["side"]}, cuticle at {nl["base"]} of the bone,'
              f' groove on the outline {on:.4f}, inside {inside:.4f}')
    bmn.free()
    return out


nails = fit_nails()

# smooth it: one level of subdivision (the weights are interpolated)
sub = hand.modifiers.new('sub', 'SUBSURF')
sub.levels = int(os.environ.get('HAND_SUBDIV', 1))  # HAND_SUBDIV=0: the raw mesh, for inspection
sub.render_levels = sub.levels
sub.boundary_smooth = 'PRESERVE_CORNERS'
dg = bpy.context.evaluated_depsgraph_get()
hev = hand.evaluated_get(dg)
hm = hev.to_mesh(preserve_all_data_layers=True, depsgraph=dg)
print('hand mesh', len(mesh.vertices), '->', len(hm.vertices), 'verts')

# ---------- write the mesh ----------
hm.calc_loop_triangles()
dl = hm.vertices
dverts = [v.groups for v in dl]
n = len(dl)
pos = []
skin = []
extra = []  # nail (0..1), fade (0..1)
wristApp = to_app(wrist)
for i, v in enumerate(dl):
    p = to_app(hand.matrix_world @ v.co)
    pos.append(p)
    ws = sorted(((int(hand.vertex_groups[g.group].name[1:]), g.weight) for g in v.groups if g.weight > 1e-4), key=lambda t: -t[1])[:4]
    tot = sum(w for _, w in ws) or 1
    ws = [(b, w / tot) for b, w in ws] + [(0, 0.0)] * (4 - len(ws))
    skin.append(ws)
    # forearm fade: fully opaque up to the wrist, gone at the cut
    behind = p.z - wristApp.z
    fade = 1 - max(0.0, min(1.0, (behind - 0.2) / (FOREARM * SCALE - 0.5)))
    # fingernail, fitted to the modelled nail (see fit_nails).
    # Stored as a smooth signed distance to the nail's outline (0.5 on the edge, more inside,
    # less outside), not as on/off: the GPU blends it linearly across each triangle and the
    # shader cuts it at 0.5, so the edge is crisp and rounded instead of smeared over the skin.
    nail = 0.0
    b, w = ws[0]
    if b > 0 and (b - 1) % 3 == 2 and w > 0.4:
        c = (b - 1) // 3
        Rj, pj = frames[c][2]
        local = Rj.transposed() @ (p - pj)
        field = nail_field(local, specs[c]['lens'][2], nails[c])
        nail = 0.5 + 0.5 * max(-1.0, min(1.0, field))
    extra.append((nail, fade))

tris = [tuple(t.vertices) for t in hm.loop_triangles]
out = os.environ.get('HAND_OUT') or os.path.join(ROOT, 'public', 'models')
os.makedirs(out, exist_ok=True)
with open(os.path.join(out, 'hand.bin'), 'wb') as f:
    # header: magic, version, vertex count, triangle count
    f.write(struct.pack('<4sIII', b'HAND', 1, n, len(tris)))
    for p in pos:
        f.write(struct.pack('<3f', p.x, p.y, p.z))
    for ws in skin:
        f.write(struct.pack('<4B', *[b for b, _ in ws]))
    for ws in skin:
        q = [round(w * 255) for _, w in ws]
        q[0] += 255 - sum(q)
        f.write(struct.pack('<4B', *q))
    for nail, fade in extra:
        f.write(struct.pack('<2B', round(nail * 255), round(fade * 255)))
    idx_fmt = '<3H' if n < 65536 else '<3I'
    for t in tris:
        f.write(struct.pack(idx_fmt, *t))
json.dump({'scale_m_per_unit': KEY, 'chains': specs}, open(os.path.join(HERE, 'hand-rig.json'), 'w'), indent=1)
print('wrote', n, 'verts', len(tris), 'triangles; nails', sum(1 for e in extra if e[0] > 0.5), 'size', os.path.getsize(os.path.join(out, 'hand.bin')))
