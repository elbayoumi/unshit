/*
 * Groups equal token windows. Tokens are interned to integers and each window
 * gets a rolling hash, so a position costs O(1) unless an equal window exists.
 * A hash hit is always confirmed token by token, so collisions cost time only.
 */

/** Odd, so multiplying by it loses no information modulo 2^32. */
const DEFAULT_HASH_BASE = 1000003;

interface Group<T> {
  ids: Int32Array;
  start: number;
  members: T[];
}

export class WindowIndex<T> {
  private readonly tokenIds = new Map<string, number>();
  private readonly byHash = new Map<number, Group<T>[]>();
  private readonly ordered: Group<T>[] = [];

  constructor(private readonly size: number, private readonly hashBase = DEFAULT_HASH_BASE) {}

  /** Adds each window of one token stream for which `memberAt` returns a value. */
  addStream(tokens: ReadonlyArray<{ norm: string }>, memberAt: (start: number) => T | undefined): void {
    const { size, hashBase } = this;
    if (tokens.length < size) return;
    const ids = Int32Array.from(tokens, (token) => this.intern(token.norm));
    let leading = 1;
    for (let i = 1; i < size; i += 1) leading = Math.imul(leading, hashBase);
    let hash = 0;
    for (let end = 0; end < ids.length; end += 1) {
      if (end >= size) hash = (hash - Math.imul(ids[end - size]!, leading)) | 0;
      hash = (Math.imul(hash, hashBase) + ids[end]!) | 0;
      const start = end - size + 1;
      if (start < 0) continue;
      const member = memberAt(start);
      if (member !== undefined) this.insert(hash, ids, start, member);
    }
  }

  /** Members of each distinct window, in the order the window was first added. */
  *groups(): Iterable<T[]> {
    for (const group of this.ordered) yield group.members;
  }

  private intern(norm: string): number {
    let id = this.tokenIds.get(norm);
    if (id === undefined) {
      id = this.tokenIds.size + 1;
      this.tokenIds.set(norm, id);
    }
    return id;
  }

  private insert(hash: number, ids: Int32Array, start: number, member: T): void {
    let candidates = this.byHash.get(hash);
    if (!candidates) this.byHash.set(hash, candidates = []);
    let group = candidates.find((candidate) => this.sameWindow(candidate, ids, start));
    if (!group) {
      group = { ids, start, members: [] };
      candidates.push(group);
      this.ordered.push(group);
    }
    group.members.push(member);
  }

  private sameWindow(group: Group<T>, ids: Int32Array, start: number): boolean {
    for (let i = 0; i < this.size; i += 1) {
      if (group.ids[group.start + i] !== ids[start + i]) return false;
    }
    return true;
  }
}
