import {
  CityField, Field, H, HZ, Kind, Meta, STEP, Terrain, W,
  cell, cityValue, isPowerNode, isTransport, wirePortsOf, wireSpanOf, xy, type PreviewCell,
} from '../model';
import { content, ArrivalRecord, CargoRecord } from '../generated-content';
import { beltArrivalData, cargoIndex, design, gridStats, transportPorts, wireLinks } from '../sim-data';
import { evaluateWire, machineAnchor, machinePortTiles, machineSize, previewPorts, transportLinks } from '../machine-layout';
import { Camera } from './camera';
import { INSTANCED_FS, INSTANCED_VS, TERRAIN_FS, TERRAIN_VS } from './shaders';

type Color = [number, number, number, number];
const rgba = (r: number, g: number, b: number, a = 1): Color => [r / 255, g / 255, b / 255, a];

// Nocturne Observatory × Solar Dawn palette
const COL_DARK = rgba(8, 13, 24);
const COL_CHASSIS = rgba(19, 30, 48);
const COL_CHASSIS_HI = rgba(33, 49, 74);
const COL_FRAME = rgba(68, 96, 132);
const COL_CYAN = rgba(56, 189, 248);
const COL_TEAL = rgba(34, 211, 238);
const COL_AMBER = rgba(245, 158, 11);
const COL_GOLD = rgba(253, 224, 138);
const COL_EMERALD = rgba(52, 211, 153);
const COL_CORAL = rgba(251, 113, 133);
const COL_VIOLET = rgba(168, 130, 255);
const COL_SHADOW = rgba(3, 6, 14, 0.62);

const BELT_TIER_COLORS: Color[] = [
  rgba(128, 156, 186),
  rgba(148, 178, 206), // Mk.1 Steel
  COL_CYAN,            // Mk.2 Cryo Cyan
  COL_AMBER,           // Mk.3 Solar Amber
  COL_VIOLET,          // Mk.4 Superconductor Violet
];

const ITEM_COLORS: Color[] = content.items.map(it =>
  it ? rgba(it.color[0], it.color[1], it.color[2]) : COL_DARK,
);
const ITEM_SHAPES: number[] = content.items.map(it => it?.shape ?? 0);

export type RenderScene = {
  data: Int32Array;
  preview: PreviewCell[];
  selected: number;
  hovered: number;
  wireMode: boolean;
  wireOrigin: number;
  powerOverlay: boolean;
  orbitMode: boolean;
  areaBox: [number, number] | null;
  now: number;
  tick: number;
  chipTile: number;
  chip: number;
};

export class Renderer {
  readonly camera = new Camera();
  private gl: WebGL2RenderingContext;
  private terrainProg!: WebGLProgram;
  private instProg!: WebGLProgram;
  private terrainVao!: WebGLVertexArrayObject;
  private instVao!: WebGLVertexArrayObject;
  private instBuf!: WebGLBuffer;
  private mapTex!: WebGLTexture;

  private uTerrCam!: WebGLUniformLocation;
  private uTerrView!: WebGLUniformLocation;
  private uTerrZoom!: WebGLUniformLocation;
  private uTerrWorld!: WebGLUniformLocation;
  private uTerrTime!: WebGLUniformLocation;
  private uTerrBeamX!: WebGLUniformLocation;
  private uTerrBeamHalf!: WebGLUniformLocation;
  private uTerrBeamInt!: WebGLUniformLocation;
  private uTerrRegions!: WebGLUniformLocation;

  private uInstCam!: WebGLUniformLocation;
  private uInstView!: WebGLUniformLocation;
  private uInstZoom!: WebGLUniformLocation;

