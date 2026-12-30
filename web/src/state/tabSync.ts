/**
 * Which stored projects another tab has written since this tab last read
 * them. Before an unconditional write (a page that is going away) such a
 * project is forked to a copy instead, so neither tab's edits are lost.
 *
 * A broadcast names the revision it wrote. One for a revision this tab
 * already knows cannot make the project stale, whenever the message arrives;
 * and a record adopted from storage covers every earlier or equal revision.
 * Together they make the tracking independent of when a message is delivered
 * relative to the IndexedDB read that adopts the record. Messages from
 * distinct tabs are not ordered either, so a marker only grows stronger: a
 * deletion is final until this tab writes or forks the project, and an older
 * revision never displaces a newer one.
 */
export class StaleProjects {
  /** For every stale project, the revision that made it stale; null when it was deleted. */
  private revisions = new Map<string, number | null>();
  private knowsRevision: (id: string, updatedAt: number) => boolean;

  constructor(knowsRevision: (id: string, updatedAt: number) => boolean) {
    this.knowsRevision = knowsRevision;
  }

  /** Another tab wrote or deleted a project, announcing the revision now stored. */
  noteOtherTabWrite(id: string, updatedAt: number | null): void {
    if (updatedAt !== null && this.knowsRevision(id, updatedAt)) return;
    const revision = this.revisions.get(id);
    // Delivery order across distinct sender tabs is not the order the writes
    // landed in storage, so the marker only strengthens: a deletion stays
    // final, and an older revision never displaces a newer one.
    if (revision === null) return;
    if (revision !== undefined && updatedAt !== null && revision >= updatedAt) return;
    this.revisions.set(id, updatedAt);
  }

  has(id: string): boolean {
    return this.revisions.has(id);
  }

  /**
   * This tab adopted `updatedAt` from storage. Every write that marked the
   * project stale at an earlier or equal revision is part of that record.
   */
  adopt(id: string, updatedAt: number): void {
    const revision = this.revisions.get(id);
    if (revision !== undefined && revision !== null && revision <= updatedAt) {
      this.revisions.delete(id);
    }
  }

  /** This tab wrote its own record for the project, or forked it away. */
  remove(id: string): void {
    this.revisions.delete(id);
  }
}
