use crate::catalog::*;
use crate::footprints::{covered, size};
use crate::world::{Cell, World};

const MAX_TILES: usize = 400;
const MAX_BLUEPRINTS: usize = 256;
const MAX_NAME_BYTES: usize = 192;
const PART_WORDS: usize = 5;

#[derive(Clone, Copy)]
struct Part {
    x: i32,
    y: i32,
    kind: u8,
    dir: u8,
    config: i32,
}

impl Part {
    fn turned(mut self, turns: i32) -> Self {
        for _ in 0..turns.rem_euclid(4) {
            let (_, height) = size(self.kind, self.dir);
            (self.x, self.y) = (-self.y - (height as i32 - 1), self.x);
            self.dir = (self.dir + 1) % 4;
        }
        self
    }

    fn extent(self) -> (i32, i32) {
        let (w, h) = size(self.kind, self.dir);
        (self.x + w as i32, self.y + h as i32)
    }
}

pub struct Blueprint {
    id: i32,
    version: i32,
    name: String,
    parts: Vec<Part>,
}

pub struct Library {
    entries: Vec<Blueprint>,
    next_id: i32,
}

impl Default for Library {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
            next_id: 1,
        }
    }
}

fn copyable(kind: u8) -> bool {
    kind != EMPTY && !matches!(kind, HUB | STATION | FREIGHT_YARD) && !materials(kind).is_empty()
}

fn parse_name(words: &[i32]) -> Option<String> {
    if words.is_empty() || words.len() > MAX_NAME_BYTES {
        return None;
    }
    let bytes: Vec<u8> = words.iter().map(|&w| u8::try_from(w)).collect::<Result<_, _>>().ok()?;
    let text = std::str::from_utf8(&bytes).ok()?.trim();
    if text.is_empty() || text.chars().any(char::is_control) {
        return None;
    }
    Some(text.to_owned())
}

fn blueprint_kits(parts: &[Part]) -> u32 {
    let machines = parts.iter().filter(|p| !is_belt(p.kind) && !is_power_node(p.kind)).count() as u32;
    let infra = (parts.len() as u32).saturating_sub(machines);
    (machines * 2 + infra.div_ceil(8)).max(1)
}

fn normalize_parts(parts: &mut [Part]) -> (i32, i32) {
    let min_x = parts.iter().map(|p| p.x).min().unwrap_or(0);
    let min_y = parts.iter().map(|p| p.y).min().unwrap_or(0);
    let (mut w, mut h) = (0, 0);
    for p in parts.iter_mut() {
        p.x -= min_x;
        p.y -= min_y;
        let (ex, ey) = p.extent();
        w = w.max(ex);
        h = h.max(ey);
    }
    (w, h)
}

fn preset_smelter_block() -> Blueprint {
    let key = RECIPES
        .iter()
        .find(|r| r.recipe.output == IRON_PLATE)
        .map_or(0, |r| r.key);
    Blueprint {
        id: 0,
        version: 1,
        name: "标准冶炼厂段".to_owned(),
        parts: vec![
            Part { x: 0, y: 0, kind: BELT, dir: 0, config: 0 },
            Part { x: 1, y: 0, kind: SMELTER, dir: 0, config: key << 2 },
            Part { x: 3, y: 0, kind: BELT, dir: 0, config: 0 },
            Part { x: 0, y: 2, kind: BELT, dir: 0, config: 0 },
            Part { x: 1, y: 2, kind: SMELTER, dir: 0, config: key << 2 },
            Part { x: 3, y: 2, kind: BELT, dir: 0, config: 0 },
            Part { x: 2, y: 4, kind: POLE, dir: 0, config: 0 },
        ],
    }
}

impl Library {
    pub fn rename(&mut self, id: i32, words: &[i32]) -> i32 {
        let Some(name) = parse_name(words) else {
            return -17;
        };
        let Some(entry) = self.entries.iter_mut().find(|e| e.id == id) else {
            return -16;
        };
        entry.name = name;
        entry.version += 1;
        1
    }

    pub fn delete(&mut self, id: i32) -> i32 {
        let Some(pos) = self.entries.iter().position(|e| e.id == id) else {
            return -16;
        };
        self.entries.remove(pos);
        1
    }

