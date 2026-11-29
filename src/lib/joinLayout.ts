import type { FamilyGraph } from './graph';
import { CARD_H, CARD_W, ROW_H, type Layout, type LayoutLink, type LayoutNode } from './layout';

/**
 * "Wide view" with a person picked: the viewer's tree stays exactly where it is, and the people of the
 * picked person's tree (plus everyone on the chain between the two) are added around it.
 * Each new person is put next to a relative already drawn (parents above, children below, partners and
 * siblings beside), in the nearest free place of that row, preferring the outer side so lines don't cross
 * the existing tree. The lines are then drawn for everyone, and the chain between the two is marked.
 */

const GAP = 26;
const UNIT = CARD_W + GAP;
const STEP = UNIT / 4;

export function layoutExtended(graph: FamilyGraph, base: Layout, extra: Iterable<string>, chain: string[]): Layout {
  const pos = new Map<string, { x: number; y: number }>();
  const rows = new Map<number, number[]>(); // y -> x of every card in that row
  const put = (id: string, x: number, y: number) => {
    pos.set(id, { x, y });
    rows.set(y, [...(rows.get(y) ?? []), x]);
  };
  for (const n of base.nodes) if (!pos.has(n.id)) put(n.id, n.x, n.y);
  const baseIds = new Set(pos.keys());

  const free = (x: number, y: number) => (rows.get(y) ?? []).every((o) => Math.abs(o - x) >= CARD_W + 18);
  /** the nearest place in row y for `count` cards side by side around `want`, outer side first */
  const slot = (want: number, y: number, count: number, out: number) => {
    let best: number | undefined;
    let bestCost = Infinity;
    for (let k = -160; k <= 160; k++) {
      const off = k * STEP;
      const cost = Math.abs(off) * (off === 0 || Math.sign(off) === out ? 1 : 1.7);
      if (cost >= bestCost) continue;
      const start = want + off - ((count - 1) * UNIT) / 2;
      if (Array.from({ length: count }, (_, i) => start + i * UNIT).every((x) => free(x, y))) {
        best = start;
        bestCost = cost;
      }
    }
    return best ?? want + out * UNIT * 8;
  };
  const outward = (x: number) => (x < 0 ? -1 : 1);
  const placed = (list: { id: string }[]) => list.filter((p) => pos.has(p.id)).map((p) => pos.get(p.id)!);
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

  // the couple at the top of the chain are marked together, so the top person's partner is drawn too
  const tops = graph.chainTops(chain);
  let todo = [...new Set([...extra, ...tops.values()])].filter((id) => !pos.has(id) && graph.get(id));
  const wanted = new Set(todo);
  for (let pass = 0; pass < 40 && todo.length; pass++) {
    const left: string[] = [];
    for (const id of todo) {
      if (pos.has(id)) continue;
      // a partner who is also waiting to be placed comes along, as a couple
      const mate = graph.partners(id).find((p) => wanted.has(p.id) && !pos.has(p.id))?.id;
      const kids = placed(graph.children(id));
      const parents = placed(graph.parents(id));
      const partners = placed(graph.partners(id));
      const sibs = placed(graph.siblings(id));
      if (kids.length) {
        const y = kids[0].y - ROW_H;
        const x = avg(kids.map((k) => k.x));
        const start = slot(x, y, mate ? 2 : 1, outward(x));
        put(id, start, y);
        if (mate) put(mate, start + UNIT, y);
      } else if (parents.length) {
        const y = parents[0].y + ROW_H;
        const x = avg(parents.map((p) => p.x));
        const start = slot(x, y, mate ? 2 : 1, outward(x));
        put(id, start, y);
        if (mate) put(mate, start + UNIT, y);
      } else if (partners.length || sibs.length) {
        const a = (partners[0] ?? sibs[0]);
        put(id, slot(a.x + outward(a.x) * UNIT, a.y, 1, outward(a.x)), a.y);
      } else left.push(id);
    }
    if (left.length === todo.length) break;
    todo = left;
  }

  const onChain = new Set([...chain, ...tops.values()]);
  const pairs = new Set(chain.slice(1).map((id, i) => [chain[i], id].sort().join('|')));
  // the top couple: the line between them, and from the partner down to both children on the chain
  for (const [top, mate] of tops) {
    const i = chain.indexOf(top);
    for (const o of [top, chain[i - 1], chain[i + 1]]) pairs.add([mate, o].sort().join('|'));
  }
  const isPair = (a: string, b: string) => pairs.has([a, b].sort().join('|'));
  const nodes: LayoutNode[] = [...pos.entries()].map(([id, p]) => ({
    key: id, id, x: p.x, y: p.y, role: p.y < 0 ? 'ancestor' : p.y > 0 ? 'descendant' : 'sibling',
    added: !baseIds.has(id), onChain: onChain.has(id),
  }));
  const focus = base.nodes.find((n) => n.role === 'focus');
  if (focus) nodes.find((n) => n.id === focus.id)!.role = 'focus';

  // ---- lines: couples side by side, children hanging from the couple; bars of one row get their own heights ----
  const links: LayoutLink[] = [];
  type Bar = { uid: string; sx: number; sy: number; parents: string[]; kids: string[]; left: number; right: number; lane: number; both: boolean };
  const bars: Bar[] = [];
  for (const u of Object.values(graph.unions)) {
    const ps = u.partners.filter((p) => pos.has(p));
    const kids = u.children.filter((c) => pos.has(c));
    if (!ps.length) continue;
    let sx: number;
    let sy: number;
    const both = ps.length === 2 && pos.get(ps[0])!.y === pos.get(ps[1])!.y;
    if (both) {
      const [a, b] = ps.map((p) => pos.get(p)!).sort((m, n) => m.x - n.x);
      links.push({ key: `p:${u.id}`, kind: 'partner', dashed: u.divorced, path: isPair(ps[0], ps[1]), points: [[a.x + CARD_W / 2, a.y], [b.x - CARD_W / 2, b.y]] });
      sx = (a.x + b.x) / 2;
      sy = a.y;
    } else {
      const p = pos.get(ps[0])!;
      sx = p.x;
      sy = p.y + CARD_H / 2;
    }
    if (!kids.length) continue;
    const xs = [sx, ...kids.map((c) => pos.get(c)!.x)];
    bars.push({ uid: u.id, sx, sy, parents: ps, kids, left: Math.min(...xs), right: Math.max(...xs), lane: 0, both });
  }
  const byRow = new Map<number, Bar[]>();
  for (const b of bars) {
    const y = Math.min(...b.kids.map((c) => pos.get(c)!.y));
    byRow.set(y, [...(byRow.get(y) ?? []), b]);
  }
  for (const row of byRow.values()) {
    row.sort((a, b) => a.left - b.left);
    const ends: number[] = [];
    for (const b of row) {
      let lane = ends.findIndex((e) => e < b.left - 12);
      if (lane < 0) lane = ends.length;
      ends[lane] = b.right;
      b.lane = lane;
    }
    const step = Math.min(12, (ROW_H - CARD_H - 24) / Math.max(1, ends.length));
    for (const b of row) b.lane = (b.lane - (ends.length - 1) / 2) * step;
  }
  for (const b of bars) {
    for (const c of b.kids) {
      const k = pos.get(c)!;
      const mid = k.y - ROW_H / 2 + b.lane;
      const via = b.parents.find((p) => isPair(p, c));
      links.push({ key: `d:${b.uid}:${c}`, kind: 'parent', path: Boolean(via), points: [[b.sx, b.sy], [b.sx, mid], [k.x, mid], [k.x, k.y - CARD_H / 2]] });
      // the chain goes through one parent: mark the half of the couple's line from that parent to the middle
      if (via && b.both && !isPair(b.parents[0], b.parents[1])) {
        const p = pos.get(via)!;
        links.push({ key: `h:${b.uid}:${c}`, kind: 'partner', path: true, points: [[p.x + (p.x < b.sx ? CARD_W / 2 : -CARD_W / 2), p.y], [b.sx, b.sy]] });
      }
    }
  }
  // the marked lines are drawn last, over the others
  links.sort((a, b) => Number(Boolean(a.path)) - Number(Boolean(b.path)));
  return { nodes, links };
}
