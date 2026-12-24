import { readPreference, savePreference } from './preference';

export interface SplitterOptions {
  workspace: HTMLElement;
  leftPane: HTMLElement;
  rightPane: HTMLElement;
  leftHandle: HTMLElement;
  rightHandle: HTMLElement;
}

const STORAGE_LEFT_KEY = 'latex-cv-editor:leftWidth';
const STORAGE_RIGHT_KEY = 'latex-cv-editor:rightWidth';

const MIN_LEFT = 180;
const MAX_LEFT = 420;
const MIN_CENTER = 260;
const MIN_RIGHT = 260;

export function initSplitters(opts: SplitterOptions): () => void {
  const savedLeft = Number(readPreference(STORAGE_LEFT_KEY));
  if (Number.isFinite(savedLeft) && savedLeft >= MIN_LEFT && savedLeft <= MAX_LEFT) {
    opts.leftPane.style.width = `${savedLeft}px`;
  }

  const savedRight = Number(readPreference(STORAGE_RIGHT_KEY));
  if (Number.isFinite(savedRight) && savedRight >= MIN_RIGHT) {
    opts.rightPane.style.width = `${savedRight}px`;
  }

  const disposeLeft = attachDrag(opts.leftHandle, (clientX) => {
    const rect = opts.workspace.getBoundingClientRect();
    const rightWidth = opts.rightPane.getBoundingClientRect().width;
    const maxAllowed = Math.min(MAX_LEFT, rect.width - rightWidth - MIN_CENTER);
    const width = clamp(clientX - rect.left, MIN_LEFT, Math.max(MIN_LEFT, maxAllowed));
    opts.leftPane.style.width = `${Math.round(width)}px`;
    savePreference(STORAGE_LEFT_KEY, String(Math.round(width)));
  });

  const disposeRight = attachDrag(opts.rightHandle, (clientX) => {
    const rect = opts.workspace.getBoundingClientRect();
    const leftWidth = opts.leftPane.getBoundingClientRect().width;
    const maxAllowed = rect.width - leftWidth - MIN_CENTER;
    const width = clamp(rect.right - clientX, MIN_RIGHT, Math.max(MIN_RIGHT, maxAllowed));
    opts.rightPane.style.width = `${Math.round(width)}px`;
    savePreference(STORAGE_RIGHT_KEY, String(Math.round(width)));
  });

  return () => {
    disposeLeft();
    disposeRight();
  };
}

/** Returns a cleanup that removes the splitter's pointerdown listener. */
function attachDrag(handle: HTMLElement, onMove: (clientX: number) => void): () => void {
  const onPointerDown = (e: PointerEvent) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');

    const handleMove = (ev: PointerEvent) => {
      onMove(ev.clientX);
    };
    const handleUp = (ev: PointerEvent) => {
      handle.releasePointerCapture(ev.pointerId);
      handle.classList.remove('dragging');
      handle.removeEventListener('pointermove', handleMove);
      handle.removeEventListener('pointerup', handleUp);
      handle.removeEventListener('pointercancel', handleUp);
    };

    handle.addEventListener('pointermove', handleMove);
    handle.addEventListener('pointerup', handleUp);
    handle.addEventListener('pointercancel', handleUp);
  };

  handle.addEventListener('pointerdown', onPointerDown);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    onMove(handle.getBoundingClientRect().x + (event.key === 'ArrowLeft' ? -16 : 16));
  };
  handle.addEventListener('keydown', onKeyDown);
  return () => {
    handle.removeEventListener('pointerdown', onPointerDown);
    handle.removeEventListener('keydown', onKeyDown);
  };
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}