    pub fn get(&self, id: i32, version: i32) -> Option<Blueprint> {
        if id == 0 && version == 1 {
            return Some(preset_smelter_block());
        }
        self.entries
            .iter()
            .find(|e| e.id == id && e.version == version)
            .map(|e| Blueprint {
                id: e.id,
                version: e.version,
                name: e.name.clone(),
                parts: e.parts.clone(),
            })
    }

    pub fn write_view(&self, out: &mut Vec<i32>) {
        let preset = preset_smelter_block();
        wire::Library {
            entries: (self.entries.len() + 1) as i32,
        }
        .append(out);
        for bp in std::iter::once(&preset).chain(self.entries.iter()) {
            let mut parts = bp.parts.clone();
            let (w, h) = normalize_parts(&mut parts);
            let name_bytes = bp.name.as_bytes();
            wire::Blueprint {
                id: bp.id,
                version: bp.version,
                name_bytes: name_bytes.len() as i32,
                parts: parts.len() as i32,
            }
            .append(out);
            wire::BlueprintInfo {
                width: w,
                height: h,
                devices: parts.len() as i32,
                item: i32::from(KIT),
                count: blueprint_kits(&parts) as i32,
            }
            .append(out);
            out.extend(name_bytes.iter().map(|&b| i32::from(b)));
            for p in parts {
                wire::Part {
                    x: p.x,
                    y: p.y,
                    kind: i32::from(p.kind),
                    direction: i32::from(p.dir),
                    config: p.config,
                }
                .append(out);
            }
        }
    }

    pub fn write_save(&self, out: &mut Vec<i32>) {
        out.extend([self.next_id, self.entries.len() as i32]);
        for bp in &self.entries {
            let nb = bp.name.as_bytes();
            out.extend([bp.id, bp.version, nb.len() as i32, bp.parts.len() as i32]);
            out.extend(nb.iter().map(|&b| i32::from(b)));
            for p in &bp.parts {
                out.extend([p.x, p.y, i32::from(p.kind), i32::from(p.dir), p.config]);
            }
        }
    }

    pub fn read_save<'a>(data: &'a [i32]) -> Option<(Self, &'a [i32])> {
        let [next_id, count, rest @ ..] = data else {
            return None;
        };
        let mut rest = rest;
        let count = usize::try_from(*count).ok()?;
        if *next_id < 1 || count > MAX_BLUEPRINTS {
            return None;
        }
        let mut entries = Vec::with_capacity(count);
        for _ in 0..count {
            let [id, version, name_len, part_len, tail @ ..] = rest else {
                return None;
            };
            let name_len = usize::try_from(*name_len).ok()?;
            let part_len = usize::try_from(*part_len).ok()?;
            if *id <= 0 || *id >= *next_id || *version < 1 || part_len == 0 || part_len > MAX_TILES {
                return None;
            }
            let (name_words, tail) = tail.split_at_checked(name_len)?;
            let name = parse_name(name_words)?;
            let (part_words, tail) = tail.split_at_checked(part_len * PART_WORDS)?;
            let mut parts = Vec::with_capacity(part_len);
            for chunk in part_words.chunks_exact(PART_WORDS) {
                let kind = u8::try_from(chunk[2]).ok()?;
                let dir = u8::try_from(chunk[3]).ok()?;
                if !copyable(kind) || dir >= 4 {
                    return None;
                }
                parts.push(Part {
                    x: chunk[0],
                    y: chunk[1],
                    kind,
                    dir,
                    config: chunk[4],
                });
            }
            entries.push(Blueprint {
                id: *id,
                version: *version,
                name,
                parts,
            });
            rest = tail;
        }
        Some((Self { entries, next_id: *next_id }, rest))
    }
}

