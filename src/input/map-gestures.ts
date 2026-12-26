import type { Camera } from '../render/camera';

type Point = { x: number; y: number };

export interface MapGestureActions {
  tap(tile: number, pointerType: string): void;
  hover(tile: number): void;
  canDragRoute(): boolean;
  startRoute(tile: number): boolean;
  route(from: number, to: number): void;
  finishRoute(keep: boolean, pointerType: string): void;
  startHarvest(tile: number, pointer: number): void;
  stopHarvest(): void;
  cancelTool(): void;
}

export function bindMapGestures(canvas: HTMLCanvasElement, camera: Camera, actions: MapGestureActions) {
  const pointers = new Map<number, Point>();
  let start: Point | undefined;
  let moved = false;
  let multitouch = false;
  let startTile = -1;
  let lastDrawn = -1;
  let routeAllowed = false;
  let gesture: 'pan' | 'route' = 'pan';
  let activeButton = 0;

  const local = (e: PointerEvent | WheelEvent): Point => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const tileAt = (p: Point) => camera.tileAt(p.x, p.y);
  const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

  const drawTo = (p: Point) => {
    const tile = tileAt(p);
    if (tile < 0 || tile === lastDrawn) return;
    actions.route(lastDrawn, tile);
    lastDrawn = tile;
  };

  canvas.addEventListener('pointerdown', e => {
    if (e.button === 2) {
      // Right-click: if tool active cancel on click, or pan if dragged!
      e.preventDefault();
    } else if (e.button !== 0 && e.button !== 1) {
      return;
    }
    if (e.button === 1) e.preventDefault();

    const p = local(e);
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, p);

    if (pointers.size === 1) {
      start = p;
      moved = false;
      multitouch = false;
      activeButton = e.button;
      gesture = 'pan';
      startTile = tileAt(p);
      routeAllowed = e.button === 0 && startTile >= 0 && actions.canDragRoute();
      if (e.button === 0 && !routeAllowed && startTile >= 0) {
        actions.startHarvest(startTile, e.pointerId);
      }
    } else {
      if (gesture === 'route') actions.finishRoute(false, e.pointerType);
      multitouch = true;
      gesture = 'pan';
      actions.stopHarvest();
    }
  });

  canvas.addEventListener('pointermove', e => {
    const past = pointers.get(e.pointerId);
    const p = local(e);
    if (!past) {
      if (!pointers.size && e.pointerType === 'mouse') {
        actions.hover(tileAt(p));
      }
      return;
    }
    if (pointers.size === 2) {
      const other = Array.from(pointers.entries()).find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        camera.pan((p.x - past.x) / 2, (p.y - past.y) / 2);
        camera.scale((p.x + other.x) / 2, (p.y + other.y) / 2, dist(p, other) / Math.max(2, dist(past, other)));
      }
    } else if (pointers.size === 1) {
      if (!moved && !multitouch && start && dist(p, start) > 6) {
        moved = true;
        if (routeAllowed && actions.startRoute(startTile)) {
          gesture = 'route';
          lastDrawn = startTile;
        }
      }
      if (moved || multitouch) {
        actions.stopHarvest();
        if (gesture === 'route') drawTo(p);
        else camera.pan(p.x - past.x, p.y - past.y);
      }
    }
    pointers.set(e.pointerId, p);
  });

  function finish(e: PointerEvent, allowTap: boolean) {
    if (!pointers.has(e.pointerId)) return;
    actions.stopHarvest();
    pointers.delete(e.pointerId);
    if (pointers.size) return;

    if (gesture === 'route') {
      if (allowTap) drawTo(local(e));
      actions.finishRoute(allowTap, e.pointerType);
      return;
    }
    if (allowTap && !moved && !multitouch) {
      if (activeButton === 2) {
        actions.cancelTool();
      } else if (activeButton === 0) {
        const tile = tileAt(local(e));
        if (tile >= 0) actions.tap(tile, e.pointerType);
      }
    }
  }

  window.addEventListener('pointerup', e => {
    if (pointers.has(e.pointerId)) finish(e, document.elementFromPoint(e.clientX, e.clientY) === canvas);
  });
  window.addEventListener('pointercancel', e => finish(e, false));
  window.addEventListener('blur', () => {
    if (gesture === 'route') actions.finishRoute(false, 'mouse');
    actions.stopHarvest();
    pointers.clear();
    gesture = 'pan';
  });
  canvas.addEventListener('pointerleave', () => actions.hover(-1));
  canvas.addEventListener('auxclick', e => { if (e.button === 1) e.preventDefault(); });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const { x, y } = local(e);
    camera.scale(x, y, Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.032 : 0.0014)));
  }, { passive: false });
}
