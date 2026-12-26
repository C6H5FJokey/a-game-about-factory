import { H, W, at, inBounds, xy } from '../model';

export type CameraBounds = { left: number; top: number; right: number; bottom: number; minZoom: number; maxZoom: number };

export class Camera {
  x = 61;
  y = 41.5;
  zoom = 26;
  width = 1;
  height = 1;
  bounds: CameraBounds = { left: 0, top: 0, right: W, bottom: H, minZoom: 8, maxZoom: 72 };

  private targetX: number | null = null;
  private targetY: number | null = null;
  private targetZoom: number | null = null;

  get minZoom() {
    const { left, right, top, bottom, minZoom } = this.bounds;
    return Math.max(minZoom, Math.min(this.width / (right - left), this.height / (bottom - top)));
  }

  get maxZoom() {
    return Math.max(this.bounds.maxZoom, 64);
  }

  private clampZoom(z: number) {
    return Math.max(this.minZoom, Math.min(this.maxZoom, z));
  }

  toScreen(x: number, y: number): [number, number] {
    return [(x - this.x) * this.zoom + this.width / 2, (y - this.y) * this.zoom + this.height / 2];
  }

  toWorld(px: number, py: number): [number, number] {
    return [this.x + (px - this.width / 2) / this.zoom, this.y + (py - this.height / 2) / this.zoom];
  }

  pan(dx: number, dy: number) {
    this.cancelEase();
    this.x -= dx / this.zoom;
    this.y -= dy / this.zoom;
    this.limit();
  }

  scale(atX: number, atY: number, factor: number) {
    this.cancelEase();
    const zoom = this.clampZoom(this.zoom * factor);
    if (zoom === this.zoom) return;
    const [wx, wy] = this.toWorld(atX, atY);
    this.zoom = zoom;
    const [nx, ny] = this.toWorld(atX, atY);
    this.x += wx - nx;
    this.y += wy - ny;
    this.limit();
  }

  aim(x: number, y: number, zoom = this.zoom) {
    this.cancelEase();
    this.x = x;
    this.y = y;
    this.zoom = this.clampZoom(zoom);
    this.limit();
  }

  easeTo(x: number, y: number, zoom?: number) {
    this.targetX = x;
    this.targetY = y;
    this.targetZoom = zoom !== undefined ? this.clampZoom(zoom) : null;
  }

  focus(tile: number, zoom?: number) {
    const [x, y] = xy(tile);
    this.easeTo(x + 0.5, y + 0.5, zoom);
  }

  cancelEase() {
    this.targetX = null;
    this.targetY = null;
    this.targetZoom = null;
  }

  step(dtMs: number) {
    if (this.targetX === null || this.targetY === null) return;
    const alpha = 1 - Math.exp(-Math.min(dtMs, 64) * 0.012);
    this.x += (this.targetX - this.x) * alpha;
    this.y += (this.targetY - this.y) * alpha;
    if (this.targetZoom !== null) {
      this.zoom += (this.targetZoom - this.zoom) * alpha;
    }
    this.limit();
    if (
      Math.abs(this.targetX - this.x) < 0.03 &&
      Math.abs(this.targetY - this.y) < 0.03 &&
      (this.targetZoom === null || Math.abs(this.targetZoom - this.zoom) < 0.08)
    ) {
      this.x = this.targetX;
      this.y = this.targetY;
      if (this.targetZoom !== null) this.zoom = this.targetZoom;
      this.limit();
      this.cancelEase();
    }
  }

  tileAt(px: number, py: number) {
    const [wx, wy] = this.toWorld(px, py);
    return inBounds(this.bounds, wx, wy) ? at(Math.floor(wx), Math.floor(wy)) : -1;
  }

  private limit() {
    const { left, right, top, bottom } = this.bounds;
    const margin = 4;
    this.x = Math.max(left - margin, Math.min(right + margin, this.x));
    this.y = Math.max(top - margin, Math.min(bottom + margin, this.y));
  }
}