impl World {
    pub fn capture_blueprint(&mut self, a: usize, b: usize, name_words: &[i32]) -> i32 {
        if !self.blueprints_unlocked() {
            return -6;
        }
        if self.blueprints.entries.len() >= MAX_BLUEPRINTS {
            return -18;
        }
        if a >= N || b >= N {
            return -17;
        }
        let Some(name) = parse_name(name_words) else {
            return -17;
        };
        let (ax, ay) = (a % W, a / W);
        let (bx, by) = (b % W, b / W);
        let (x0, x1) = (ax.min(bx), ax.max(bx));
        let (y0, y1) = (ay.min(by), ay.max(by));
        let area = (x1 - x0 + 1) * (y1 - y0 + 1);
        if area > MAX_TILES {
            return -17;
        }
        let mut parts = Vec::new();
        for y in y0..=y1 {
            for x in x0..=x1 {
                let tile = index(x, y);
                let cell = self.cells[tile];
                if !copyable(cell.kind) {
                    continue;
                }
                let (mw, mh) = size(cell.kind, cell.dir);
                if x + mw - 1 > x1 || y + mh - 1 > y1 {
                    continue;
                }
                let config = if PROCESSING[cell.kind as usize] && cell.selected_recipe > 0 {
                    (RECIPES[cell.selected_recipe as usize - 1].key << 2) | i32::from(cell.cfg & 3)
                } else {
                    i32::from(cell.cfg)
                };
                parts.push(Part {
                    x: (x - x0) as i32,
                    y: (y - y0) as i32,
                    kind: cell.kind,
                    dir: cell.dir,
                    config,
                });
            }
        }
        if parts.is_empty() {
            return -17;
        }
        normalize_parts(&mut parts);
        let id = self.blueprints.next_id;
        self.blueprints.next_id += 1;
        self.blueprints.entries.push(Blueprint {
            id,
            version: 1,
            name,
            parts,
        });
        id
    }

    pub fn deploy_blueprint(&mut self, anchor: usize, id: i32, version: i32, turns: i32) -> i32 {
        if !self.blueprints_unlocked() {
            return -6;
        }
        if anchor >= N || !(0..4).contains(&turns) {
            return -1;
        }
        let Some(bp) = self.blueprints.get(id, version) else {
            return -16;
        };
        let mut rotated: Vec<Part> = bp.parts.into_iter().map(|p| p.turned(turns)).collect();
        normalize_parts(&mut rotated);
        let (ax, ay) = ((anchor % W) as i32, (anchor / W) as i32);
        let mut placements = Vec::with_capacity(rotated.len());
        let mut occupied = vec![false; N];
        for p in &rotated {
            if !self.unlocked(p.kind) {
                return -6;
            }
            let (tx, ty) = (ax + p.x, ay + p.y);
            if tx < 0 || ty < 0 || tx >= W as i32 || ty >= H as i32 {
                return -3;
            }
            let tile = index(tx as usize, ty as usize);
            if let Err(err) = self.validate_footprint(tile, p.kind, p.dir, None) {
                return err;
            }
            for t in covered(tile, p.kind, p.dir).unwrap() {
                if std::mem::replace(&mut occupied[t], true) {
                    return -2;
                }
            }
            let mining_ore = if is_miner(p.kind) {
                self.detect_miner_ore(tile, p.kind, p.dir).unwrap_or(0)
            } else {
                0
            };
            let (selected_recipe, cfg) = if PROCESSING[p.kind as usize] && p.config >= 4 {
                let key = p.config >> 2;
                let idx = recipe_index(key).filter(|&i| {
                    RECIPES[i].machines.contains(&p.kind)
                        && self.progression.phase >= RECIPES[i].unlock_phase
                });
                (idx.map_or(0, |i| (i + 1) as u16), (p.config & 3) as u8)
            } else {
                (0, p.config.clamp(0, 255) as u8)
            };
            placements.push((tile, p.kind, p.dir, mining_ore, selected_recipe, cfg));
        }
        let kits = blueprint_kits(&rotated);
        if !self.spend_construction(anchor, &[(KIT, kits)]) {
            return -5;
        }
        self.materialize();
        let bundle_id = self.next_device_id;
        let mut sites = Vec::with_capacity(placements.len());
        for (tile, kind, dir, mining_ore, selected_recipe, cfg) in placements {
            self.install(
                tile,
                Cell {
                    kind,
                    dir,
                    mining_ore,
                    selected_recipe,
                    cfg,
                    ..Cell::default()
                },
            );
            sites.push(tile);
        }
        self.ground.record_bundle(bundle_id, &[(KIT, kits)], sites);
        self.rebuild();
        1
    }
}
