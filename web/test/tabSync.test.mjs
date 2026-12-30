import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { StaleProjects } from '../src/state/tabSync.ts';

/** A fake of storage.ts's seen map: the revisions this tab has read or written. */
function knownRevisions(pairs) {
  const seen = new Set(pairs);
  return (id, updatedAt) => seen.has(`${id}@${updatedAt}`);
}

describe('StaleProjects', () => {
  it('marks a project another tab wrote even while this tab holds no unsaved edits', () => {
    const stale = new StaleProjects(knownRevisions(['cv@1000']));

    stale.noteOtherTabWrite('cv', 2000);

    assert.equal(stale.has('cv'), true);
  });

  it('does not mark a revision this tab has already read or written', () => {
    const stale = new StaleProjects(knownRevisions(['cv@2000']));

    stale.noteOtherTabWrite('cv', 2000);
    assert.equal(stale.has('cv'), false);

    stale.noteOtherTabWrite('cv', 3000);
    assert.equal(stale.has('cv'), true);
  });

  it('keeps the marker when a write lands between the read and the adoption', () => {
    // runInit: the broadcast for revision 3000 arrives after listProjects()
    // read the older revision 1000, so adopting 1000 must not clear the marker.
    const stale = new StaleProjects(knownRevisions(['cv@1000']));

    stale.noteOtherTabWrite('cv', 3000);
    stale.adopt('cv', 1000);

    assert.equal(stale.has('cv'), true);
  });

  it('clears a marker for an older revision when a newer record is adopted', () => {
    const stale = new StaleProjects(knownRevisions(['cv@1000']));

    stale.noteOtherTabWrite('cv', 2000);
    stale.adopt('cv', 3000);

    assert.equal(stale.has('cv'), false);
  });

  it('clears the marker when the adopted record covers the write that set it', () => {
    // keepAsCopy: the broadcast for revision 3000 arrives while the other
    // tab's version is being read back, and that read already contains 3000.
    const stale = new StaleProjects(knownRevisions(['cv@2000']));

    stale.remove('cv');
    stale.noteOtherTabWrite('cv', 3000);
    stale.adopt('cv', 3000);

    assert.equal(stale.has('cv'), false);
  });

  it('marks a deletion, which adopting records never clears', () => {
    const stale = new StaleProjects(() => true);

    stale.noteOtherTabWrite('cv', null);
    assert.equal(stale.has('cv'), true);

    stale.adopt('cv', 9000);
    assert.equal(stale.has('cv'), true);

    stale.remove('cv');
    assert.equal(stale.has('cv'), false);
  });

  it('keeps a deletion final against a delayed broadcast for an older revision', () => {
    // runInit read the record at revision 2000; before that read was adopted,
    // Tab 3 deleted the project and Tab 2's delayed broadcast for 2000
    // arrived. Broadcasts from distinct tabs are not ordered, so adopting the
    // revision that was read must not unmark the deletion.
    const stale = new StaleProjects(knownRevisions(['cv@1000']));

    stale.noteOtherTabWrite('cv', null);
    stale.noteOtherTabWrite('cv', 2000);
    assert.equal(stale.has('cv'), true);

    stale.adopt('cv', 2000);
    assert.equal(stale.has('cv'), true);

    stale.remove('cv');
    assert.equal(stale.has('cv'), false);
  });

  it('does not let a delayed older revision displace a newer one', () => {
    // Tab 3 wrote 3000 after Tab 2 wrote 2000, but Tab 2's broadcast arrives
    // last. The record read at 2000 must not clear a marker for 3000.
    const stale = new StaleProjects(knownRevisions(['cv@1000']));

    stale.noteOtherTabWrite('cv', 3000);
    stale.noteOtherTabWrite('cv', 2000);
    assert.equal(stale.has('cv'), true);

    stale.adopt('cv', 2000);
    assert.equal(stale.has('cv'), true);

    stale.adopt('cv', 3000);
    assert.equal(stale.has('cv'), false);
  });

  it('still marks a deletion that arrives after a revision', () => {
    // In delivery order, Tab 3's deletion follows Tab 2's write of 2000.
    const stale = new StaleProjects(knownRevisions(['cv@1000']));

    stale.noteOtherTabWrite('cv', 2000);
    stale.noteOtherTabWrite('cv', null);
    assert.equal(stale.has('cv'), true);

    stale.adopt('cv', 9000);
    assert.equal(stale.has('cv'), true);

    stale.remove('cv');
    assert.equal(stale.has('cv'), false);
  });
});