  private values = new Float32Array(120_000);
  private length = 0; // floats written (12 per instance)
  private dirty = true;
  private available = true;
  private mapUploaded = false;
  private lastFrame = 0;
  private small = false;
  private drawn = new Uint8Array(W * H);

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL 2 is required to render Daybreak Factory.');
    this.gl = gl;
    this.setup();
    this.resize(true);
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.available = false; });
    canvas.addEventListener('webglcontextrestored', () => { this.setup(); this.mapUploaded = false; this.available = true; this.dirty = true; });
  }

  private compileProgram(vsSrc: string, fsSrc: string) {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'Shader error');
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'Program link error');
    return prog;
  }

  private setup() {
    const gl = this.gl;
    this.terrainProg = this.compileProgram(TERRAIN_VS, TERRAIN_FS);
    this.instProg = this.compileProgram(INSTANCED_VS, INSTANCED_FS);

    this.uTerrCam = gl.getUniformLocation(this.terrainProg, 'u_camera')!;
    this.uTerrView = gl.getUniformLocation(this.terrainProg, 'u_viewport')!;
    this.uTerrZoom = gl.getUniformLocation(this.terrainProg, 'u_zoom')!;
    this.uTerrWorld = gl.getUniformLocation(this.terrainProg, 'u_worldSize')!;
    this.uTerrTime = gl.getUniformLocation(this.terrainProg, 'u_time')!;
    this.uTerrBeamX = gl.getUniformLocation(this.terrainProg, 'u_beamX')!;
    this.uTerrBeamHalf = gl.getUniformLocation(this.terrainProg, 'u_beamHalf')!;
    this.uTerrBeamInt = gl.getUniformLocation(this.terrainProg, 'u_beamIntensity')!;
    this.uTerrRegions = gl.getUniformLocation(this.terrainProg, 'u_regionsMask')!;

    this.uInstCam = gl.getUniformLocation(this.instProg, 'u_camera')!;
    this.uInstView = gl.getUniformLocation(this.instProg, 'u_viewport')!;
    this.uInstZoom = gl.getUniformLocation(this.instProg, 'u_zoom')!;

    // Terrain fullscreen quad VAO
    this.terrainVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.terrainVao);
    const fsq = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, fsq);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Terrain static map texture (128x84 RGBA8)
    this.mapTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.mapTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Instanced VAO (12 floats = 48 bytes per instance)
    this.instVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.instVao);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.instBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    for (const [slot, offset] of [[1, 0], [2, 16], [3, 32]]) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, 4, gl.FLOAT, false, 48, offset);
      gl.vertexAttribDivisor(slot, 1);
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private uploadTerrainTexture(data: Int32Array) {
    const gl = this.gl;
    const pixels = new Uint8Array(W * H * 4);
    const eastLeft = content.world.regions.eastValley.left;
    const westRight = content.world.regions.westHighland.right;
    for (let i = 0; i < W * H; i++) {
      const x = i % W;
      const region = x >= eastLeft ? 1 : x < westRight ? 2 : 0;
      pixels[i * 4] = cell(data, i, Field.Terrain);
      pixels[i * 4 + 1] = cell(data, i, Field.Ore);
      pixels[i * 4 + 2] = region;
      pixels[i * 4 + 3] = 255;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.mapTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    this.mapUploaded = true;
  }

  invalidateTerrain() {
    this.mapUploaded = false;
  }

  private resize(first = false) {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.camera.width = w;
    this.camera.height = h;
    this.small = matchMedia('(pointer: coarse)').matches || w < 640;
    if (first) {
      const initial = this.small ? Math.max(18, Math.min(28, w / 18)) : Math.max(24, Math.min(34, w / 42));
      this.camera.aim(60, 42, initial);
    }
    this.dirty = true;
  }

  private push(x: number, y: number, w: number, h: number, color: Color, shape = 0, angle = 0, phase = 0, param = 0) {
    if (this.length + 12 > this.values.length) {
      const next = new Float32Array(this.values.length * 2);
      next.set(this.values);
      this.values = next;
    }
    const d = this.values, i = this.length;
    d[i] = x; d[i + 1] = y; d[i + 2] = w; d[i + 3] = h;
    d[i + 4] = color[0]; d[i + 5] = color[1]; d[i + 6] = color[2]; d[i + 7] = color[3];
    d[i + 8] = shape; d[i + 9] = angle; d[i + 10] = phase; d[i + 11] = param;
    this.length += 12;
  }

  private stroke(x1: number, y1: number, x2: number, y2: number, weight: number, color: Color) {
    const dx = x2 - x1, dy = y2 - y1;
    this.push((x1 + x2) / 2, (y1 + y2) / 2, Math.hypot(dx, dy), weight, color, 0, Math.atan2(dy, dx));
  }

  private catenary(x1: number, y1: number, x2: number, y2: number, color: Color, glowColor: Color, pinColor?: Color) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const sag = Math.min(0.62, dist * 0.052);
    const segs = 7;
    let px = x1, py = y1;
    for (let s = 1; s <= segs; s++) {
      const t = s / segs;
      const nx = x1 + (x2 - x1) * t;
      const ny = y1 + (y2 - y1) * t + Math.sin(t * Math.PI) * sag;
      this.stroke(px, py, nx, ny, 0.145, glowColor);
      this.stroke(px, py, nx, ny, 0.068, color);
      px = nx; py = ny;
    }
    const pin = pinColor ?? color;
    this.push(x1, y1, 0.17, 0.17, pin, 2);
    this.push(x2, y2, 0.17, 0.17, pin, 2);
  }

  private drawManhattanRange(anchor: number, kind: number, dir: number, span: number, fillCol: Color, edgeCol: Color) {
    if (anchor < 0 || span <= 0) return;
    const [x0, y0] = xy(anchor);
    const [w, h] = machineSize(kind, dir);
    const cx = x0 + w / 2, cy = y0 + h / 2;
    // Soft diamond backdrop (shape=3 is L1 diamond |u|+|v| <= 1)
    this.push(cx, cy, (span + w * 0.5) * 2, (span + h * 0.5) * 2, fillCol, 3);
    // Exact 8-vertex Manhattan octagon perimeter matching footprint_manhattan <= span!
    const pts: [number, number][] = [
      [x0 + 0.5, y0 - span],
      [x0 + w - 0.5, y0 - span],
      [x0 + w + span, y0 + 0.5],
      [x0 + w + span, y0 + h - 0.5],
      [x0 + w - 0.5, y0 + h + span],
      [x0 + 0.5, y0 + h + span],
      [x0 - span, y0 + h - 0.5],
      [x0 - span, y0 + 0.5],
    ];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      if (Math.hypot(bx - ax, by - ay) > 0.01) {
        this.stroke(ax, ay, bx, by, 0.07, edgeCol);
      }
    }
  }

  private drawCities(data: Int32Array, timeSec: number, beamX: number, beamInt: number) {
    const litMask = data[Meta.OrbitLitMask];
    const victory = data[Meta.VictoryTicks] >= 0;
    for (let c = 0; c < content.world.cities.length; c++) {
      const city = content.world.cities[c];
      const s = city.skyline;
      const isLit = victory || Boolean(litMask & (1 << c));
      const beamHere = beamInt > 0 && Math.abs(s.x + s.w / 2 - beamX) < content.world.orbit.beamHalfWidth * 1.1;

      // City base plinth
      this.push(s.x + s.w / 2, s.y + s.h / 2 + 0.15, s.w - 0.1, s.h - 0.1, COL_SHADOW, 1);
      this.push(s.x + s.w / 2, s.y + s.h / 2, s.w - 0.2, s.h - 0.2, isLit ? rgba(36, 48, 68) : rgba(20, 30, 46), 1);
      this.push(s.x + s.w / 2, s.y + s.h / 2, s.w - 0.45, s.h - 0.45, isLit ? rgba(24, 34, 52) : rgba(13, 21, 35), 1);

      // Architectural blocks with illuminated windows
      const cols = Math.floor(s.w / 1.5);
      const rows = Math.floor(s.h / 1.6);
      for (let r = 0; r < rows; r++) {
        for (let col = 0; col < cols; col++) {
          const bx = s.x + 1.1 + col * 1.45 + (r % 2) * 0.22;
          const by = s.y + 1.1 + r * 1.48;
          if (bx + 0.6 > s.x + s.w || by + 0.5 > s.y + s.h) continue;
          const bCol = isLit ? rgba(54, 72, 98) : rgba(32, 46, 68);
          this.push(bx + 0.06, by + 0.12, 1.05, 0.88, COL_SHADOW, 1);
          this.push(bx, by, 1.02, 0.84, bCol, 1);
          // Windows
          const twinkle = 0.78 + 0.22 * Math.sin(timeSec * 2.1 + col * 3.1 + r * 5.7);
          const winCol: Color = (isLit || beamHere)
            ? rgba(255, 208, 112, (beamHere ? 0.98 : 0.72) * twinkle)
            : rgba(96, 148, 198, 0.32 * twinkle);
          for (let w = -1; w <= 1; w++) {
            this.push(bx + w * 0.26, by, 0.14, 0.24, winCol, 0);
          }
        }
      }
      if (isLit || beamHere) {
        this.push(s.x + s.w / 2, s.y + s.h / 2, s.w * 1.25, s.h * 1.25, rgba(253, 196, 86, beamHere ? 0.22 : 0.10), 2, 0, 0, 1.8);
      }
    }
  }

  private drawBelt(kind: number, x: number, y: number, dir: number, links: number, simSec: number, preview?: Color) {
    const tier = design(kind)?.beltTier ?? 0;
    const rail = preview ?? BELT_TIER_COLORS[tier];
    const rate = tier === 0 ? 120 : (design(kind)?.rate ?? 60);
    // Exact velocity sync: 2 chevrons per tile -> phase moves at 2 * (rate / 60) cycles/sec!
    const phase = (simSec * (rate / 60) * 2.0) % 1;
    const incoming = links & 15, outgoing = links >> 4;
    const reach = (mask: number, flow: number) => (mask & (1 << flow)) ? 0.502 : 0.42;

    if (kind === Kind.Crossing) {
      const under = (dir + 1) % 4;
      const [ux, uy] = STEP[under];
      const uBack = reach(incoming, under), uFront = reach(outgoing, under);
      const uOff = (uFront - uBack) * 0.5;
      this.push(x + ux * uOff, y + uy * uOff, uBack + uFront, 0.58, rail, 6, under * Math.PI / 2, phase, uOff);
      this.push(x, y, 0.78, 0.68, COL_SHADOW, 1, dir * Math.PI / 2);
      const [dx, dy] = STEP[dir];
      const oBack = reach(incoming, dir), oFront = reach(outgoing, dir);
      const oOff = (oFront - oBack) * 0.5;
      this.push(x + dx * oOff, y + dy * oOff, oBack + oFront, 0.62, rail, 6, dir * Math.PI / 2, phase, oOff);
      this.push(x, y, 0.24, 0.20, COL_GOLD, 5, dir * Math.PI / 2);
      return;
    }

    if (kind === Kind.Splitter || kind === Kind.Merger) {
      this.push(x + 0.03, y + 0.05, 0.92, 0.92, COL_SHADOW, 1);
      this.push(x, y, 0.90, 0.90, kind === Kind.Splitter ? COL_CYAN : COL_AMBER, 1);
      this.push(x, y, 0.78, 0.78, COL_CHASSIS, 1);
      this.push(x, y, 0.34, 0.28, kind === Kind.Splitter ? COL_CYAN : COL_AMBER, 5, dir * Math.PI / 2);
      if (kind === Kind.Splitter) {
        const rightDir = (dir + 1) % 4;
        const [rx, ry] = STEP[rightDir];
        this.push(x + rx * 0.25, y + ry * 0.25, 0.24, 0.20, COL_TEAL, 5, rightDir * Math.PI / 2);
      }
      return;
    }

    // Check incoming flows for pure 90-degree curved bends vs straight / T-junctions!
    const hasStraightIn = Boolean(incoming & (1 << dir));
    const rightInFlow = (dir + 3) % 4; // entering from left side -> turns CW (+1) into dir
    const leftInFlow = (dir + 1) % 4;  // entering from right side -> turns CCW (+3) into dir
    const hasCwBend = Boolean(incoming & (1 << rightInFlow));
    const hasCcwBend = Boolean(incoming & (1 << leftInFlow));
    const isPureCurve = !hasStraightIn && (hasCwBend !== hasCcwBend);

    if (!hasStraightIn && hasCwBend && !hasCcwBend) {
      // Pure 90-degree CW curved belt (1.004 matches straight belt 0.502 seam overlap)
      this.push(x, y, 1.004, 1.004, rail, 8, rightInFlow * Math.PI / 2, phase, 1.0);
    } else if (!hasStraightIn && hasCcwBend && !hasCwBend) {
      // Pure 90-degree CCW curved belt
      this.push(x, y, 1.004, 1.004, rail, 8, leftInFlow * Math.PI / 2, phase, -1.0);
    } else {
      // Straight belt (or T-merge with curved side branches seamlessly feeding in!)
      const [dx, dy] = STEP[dir];
      const back = hasStraightIn || (!hasCwBend && !hasCcwBend) ? reach(incoming, dir) : 0.15;
      const front = reach(outgoing, dir);
      const off = (front - back) * 0.5;
      if (hasCwBend) {
        this.push(x, y, 1.004, 1.004, rail, 8, rightInFlow * Math.PI / 2, phase, 1.0);
      }
      if (hasCcwBend) {
        this.push(x, y, 1.004, 1.004, rail, 8, leftInFlow * Math.PI / 2, phase, -1.0);
      }
      if (hasStraightIn || (!hasCwBend && !hasCcwBend)) {
        this.push(x + dx * off, y + dy * off, back + front, 0.68, rail, 6, dir * Math.PI / 2, phase, off);
      }
    }
    if (preview && !isPureCurve && !(outgoing & (1 << dir))) {
      const [dx, dy] = STEP[dir];
      this.push(x + dx * 0.28, y + dy * 0.28, 0.22, 0.20, preview, 5, dir * Math.PI / 2);
    }
  }

  private previewLinks(data: Int32Array, byTile: Map<number, PreviewCell>, part: PreviewCell): number {
    const [x, y] = xy(part.tile);
    const first = transportPorts(part.kind, part.dir, 0);
    const second = transportPorts(part.kind, part.dir, 1);
    const accepts = first.incoming | second.incoming;
    const sends = first.outgoing | second.outgoing;
    let incoming = 0, outgoing = 0;

    for (let flow = 0; flow < 4; flow++) {
      const [dx, dy] = STEP[flow];
      if (accepts & (1 << flow)) {
        const px = x - dx, py = y - dy;
        const prev = px >= 0 && px < W && py >= 0 && py < H ? py * W + px : -1;
        if (prev >= 0) {
          const pp = byTile.get(prev);
          if (pp) {
            const outMask = transportPorts(pp.kind, pp.dir, 0).outgoing | transportPorts(pp.kind, pp.dir, 1).outgoing;
            if (outMask & (1 << flow)) incoming |= 1 << flow;
          } else if (transportLinks(data, part.tile, part.kind, part.dir) & (1 << flow)) {
            incoming |= 1 << flow;
          }
        }
      }
      if (sends & (1 << flow)) {
        const nx = x + dx, ny = y + dy;
        const next = nx >= 0 && nx < W && ny >= 0 && ny < H ? ny * W + nx : -1;
        if (next >= 0) {
          const np = byTile.get(next);
          if (np) {
            const inMask = transportPorts(np.kind, np.dir, 0).incoming | transportPorts(np.kind, np.dir, 1).incoming;
            if (inMask & (1 << flow)) outgoing |= 1 << flow;
          } else if ((transportLinks(data, part.tile, part.kind, part.dir) >> 4) & (1 << flow)) {
            outgoing |= 1 << flow;
          }
        }
      }
    }
    return incoming | (outgoing << 4);
  }

  private drawMachine(
    kind: number, x: number, y: number, dir: number, status: number,
    progress: number, energy: number, timeSec: number, beamX: number, beamInt: number, opacity = 1,
  ) {
    const [w, h] = machineSize(kind, dir);
    const cx = x + w / 2, cy = y + h / 2;
    const running = status === 1;
    const P = (dx: number, dy: number, bw: number, bh: number, col: Color, shape = 0, ang = 0, phase = 0, param = 0) =>
      this.push(cx + dx, cy + dy, bw, bh, opacity === 1 ? col : [col[0], col[1], col[2], col[3] * opacity], shape, ang, phase, param);

    // Grounded drop shadow
    P(0.06, 0.11, w - 0.08, h - 0.08, COL_SHADOW, 1);

    // Accent color by machine family
    let accent = COL_FRAME;
    if (kind === Kind.BasicMiner) accent = rgba(218, 138, 96);
    else if (kind === Kind.IndustrialMiner) accent = COL_CYAN;
    else if (kind === Kind.ReinforcedMiner) accent = COL_VIOLET;
    else if (kind === Kind.Smelter) accent = COL_AMBER;
    else if (kind === Kind.Fabricator) accent = COL_TEAL;
    else if (kind === Kind.Assembler) accent = rgba(250, 178, 72);
    else if (kind === Kind.Splicer) accent = COL_GOLD;
    else if (isPowerNode(kind) || kind === Kind.Battery || kind === Kind.Solar) accent = COL_CYAN;
    else if (kind === Kind.Generator) accent = rgba(245, 134, 66);
    else if (kind === Kind.Depot || kind === Kind.FreightYard) accent = rgba(212, 168, 94);
    else if (kind === Kind.Hub || kind === Kind.Station) accent = COL_GOLD;

    // Outer casing & inner recessed bay
    P(0, 0, w - 0.10, h - 0.10, accent, 1);
    P(0, 0, w - 0.22, h - 0.22, COL_CHASSIS, 1);

    // Custom architectural silhouettes + live animations per machine!
    switch (kind) {
      case Kind.Hub: {
        P(0, 0, 2.35, 2.35, rgba(28, 42, 64), 4);
        P(0, 0, 1.85, 1.85, COL_DARK, 4);
        P(0, 0, 1.45, 1.45, COL_GOLD, 7, 0, 0, 0.14);
        P(0, 0, 0.72, 0.72, COL_AMBER, 4, timeSec * 0.55);
        P(0, 0, 1.65, 1.65, rgba(253, 210, 108, 0.34), 2, 0, 0, 1.6);
        break;
      }
      case Kind.Station: {
        P(0, 0, 2.2, 2.2, rgba(25, 39, 60), 2);
        P(0, 0, 1.9, 1.9, COL_GOLD, 7, 0, 0, 0.12);
        const sweep = running ? timeSec * 1.4 : 0.4;
        P(Math.cos(sweep) * 0.35, Math.sin(sweep) * 0.35, 0.95, 0.14, COL_GOLD, 1, sweep);
        P(0, 0, 0.62, 0.62, COL_AMBER, 2);
        if (running) P(0, 0, 2.6, 2.6, rgba(253, 210, 108, 0.30), 2, 0, 0, 1.4);
        break;
      }
      case Kind.Pole: {
        P(0, 0, 0.56, 0.56, COL_CHASSIS_HI, 4);
        P(0, 0, 0.28, 0.28, COL_TEAL, 2);
        P(0, 0, 0.78, 0.78, rgba(56, 189, 248, 0.35), 2, 0, 0, 2.0);
        break;
      }
      case Kind.Substation: {
        P(0, 0, 1.35, 1.35, COL_CHASSIS_HI, 4);
        P(0, 0, 1.05, 1.05, COL_CYAN, 7, 0, 0, 0.16);
        P(0, 0, 0.48, 0.48, COL_TEAL, 2);
        P(0, 0, 1.75, 1.75, rgba(56, 189, 248, 0.36), 2, 0, 0, 1.8);
        break;
      }
      case Kind.BasicMiner:
      case Kind.IndustrialMiner:
      case Kind.ReinforcedMiner: {
        const stroke = running ? Math.sin(timeSec * 8 + x) * 0.14 : 0;
        P(0, 0, 1.25, 1.25, COL_DARK, 4);
        P(0, stroke, 0.44, 0.95, accent, 1);
        P(0, 0, 0.64, 0.64, COL_GOLD, 4, running ? timeSec * 2.5 : 0);
        if (running) P(0, 0, 1.25, 1.25, [accent[0], accent[1], accent[2], 0.25], 2, 0, 0, 1.8);
        break;
      }
      case Kind.Smelter: {
        P(0, 0, 1.28, 1.28, COL_DARK, 1);
        const pulse = running ? 0.8 + 0.2 * Math.sin(timeSec * 6.5 + x) : 0.18;
        P(0, 0, 0.82 * (0.9 + 0.1 * pulse), 0.82 * (0.9 + 0.1 * pulse), rgba(255, 136, 42, pulse), 3);
        if (running) P(0, 0, 1.65, 1.65, rgba(255, 152, 48, 0.36 * pulse), 2, 0, 0, 1.6);
        break;
      }
      case Kind.Fabricator: {
        P(0, 0, 1.32, 1.15, COL_DARK, 1);
        const scan = running ? Math.sin(timeSec * 4.5 + y) * 0.38 : 0;
        P(scan, 0, 0.14, 1.02, COL_TEAL, 0);
        P(0, 0, 0.46, 0.46, COL_CHASSIS_HI, 1);
        break;
      }
      case Kind.Assembler: {
        P(0, 0, w - 0.65, h - 0.55, COL_DARK, 1);
        const rot = running ? timeSec * 1.8 : 0;
        P(-0.42, 0, 0.56, 0.56, COL_AMBER, 4, rot);
        P(0.42, 0, 0.56, 0.56, COL_CYAN, 4, -rot);
        if (running) P(0, 0, 1.5, 1.0, rgba(245, 158, 11, 0.20), 2, 0, 0, 1.8);
        break;
      }
      case Kind.Splicer: {
        P(0, 0, 2.25, 2.25, COL_DARK, 1);
        P(0, 0, 1.55, 1.55, COL_GOLD, 7, 0, 0, 0.12);
        const ang = running ? timeSec * 1.5 : 0.4;
        P(0, 0, 0.92, 0.92, COL_AMBER, 4, ang);
        P(0, 0, 0.42, 0.42, COL_CYAN, 2);
        if (running) P(0, 0, 2.1, 2.1, rgba(253, 224, 138, 0.28), 2, 0, 0, 1.5);
        break;
      }
      case Kind.Generator: {
        P(0, 0, w - 0.62, h - 0.56, COL_DARK, 1);
        const spin = running ? timeSec * 5.0 : 0;
        for (const offset of [-0.55, 0.55]) {
          P(offset, 0, 0.72, 0.72, COL_CHASSIS_HI, 2);
          P(offset, 0, 0.54, 0.14, running ? COL_GOLD : COL_FRAME, 0, spin);
          P(offset, 0, 0.14, 0.54, running ? COL_GOLD : COL_FRAME, 0, spin);
        }
        if (running) P(0, 0, 2.1, 1.4, rgba(255, 158, 60, 0.25), 2, 0, 0, 1.8);
        break;
      }
      case Kind.Solar: {
        const sunAmt = beamInt > 0 ? Math.max(0, 1 - Math.abs(cx - beamX) / content.world.orbit.beamHalfWidth) * beamInt : 0;
        const panelCol: Color = [
          0.08 + sunAmt * 0.85,
          0.22 + sunAmt * 0.56,
          0.42 - sunAmt * 0.14,
          1,
        ];
        for (let r = -0.36; r <= 0.38; r += 0.72) {
          for (let c = -0.36; c <= 0.38; c += 0.72) {
            P(c, r, 0.60, 0.60, panelCol, 1);
          }
        }
        if (sunAmt > 0.15) P(0, 0, 2.1, 2.1, rgba(253, 210, 96, 0.35 * sunAmt), 2, 0, 0, 1.6);
        break;
      }
      case Kind.Battery: {
        // Live 4-bar glowing cyan energy gauge right on roof!
        const cap = design(Kind.Battery)?.batteryCapacity || 72000;
        const pct = Math.max(0, Math.min(1, energy / cap));
        P(0, 0, 1.38, 1.25, COL_DARK, 1);
        for (let b = 0; b < 4; b++) {
          const filled = pct >= (b + 0.15) / 4;
          const bx = -0.45 + b * 0.30;
          P(bx, 0, 0.20, 0.92, filled ? COL_TEAL : rgba(28, 44, 68), 1);
        }
        if (pct > 0.1) P(0, 0, 1.5, 1.4, rgba(34, 211, 238, 0.18 * pct), 2, 0, 0, 1.8);
        break;
      }
      case Kind.Depot: {
        P(0, 0, 1.35, 1.35, COL_DARK, 1);
        P(-0.28, -0.22, 0.52, 0.44, rgba(212, 168, 94), 1);
        P(0.28, 0.22, 0.52, 0.44, rgba(168, 134, 78), 1);
        break;
      }
      case Kind.FreightYard: {
        P(0, 0, w - 0.55, h - 0.50, COL_DARK, 1);
        P(-0.55, 0, 0.66, 0.78, COL_AMBER, 1);
        P(0.45, 0, 0.66, 0.78, COL_CYAN, 1);
        break;
      }
    }

    // Status LED in top-right corner (and clear alert halo for faults!)
    if (opacity === 1 && kind !== Kind.Pole && kind !== Kind.Substation && kind !== Kind.Hub) {
      const lx = w / 2 - 0.24, ly = -h / 2 + 0.24;
      const ledCol = status === 1 ? COL_EMERALD : status === 3 ? COL_CORAL : (status === 2 || status === 4 || status === 6) ? COL_AMBER : COL_FRAME;
      P(lx, ly, 0.20, 0.20, ledCol, 2);
      if (status === 3 && Math.sin(timeSec * 8) > 0) {
        P(0, 0, w + 0.25, h + 0.25, rgba(251, 113, 133, 0.32), 7, 0, 0, 0.12);
      }
    }
    void progress;
  }

  private drawPort(x: number, y: number, side: number, output: boolean, paired = false) {
    const [dx, dy] = STEP[side];
    const off = paired ? (output ? 0.14 : -0.14) : 0;
    const px = x + 0.5 + dx * 0.44 - dy * off;
    const py = y + 0.5 + dy * 0.44 + dx * off;
    this.push(px, py, 0.30, 0.24, COL_DARK, 1, side * Math.PI / 2);
    this.push(px, py, 0.20, 0.17, output ? COL_AMBER : COL_CYAN, 5, (side + (output ? 0 : 2)) * Math.PI / 2);
  }

  private drawFreightLines(data: Int32Array, timeSec: number) {
    for (let city = 1; city <= 2; city++) {
      const sender = cityValue(data, city, CityField.Sender);
      const receiver = cityValue(data, city, CityField.Receiver);
      if (sender < 0 || receiver < 0) continue;
      const [sx, sy] = xy(sender), [rx, ry] = xy(receiver);
      const x1 = sx + 1.5, y1 = sy + 1.0, x2 = rx + 1.5, y2 = ry + 1.0;
      // Twin aerial suspension cables spanning the chasm
      this.stroke(x1, y1 - 0.22, x2, y2 - 0.22, 0.08, rgba(56, 189, 248, 0.52));
      this.stroke(x1, y1 + 0.22, x2, y2 + 0.22, 0.08, rgba(245, 158, 11, 0.52));
      const eta = cityValue(data, city, CityField.Arrival);
      const travel = content.world.freight.travelTicks;
      if (eta >= 0) {
        const t = Math.max(0, Math.min(1, 1 - eta / travel));
        const px = x1 + (x2 - x1) * t;
        const py = y1 + (y2 - y1) * t;
        this.push(px, py + 0.22, 1.1, 0.72, COL_SHADOW, 1);
        this.push(px, py, 1.05, 0.68, COL_GOLD, 1);
        this.push(px, py, 0.78, 0.44, COL_CHASSIS, 1);
        this.push(px, py, 1.8, 1.2, rgba(253, 210, 108, 0.35), 2, 0, 0, 1.8);
      } else {
        // Idle pulse dot
        const t = (timeSec * 0.22) % 1;
        this.push(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 0.24, 0.24, COL_TEAL, 2, 0, 0, 2.0);
      }
    }
  }

  private drawSelectionFrame(tile: number, color: Color, w = 1, h = 1) {
    const [x, y] = xy(tile);
    const cx = x + w / 2, cy = y + h / 2;
    const hw = w / 2 + 0.06, hh = h / 2 + 0.06;
    const arm = 0.28;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        this.push(cx + sx * (hw - arm / 2), cy + sy * hh, arm, 0.08, color);
        this.push(cx + sx * hw, cy + sy * (hh - arm / 2), 0.08, arm, color);
      }
    }
  }

  private cargoCenter(data: Int32Array, location: number): [number, number] {
    const tile = Math.floor(location / 2);
    const [x, y] = xy(tile);
    if (cell(data, tile, Field.Kind) !== Kind.Crossing) return [x + 0.5, y + 0.5];
    const [dx, dy] = STEP[(cell(data, tile, Field.Direction) + (location % 2)) % 4];
    return [x + 0.5 - dy * 0.16, y + 0.5 + dx * 0.16];
  }

  render(scene: RenderScene) {
    if (!this.available) return;
    const gl = this.gl;
    const c = this.camera;
    const dt = this.lastFrame ? Math.min(scene.now - this.lastFrame, 64) : 16;
    this.lastFrame = scene.now;
    c.step(dt);

    if (this.dirty) {
      const ratio = Math.min(devicePixelRatio || 1, this.small ? 1.5 : 2);
      this.canvas.width = Math.max(1, Math.round(c.width * ratio));
      this.canvas.height = Math.max(1, Math.round(c.height * ratio));
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      this.dirty = false;
    }

    const { data, preview, selected, hovered, wireMode, wireOrigin, powerOverlay, areaBox } = scene;
    if (!this.mapUploaded) this.uploadTerrainTexture(data);

    const timeSec = scene.now * 0.001;
    const simSec = scene.tick / HZ;
    const beamX = data[Meta.BeamX100] >= 0 ? data[Meta.BeamX100] / 100 : -100;
    const beamInt = data[Meta.BeamIntensity100] / 100;

    // ─── PASS 1: Procedural Polar Terrain + Dynamic Sunbeam ───
    gl.useProgram(this.terrainProg);
    gl.bindVertexArray(this.terrainVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.mapTex);
    gl.uniform2f(this.uTerrCam, c.x, c.y);
    gl.uniform2f(this.uTerrView, c.width, c.height);
    gl.uniform1f(this.uTerrZoom, c.zoom);
    gl.uniform2f(this.uTerrWorld, W, H);
    gl.uniform1f(this.uTerrTime, timeSec);
    gl.uniform1f(this.uTerrBeamX, beamX);
    gl.uniform1f(this.uTerrBeamHalf, content.world.orbit.beamHalfWidth);
    gl.uniform1f(this.uTerrBeamInt, beamInt);
    gl.uniform1f(this.uTerrRegions, data[Meta.RegionsUnlocked] || 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // ─── PASS 2: Instanced World Entities ───
    this.length = 0;
    const [lx, ty] = c.toWorld(0, 0), [rx, by] = c.toWorld(c.width, c.height);
    const left = Math.max(0, Math.floor(lx) - 3), top = Math.max(0, Math.floor(ty) - 3);
    const right = Math.min(W, Math.ceil(rx) + 3), bottom = Math.min(H, Math.ceil(by) + 3);

    // 2A. Cities
    this.drawCities(data, timeSec, beamX, beamInt);

    // 2B. Manhattan Power Reach Overlay (powerOverlay, placing electrical building, or active wire tool!)
    const hoveredAnchor = hovered >= 0 ? machineAnchor(data, hovered) : -1;
    if (powerOverlay) {
      for (let y = Math.max(0, top - 18); y < Math.min(H, bottom + 18); y++) {
        for (let x = Math.max(0, left - 18); x < Math.min(W, right + 18); x++) {
          const tile = y * W + x;
          const k = cell(data, tile, Field.Kind);
          if (!isPowerNode(k)) continue;
          const span = wireSpanOf(k);
          this.drawManhattanRange(tile, k, cell(data, tile, Field.Direction), span, rgba(56, 189, 248, 0.07), rgba(56, 189, 248, 0.30));
        }
      }
    }
    if (wireMode) {
      const rangeAnchor = wireOrigin >= 0 ? wireOrigin : (hoveredAnchor >= 0 && wirePortsOf(cell(data, hoveredAnchor, Field.Kind)) > 0 ? hoveredAnchor : -1);
      if (rangeAnchor >= 0) {
        const rk = cell(data, rangeAnchor, Field.Kind);
        const rd = cell(data, rangeAnchor, Field.Direction);
        this.drawManhattanRange(rangeAnchor, rk, rd, wireSpanOf(rk), rgba(56, 189, 248, 0.11), rgba(56, 206, 255, 0.58));
      }
    }

    // 2C. Belts & Machines
    this.drawn.fill(0);
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const tile = y * W + x;
        const anchor = machineAnchor(data, tile);
        if (anchor < 0) continue;
        const kind = cell(data, anchor, Field.Kind);
        if (isTransport(kind)) {
          const dir = cell(data, tile, Field.Direction);
          this.drawBelt(kind, x + 0.5, y + 0.5, dir, transportLinks(data, tile, kind, dir), simSec);
        } else if (!this.drawn[anchor]) {
          this.drawn[anchor] = 1;
          const [ax, ay] = xy(anchor);
          this.drawMachine(
            kind, ax, ay,
            cell(data, anchor, Field.Direction),
            cell(data, anchor, Field.Status),
            cell(data, anchor, Field.Progress),
            cell(data, anchor, Field.Energy),
            timeSec, beamX, beamInt,
          );
        }
      }
    }

    // 2D. Material Ports on visible machines
    if (c.zoom >= 15) {
      for (const [tile, anchor, masks] of machinePortTiles(data)) {
        const [x, y] = xy(tile);
        if (x < left || x >= right || y < top || y >= bottom) continue;
        if (c.zoom < 18 && anchor !== selected && anchor !== hovered) continue;
        for (let side = 0; side < 4; side++) {
          const inp = Boolean(masks & (1 << ((side + 2) % 4)));
          const out = Boolean(masks & (16 << side));
          if (inp) this.drawPort(x, y, side, false, out);
          if (out) this.drawPort(x, y, side, true, inp);
        }
      }
    }

    // 2E. Cargo on Belts + Belt Arrival slide-ins
    if (c.zoom >= 8) {
      const tracks = cargoIndex(data);
      const size = Math.max(0.32, Math.min(0.46, 5.5 / c.zoom));
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const tile = y * W + x;
          for (let lane = 1; lane >= 0; lane--) {
            const loc = tile * 2 + lane;
            const row = tracks.get(loc);
            if (row === undefined) continue;
            const item = data[row + CargoRecord.item];
            const from = data[row + CargoRecord.from];
            const since = data[row + CargoRecord.since];
            const until = data[row + CargoRecord.until];
            const [tx, ty] = this.cargoCenter(data, loc);
            const [fx, fy] = this.cargoCenter(data, from);
            const phase = data[row + CargoRecord.blocked] ? 1 : Math.max(0, Math.min(1, (scene.tick - since) / Math.max(1, until - since)));
            const px = fx + (tx - fx) * phase;
            const py = fy + (ty - fy) * phase;
            this.push(px + 0.03, py + 0.05, size + 0.08, size + 0.08, COL_SHADOW, ITEM_SHAPES[item]);
            this.push(px, py, size, size, ITEM_COLORS[item], ITEM_SHAPES[item]);
          }
        }
      }
      const arrivals = beltArrivalData(data);
      for (let i = 0; i < arrivals.length; i += ArrivalRecord.words) {
        const item = arrivals[i + ArrivalRecord.item];
        const target = arrivals[i + ArrivalRecord.target];
        const flow = arrivals[i + ArrivalRecord.flow];
        const since = arrivals[i + ArrivalRecord.since];
        const until = arrivals[i + ArrivalRecord.until];
        if (scene.tick >= until) continue;
        const [x, y] = xy(target);
        if (x < left - 1 || x >= right + 1 || y < top - 1 || y >= bottom + 1) continue;
        const [dx, dy] = STEP[flow];
        const [sx, sy] = xy(Math.floor((-1 - arrivals[i + ArrivalRecord.origin]) / 2));
        const off = arrivals[i + ArrivalRecord.crossing] ? 0.16 : 0;
        const fx = sx + 0.5 - dy * off, fy = sy + 0.5 + dx * off;
        const portX = x + 0.5 - dx * 0.44, portY = y + 0.5 - dy * 0.44;
        const phase = Math.max(0, (scene.tick - since) / Math.max(1, until - since));
        const app = Math.min(1, phase / 0.65), ins = Math.max(0, (phase - 0.65) / 0.35);
        const px = fx + (portX - fx) * app + dx * 0.28 * ins;
        const py = fy + (portY - fy) * app + dy * 0.28 * ins;
        const col = ITEM_COLORS[item];
        this.push(px, py, size * (1 - 0.4 * ins), size * (1 - 0.4 * ins), [col[0], col[1], col[2], 1 - ins], ITEM_SHAPES[item]);
      }
    }

    // 2F. Non-Directional Catenary Power Lines (status-colored by live grid health) & Aerial Cableways
    const selGrid = selected >= 0 ? cell(data, selected, Field.Grid) : 0;
    const wireGrid = wireOrigin >= 0 ? cell(data, wireOrigin, Field.Grid) : 0;
    const faultPulse = 0.78 + 0.22 * Math.sin(timeSec * 6.0);
    for (const link of wireLinks(data)) {
      const [ax, ay] = xy(link.fromTile), [bx, by] = xy(link.toTile);
      const ka = cell(data, link.fromTile, Field.Kind), da = cell(data, link.fromTile, Field.Direction);
      const kb = cell(data, link.toTile, Field.Kind), db = cell(data, link.toTile, Field.Direction);
      const [aw, ah] = machineSize(ka, da);
      const [bw, bh] = machineSize(kb, db);
      const g = gridStats(data, link.grid);
      const powered = Boolean(g && (g.generation + g.discharge) > 0);
      const overloaded = Boolean(g && g.demand > g.generation + g.discharge);
      const highlight = powerOverlay || wireMode || (selGrid > 0 && link.grid === selGrid) || (wireGrid > 0 && link.grid === wireGrid);
      let wireCol: Color, glowCol: Color, pinCol: Color;
      if (overloaded) {
        wireCol = rgba(251, 113, 133, 0.88 * faultPulse);
        glowCol = rgba(251, 113, 133, 0.28 * faultPulse);
        pinCol = COL_CORAL;
      } else if (powered) {
        wireCol = highlight ? rgba(72, 214, 255, 0.92) : rgba(56, 189, 248, 0.70);
        glowCol = highlight ? rgba(56, 189, 248, 0.30) : rgba(56, 189, 248, 0.14);
        pinCol = COL_TEAL;
      } else {
        wireCol = highlight ? rgba(164, 186, 212, 0.78) : rgba(124, 146, 174, 0.56);
        glowCol = rgba(100, 122, 152, 0.10);
        pinCol = rgba(156, 178, 206, 0.85);
      }
      this.catenary(ax + aw / 2, ay + ah / 2, bx + bw / 2, by + bh / 2, wireCol, glowCol, pinCol);
    }
    this.drawFreightLines(data, timeSec);

    // 2F-2. Live Manual Wiring Targets & Preview Cable
    if (wireMode && wireOrigin >= 0) {
      const ok = cell(data, wireOrigin, Field.Kind);
      const od = cell(data, wireOrigin, Field.Direction);
      const [ox, oy] = xy(wireOrigin);
      const [ow, oh] = machineSize(ok, od);
      this.drawSelectionFrame(wireOrigin, COL_GOLD, ow, oh);

      // Highlight reachable targets in viewport
      this.drawn.fill(0);
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const anchor = machineAnchor(data, y * W + x);
          if (anchor < 0 || anchor === wireOrigin || this.drawn[anchor]) continue;
          this.drawn[anchor] = 1;
          const tk = cell(data, anchor, Field.Kind);
          if (wirePortsOf(tk) <= 0) continue;
          const check = evaluateWire(data, wireOrigin, anchor);
          if (check.status === 'connect') {
            const [tw, th] = machineSize(tk, cell(data, anchor, Field.Direction));
            this.drawSelectionFrame(anchor, rgba(52, 211, 153, 0.85), tw, th);
          } else if (check.status === 'disconnect') {
            const [tw, th] = machineSize(tk, cell(data, anchor, Field.Direction));
            this.drawSelectionFrame(anchor, rgba(245, 158, 11, 0.85), tw, th);
          }
        }
      }

      // Live sagging preview wire from origin to hovered building or cursor tile
      if (hovered >= 0 && hoveredAnchor !== wireOrigin) {
        let tx = (hovered % W) + 0.5, ty = Math.floor(hovered / W) + 0.5;
        let lineCol = rgba(148, 184, 226, 0.55);
        let glowCol = rgba(148, 184, 226, 0.14);
        if (hoveredAnchor >= 0 && wirePortsOf(cell(data, hoveredAnchor, Field.Kind)) > 0) {
          const [hx, hy] = xy(hoveredAnchor);
          const [hw, hh] = machineSize(cell(data, hoveredAnchor, Field.Kind), cell(data, hoveredAnchor, Field.Direction));
          tx = hx + hw / 2; ty = hy + hh / 2;
          const check = evaluateWire(data, wireOrigin, hoveredAnchor);
          if (check.status === 'connect') {
            lineCol = COL_EMERALD;
            glowCol = rgba(52, 211, 153, 0.34);
          } else if (check.status === 'disconnect') {
            lineCol = COL_AMBER;
            glowCol = rgba(245, 158, 11, 0.34);
          } else {
            lineCol = COL_CORAL;
            glowCol = rgba(251, 113, 133, 0.28);
          }
        }
        this.catenary(ox + ow / 2, oy + oh / 2, tx, ty, lineCol, glowCol, lineCol);
      }
    }

    // 2G. Hand-mine chip spark particle
    if (scene.chipTile >= 0 && scene.chip > 0) {
      const [gx, gy] = xy(scene.chipTile);
      const ore = cell(data, scene.chipTile, Field.Ore) || 1;
      const drift = 1 - scene.chip;
      this.push(gx + 0.5 + drift * 0.55, gy + 0.4 - Math.sin(drift * Math.PI) * 0.65, 0.22, 0.22, ITEM_COLORS[ore], 3, drift * 3);
    }

    // 2H. Hover / Selection / Area Box / Holographic Build Ghosts
    if (hovered >= 0 && !preview.length) {
      const ha = machineAnchor(data, hovered);
      if (ha >= 0) {
        const [w, h] = machineSize(cell(data, ha, Field.Kind), cell(data, ha, Field.Direction));
        this.drawSelectionFrame(ha, rgba(148, 197, 255, 0.42), w, h);
      }
    }
    if (selected >= 0) {
      const k = cell(data, selected, Field.Kind);
      const [w, h] = k ? machineSize(k, cell(data, selected, Field.Direction)) : [1, 1];
      this.drawSelectionFrame(selected, COL_TEAL, w, h);
    }
    if (areaBox) {
      const [ax, ay] = xy(areaBox[0]), [bx, by] = xy(areaBox[1]);
      const x0 = Math.min(ax, bx), y0 = Math.min(ay, by);
      const bw = Math.abs(ax - bx) + 1, bh = Math.abs(ay - by) + 1;
      this.push(x0 + bw / 2, y0 + bh / 2, bw, bh, rgba(251, 113, 133, 0.16), 0);
      this.drawSelectionFrame(y0 * W + x0, COL_CORAL, bw, bh);
    }

    const previewByTile = new Map<number, PreviewCell>();
    for (const p of preview) if (p.tile >= 0 && isTransport(p.kind)) previewByTile.set(p.tile, p);

    for (let idx = 0; idx < preview.length; idx++) {
      const part = preview[idx];
      if (part.tile < 0) continue;
      const [x, y] = xy(part.tile);
      const col = part.conflict ? COL_CORAL : COL_GOLD;
      const [w, h] = part.kind > 0 ? machineSize(part.kind, part.dir) : [1, 1];
      if (isPowerNode(part.kind) && !part.conflict) {
        this.drawManhattanRange(part.tile, part.kind, part.dir, wireSpanOf(part.kind), rgba(56, 189, 248, 0.14), rgba(56, 206, 255, 0.55));
      }
      if (isTransport(part.kind)) {
        this.push(x + 0.5, y + 0.5, 0.96, 0.96, [col[0], col[1], col[2], part.conflict ? 0.22 : 0.08], 1);
        const pLinks = this.previewLinks(data, previewByTile, part);
        this.drawBelt(part.kind, x + 0.5, y + 0.5, part.dir, pLinks, simSec, col);
        if (part.conflict || idx === 0 || idx === preview.length - 1) {
          this.drawSelectionFrame(part.tile, col, 1, 1);
        }
      } else {
        this.push(x + w / 2, y + h / 2, w - 0.04, h - 0.04, [col[0], col[1], col[2], 0.18], 1);
        if (part.kind > 0) {
          this.drawMachine(part.kind, x, y, part.dir, 0, 0, 0, timeSec, beamX, beamInt, 0.72);
          const ports = [...previewPorts(part.tile, part.kind, part.dir)];
          for (const port of ports) {
            const [px, py] = xy(port.tile);
            this.drawPort(px, py, port.side, port.role === 'output',
              ports.some(p => p.tile === port.tile && p.side === port.side && p.role !== port.role));
          }
        }
        this.drawSelectionFrame(part.tile, col, w, h);
      }
    }

    // Submit instanced draw call
    if (this.length > 0) {
      gl.useProgram(this.instProg);
      gl.bindVertexArray(this.instVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
      gl.uniform2f(this.uInstCam, c.x, c.y);
      gl.uniform2f(this.uInstView, c.width, c.height);
      gl.uniform1f(this.uInstZoom, c.zoom);
      gl.bufferData(gl.ARRAY_BUFFER, this.values.subarray(0, this.length), gl.DYNAMIC_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.length / 12);
    }
  }
}
