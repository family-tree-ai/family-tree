import type { FamilyData, Person, Union } from '../types';

/** Fast lookups over the family data. Rebuilt whenever the data changes. */
export class FamilyGraph {
  readonly people: Record<string, Person>;
  readonly unions: Record<string, Union>;
  private parentUnion = new Map<string, Union>();
  private ownUnions = new Map<string, Union[]>();

  constructor(data: FamilyData) {
    this.people = data.people;
    this.unions = data.unions;
    for (const u of Object.values(data.unions)) {
      for (const c of u.children) this.parentUnion.set(c, u);
      for (const p of u.partners) {
        const list = this.ownUnions.get(p) ?? [];
        list.push(u);
        this.ownUnions.set(p, list);
      }
    }
    // Order relationships chronologically: by marriage date; without dates, a divorced one is assumed earlier.
    const order = (u: Union) => u.marriage?.date ?? (u.divorced ? '0000' : '9999');
    for (const list of this.ownUnions.values()) list.sort((a, b) => order(a).localeCompare(order(b)));
  }

  get(id: string | undefined): Person | undefined {
    return id ? this.people[id] : undefined;
  }

  /** The union this person was born into (their parents). */
  parentsUnion(id: string): Union | undefined {
    return this.parentUnion.get(id);
  }

  parents(id: string): Person[] {
    return (this.parentUnion.get(id)?.partners ?? []).map((p) => this.people[p]).filter(Boolean);
  }

  father(id: string): Person | undefined {
    const ps = this.parents(id);
    return ps.find((p) => p.sex === 'M') ?? (ps.length === 2 && ps[1].sex !== 'M' ? ps[0] : undefined);
  }

  mother(id: string): Person | undefined {
    const ps = this.parents(id);
    const dad = this.father(id);
    return ps.find((p) => p.sex === 'F') ?? ps.find((p) => p !== dad);
  }

  /** Unions in which this person is a partner (marriages / relationships). */
  unionsOf(id: string): Union[] {
    return this.ownUnions.get(id) ?? [];
  }

  partners(id: string): Person[] {
    const out: Person[] = [];
    for (const u of this.unionsOf(id)) {
      for (const p of u.partners) if (p !== id && this.people[p]) out.push(this.people[p]);
    }
    return out;
  }

  children(id: string): Person[] {
    const seen = new Set<string>();
    const out: Person[] = [];
    for (const u of this.unionsOf(id)) {
      for (const c of u.children) {
        if (!seen.has(c) && this.people[c]) {
          seen.add(c);
          out.push(this.people[c]);
        }
      }
    }
    return out;
  }

  /** Siblings, including half-siblings through either parent. */
  siblings(id: string): Person[] {
    const seen = new Set<string>([id]);
    const out: Person[] = [];
    const add = (cid: string) => {
      if (!seen.has(cid) && this.people[cid]) {
        seen.add(cid);
        out.push(this.people[cid]);
      }
    };
    const pu = this.parentUnion.get(id);
    if (!pu) return out;
    pu.children.forEach(add);
    for (const parent of pu.partners) for (const u of this.unionsOf(parent)) u.children.forEach(add);
    return out;
  }

  isFullSibling(a: string, b: string): boolean {
    const ua = this.parentUnion.get(a);
    return Boolean(ua && ua === this.parentUnion.get(b) && ua.partners.length === 2);
  }

  /**
   * How many people hang below this person in the tree: all descendants plus their partners.
   * Divorced partners are never counted. The person's own partner forms a couple with them and
   * is not counted — unless the person has children with more than one (non-divorced) partner:
   * then each of those partners heads a separate branch below the person and is counted.
   */
  branchSize(id: string): number {
    const cached = this.branchCache.get(id);
    if (cached !== undefined) return cached;
    const people = new Set<string>();
    const own = this.unionsOf(id);
    const parentPartners = new Set(
      own.filter((u) => u.children.length > 0 && !u.divorced).flatMap((u) => u.partners).filter((p) => p !== id && this.people[p]),
    );
    if (parentPartners.size > 1) parentPartners.forEach((p) => people.add(p));
    const stack = own.flatMap((u) => u.children);
    const visited = new Set<string>([id]);
    while (stack.length) {
      const cur = stack.pop()!;
      if (visited.has(cur) || !this.people[cur]) continue;
      visited.add(cur);
      people.add(cur);
      for (const u of this.unionsOf(cur)) {
        if (!u.divorced) for (const p of u.partners) if (p !== cur && p !== id && this.people[p]) people.add(p);
        stack.push(...u.children);
      }
    }
    this.branchCache.set(id, people.size);
    return people.size;
  }
  private branchCache = new Map<string, number>();

  /** How many generations of ancestors exist above `id` (0 = no parents). `side` limits the first step. */
  depthUp(id: string, side: 'all' | 'father' | 'mother' = 'all'): number {
    const first = side === 'all' ? this.parents(id) : [side === 'father' ? this.father(id) : this.mother(id)].filter(Boolean) as Person[];
    let best = 0;
    for (const p of first) best = Math.max(best, 1 + this.longest(p.id, 'up', new Set([id])));
    return best;
  }

  /** How many generations of descendants exist below `id` (0 = no children). */
  depthDown(id: string): number {
    return this.longest(id, 'down', new Set());
  }

  private longest(id: string, dir: 'up' | 'down', seen: Set<string>): number {
    if (seen.has(id)) return 0; // a loop in bad data
    const cache = dir === 'up' ? this.upCache : this.downCache;
    const hit = cache.get(id);
    if (hit !== undefined) return hit;
    seen.add(id);
    let best = 0;
    for (const p of dir === 'up' ? this.parents(id) : this.children(id)) best = Math.max(best, 1 + this.longest(p.id, dir, seen));
    seen.delete(id);
    cache.set(id, best);
    return best;
  }
  private upCache = new Map<string, number>();
  private downCache = new Map<string, number>();

  /**
   * The shortest chain of family links (parent, child, partner) from `a` to `b`, both included;
   * blood links are tried before marriages, so a cousin is reached through the grandparents. [] if not related.
   */
  chain(a: string, b: string): string[] {
    if (!this.get(a) || !this.get(b)) return [];
    const prev = new Map<string, string | null>([[a, null]]);
    const queue = [a];
    while (queue.length && !prev.has(b)) {
      const cur = queue.shift()!;
      for (const p of [...this.parents(cur), ...this.children(cur), ...this.partners(cur)]) {
        if (!prev.has(p.id)) {
          prev.set(p.id, cur);
          queue.push(p.id);
        }
      }
    }
    if (!prev.has(b)) return [];
    const out: string[] = [];
    for (let c: string | null = b; c; c = prev.get(c) ?? null) out.unshift(c);
    return out;
  }

  /**
   * The top of a chain: where it goes up to a parent and back down to another child of theirs, the couple
   * at that top are both common ancestors, so the other partner belongs with them. Maps each such top
   * person to that partner (only when both children were born to that same couple).
   */
  chainTops(chain: string[]): Map<string, string> {
    const out = new Map<string, string>();
    const on = new Set(chain);
    for (let i = 1; i < chain.length - 1; i++) {
      const [down1, top, down2] = [chain[i - 1], chain[i], chain[i + 1]];
      const u = this.unionsOf(top).find((x) => x.children.includes(down1) && x.children.includes(down2));
      const mate = u?.partners.find((p) => p !== top && this.people[p]);
      if (mate && !on.has(mate)) out.set(top, mate);
    }
    return out;
  }

  /** All ancestors of `id` (not including id). */
  ancestors(id: string): Set<string> {
    const out = new Set<string>();
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const p of this.parents(cur)) {
        if (!out.has(p.id)) {
          out.add(p.id);
          stack.push(p.id);
        }
      }
    }
    return out;
  }
}
