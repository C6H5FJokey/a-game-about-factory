use crate::belts::{node, Cargo};
use crate::catalog::*;
use crate::world::{Cell, World};
use crate::{Runtime, RUNTIME};

struct Replacement {
    tile: usize,
    kind: u8,
    dir: u8,
    cargo: [Cargo; 2],
}

struct Plan {
    replacements: Vec<Replacement>,
    cost: [u32; ITEMS],
    anchor: usize,
}

struct Payment {
    backpack: [u32; ITEMS],
    withdrawals: Vec<(usize, u8, u32)>,
}

impl Payment {
    fn withdraw(self, world: &mut World) {
        for (tile, item, amount) in self.withdrawals {
            let stack = world.progression.stack_limit(item);
            let warehouse = &mut world.cells[tile];
            warehouse.set_material(item, warehouse.inv[item as usize] - amount, stack);
        }
    }
}

fn has_output(kind: u8, dir: u8, flow: u8) -> bool {
    (0..belt_lanes(kind)).any(|lane| belt_outputs(kind, dir, lane).contains(&Some(flow)))
}

impl World {
    fn plan_construction_payment(&self, anchor: usize, mut cost: [u32; ITEMS]) -> (Payment, bool) {
        let mut payment = Payment {
            backpack: self.stock,
            withdrawals: Vec::new(),
        };
        for (amount, held) in cost.iter_mut().zip(&mut payment.backpack) {
            let taken = (*amount).min(*held);
            *amount -= taken;
            *held -= taken;
        }
        if cost.iter().all(|&amount| amount == 0) {
            return (payment, true);
        }
        let mut warehouses = self
            .machines
            .iter()
            .copied()
            .filter(|&tile| {
                let cell = &self.cells[tile];
                cell.kind == DEPOT && cell.used_storage_slots > 0
            })
            .collect::<Vec<_>>();
        warehouses.sort_unstable_by_key(|&tile| {
            (
                (tile % W).abs_diff(anchor % W) + (tile / W).abs_diff(anchor / W),
                tile,
            )
        });
        for tile in warehouses {
            for (item, amount) in cost.iter_mut().enumerate().skip(1) {
                let taken = (*amount).min(self.cells[tile].inv[item]);
                if taken > 0 {
                    *amount -= taken;
                    payment.withdrawals.push((tile, item as u8, taken));
                }
            }
            if cost.iter().all(|&amount| amount == 0) {
                return (payment, true);
            }
        }
        (payment, false)
    }

    pub fn spend_construction(&mut self, anchor: usize, mats: &[(u8, u32)]) -> bool {
        let mut cost = [0u32; ITEMS];
        for &(item, amount) in mats {
            cost[item as usize] += amount;
        }
        let (payment, ok) = self.plan_construction_payment(anchor, cost);
        if !ok {
            return false;
        }
        self.stock = payment.backpack;
        payment.withdraw(self);
        true
    }

    pub fn place(&mut self, tile: usize, kind_i: i32, dir_i: i32) -> i32 {
        if !(1..=MAX_KIND as i32).contains(&kind_i) || !(0..4).contains(&dir_i) || tile >= N {
            return -1;
        }
        let kind = kind_i as u8;
        let dir = dir_i as u8;
        if !self.unlocked(kind) {
            return -6;
        }
        if is_belt(kind) {
            return self.build_transports(self.layout_revision, &[tile as i32, kind_i, dir_i]);
        }
        if let Err(err) = self.validate_footprint(tile, kind, dir, None) {
            return err;
        }
        let mats = materials(kind);
        if !self.spend_construction(tile, mats) {
            return -4;
        }
        let mining_ore = if is_miner(kind) {
            self.detect_miner_ore(tile, kind, dir).unwrap_or(0)
        } else {
            0
        };
        // Auto-select the first unlocked recipe for convenience when placing a processing machine?
        // Leave unselected (0) OR auto-select when only 1 unlocked recipe exists!
        // Keeping 0 makes recipe selection explicit & clear, while inspector shows an immediate big "Select Recipe" card!
        self.materialize();
        self.install(
            tile,
            Cell {
                kind,
                mining_ore,
                dir,
                ..Cell::default()
            },
        );
        self.ground.record_device(tile, mats);
        self.rebuild();
        1
    }

    pub fn remove(&mut self, clicked: usize) -> i32 {
        if clicked >= N {
            return -1;
        }
        let Some(anchor) = self.footprints.owner(clicked) else {
            return -1;
        };
        let cell = self.cells[anchor];
        if cell.kind == EMPTY {
            return -1;
        }
        if cell.kind == HUB {
            return -31;
        }
        self.materialize();
        let mut returned = cell.inv;
        // Return in-progress consumed recipe inputs if any
        if cell.progress > 0 {
            if let Some(r) = self.recipe_at(anchor) {
                for (item, count) in r.input {
                    if item > 0 && count > 0 {
                        returned[item as usize] += u32::from(count);
                    }
                }
            }
        }
        // Return cargo on belt tile
        if is_belt(cell.kind) {
            for lane in 0..belt_lanes(cell.kind) {
                let c = self.cargo[node(anchor, lane)];
                if c.item > 0 {
                    returned[c.item as usize] += 1;
                }
            }
        }
        if let Err(err) = self.settle_removals(self.stock, [(anchor, returned)]) {
            return err;
        }
        let was_belt = is_belt(cell.kind);
        if was_belt {
            for lane in 0..belt_lanes(cell.kind) {
                self.cargo[node(anchor, lane)] = Cargo::default();
            }
            self.cells[anchor] = Cell::default();
            self.footprints.set_transport(anchor, false);
            self.rebuild_transport_layout();
        } else {
            self.cells[anchor] = Cell::default();
            self.rebuild();
        }
        1
    }

    pub fn remove_area(&mut self, tile_a: usize, tile_b: usize) -> i32 {
        if tile_a >= N || tile_b >= N {
            return -1;
        }
        let (ax, ay) = (tile_a % W, tile_a / W);
        let (bx, by) = (tile_b % W, tile_b / W);
        let (x0, x1) = (ax.min(bx), ax.max(bx));
        let (y0, y1) = (ay.min(by), ay.max(by));
        let mut anchors = Vec::new();
        for y in y0..=y1 {
            for x in x0..=x1 {
                if let Some(anchor) = self.footprints.owner(index(x, y)) {
                    if self.cells[anchor].kind != HUB && !anchors.contains(&anchor) {
                        anchors.push(anchor);
                    }
                }
            }
        }
        if anchors.is_empty() {
            return -9;
        }
        let mut removed = 0i32;
        for anchor in anchors {
            if self.remove(anchor) > 0 {
                removed += 1;
            }
        }
        if removed == 0 {
            -9
        } else {
            removed
        }
    }

    pub fn rotate(&mut self, clicked: usize) -> i32 {
        let Some(anchor) = self.footprints.owner(clicked) else {
            return -1;
        };
        let cell = self.cells[anchor];
        if cell.kind == EMPTY || cell.kind == HUB || cell.kind == STATION {
            return -6;
        }
        let next_dir = (cell.dir + 1) % 4;
        if is_belt(cell.kind) {
            return self.build_transports(
                self.layout_revision,
                &[anchor as i32, i32::from(cell.kind), i32::from(next_dir)],
            );
        }
        if let Err(err) = self.validate_footprint(anchor, cell.kind, next_dir, Some(anchor)) {
            return err;
        }
        self.materialize();
        self.cells[anchor].dir = next_dir;
        self.rebuild();
        1
    }

    pub fn configure(&mut self, clicked: usize, value: i32) -> i32 {
        let Some(anchor) = self.footprints.owner(clicked) else {
            return -1;
        };
        let kind = self.cells[anchor].kind;
        let max_val = match kind {
            DEPOT => (ITEMS - 1) as i32,
            SPLITTER => 1,
            k if PROCESSING[k as usize] || is_miner(k) => 2,
            _ => return -6,
        };
        if !(0..=max_val).contains(&value) {
            return -1;
        }
        self.cells[anchor].cfg = value as u8;
        if kind == DEPOT {
            self.view_revision = self.view_revision.wrapping_add(1);
        }
        1
    }

    fn transport_plan(&mut self, words: &[i32]) -> Result<Plan, (i32, i32)> {
        if words.is_empty() || words.len() % 3 != 0 || words.len() / 3 > N {
            return Err((-1, -1));
        }
        self.materialize();
        let mut entries = vec![None; N];
        let mut replacements = Vec::new();
        let mut cost = [0u32; ITEMS];
        for &[tile_i, kind_i, dir_i] in words.as_chunks::<3>().0 {
            if !(0..N as i32).contains(&tile_i)
                || !(0..4).contains(&dir_i)
                || !(1..=MAX_KIND as i32).contains(&kind_i)
                || !is_belt(kind_i as u8)
            {
                return Err((-1, tile_i));
            }
            let (tile, kind, dir) = (tile_i as usize, kind_i as u8, dir_i as u8);
            if entries[tile].replace((kind, dir)).is_some() {
                return Err((-1, tile_i));
            }
            if !self.unlocked(kind) {
                return Err((-6, tile_i));
            }
            if !self.region_unlocked(tile) {
                return Err((-6, tile_i));
            }
            if !matches!(terrain_at(tile), TERRAIN_FLAT | TERRAIN_BRIDGEHEAD) {
                return Err((-3, tile_i));
            }
            let old = &self.cells[tile];
            if self.footprints.owner(tile).is_some() && !is_belt(old.kind) {
                return Err((-2, tile_i));
            }
            if (kind, dir) == (old.kind, old.dir) {
                continue;
            }
            let mut cargo = [Cargo::default(); 2];
            for lane in 0..belt_lanes(old.kind) {
                let old_cargo = self.cargo[node(tile, lane)];
                if old_cargo.item == 0 {
                    continue;
                }
                let old_flow = (old.dir + lane as u8) % 4;
                let Some(target) = (0..belt_lanes(kind))
                    .find(|&l| belt_outputs(kind, dir, l).contains(&Some(old_flow)))
                else {
                    return Err((-20, tile_i));
                };
                if cargo[target].item != 0 {
                    return Err((-21, tile_i));
                }
                let location = node(tile, target) as i32;
                cargo[target] = Cargo {
                    from: location,
                    since: self.tick,
                    ready: belt_deadline(self.tick, BELT_RATE[kind as usize]),
                    blocked: false,
                    ..old_cargo
                };
            }
            if old.kind != kind {
                for &(item, count) in materials(kind) {
                    cost[item as usize] += count;
                }
            }
            replacements.push(Replacement {
                tile,
                kind,
                dir,
                cargo,
            });
        }

        for replacement in &replacements {
            let tile = replacement.tile;
            let old = &self.cells[tile];
            if !is_belt(old.kind) || old.kind == replacement.kind {
                continue;
            }
            for flow in 0..4 {
                let inbound = neighbor(tile, (flow + 2) % 4).is_some_and(|other| {
                    let inlet = &self.cells[other];
                    let (new_kind, new_dir) = entries[other].unwrap_or((inlet.kind, inlet.dir));
                    (has_output(inlet.kind, inlet.dir, flow) && has_output(new_kind, new_dir, flow))
                        || self.footprints.owner(other).is_some_and(|anchor| {
                            self.material_masks(other, anchor).1 & (1 << flow) != 0
                        })
                });
                if inbound
                    && belt_input(old.kind, old.dir, flow).is_some()
                    && belt_input(replacement.kind, replacement.dir, flow).is_none()
                {
                    return Err((-20, tile as i32));
                }
                let mut was_output = has_output(old.kind, old.dir, flow);
                was_output &= neighbor(tile, flow).is_some_and(|other| {
                    let outlet = &self.cells[other];
                    let (new_kind, new_dir) = entries[other].unwrap_or((outlet.kind, outlet.dir));
                    if is_belt(outlet.kind) {
                        return belt_input(outlet.kind, outlet.dir, flow).is_some()
                            && belt_input(new_kind, new_dir, flow).is_some();
                    }
                    self.footprints.owner(other).is_some_and(|anchor| {
                        self.material_masks(other, anchor).0 & (1 << flow) != 0
                    })
                });
                if was_output && !has_output(replacement.kind, replacement.dir, flow) {
                    return Err((-20, tile as i32));
                }
            }
        }
        Ok(Plan {
            replacements,
            cost,
            anchor: words[0] as usize,
        })
    }

    pub fn build_transports(&mut self, revision: i32, words: &[i32]) -> i32 {
        if self.layout_revision != revision {
            return -23;
        }
        let plan = match self.transport_plan(words) {
            Ok(plan) => plan,
            Err((err, _)) => return err,
        };
        let (payment, ok) = self.plan_construction_payment(plan.anchor, plan.cost);
        if !ok {
            return -4;
        }
        if plan.replacements.is_empty() {
            return 1;
        }
        let removals = plan
            .replacements
            .iter()
            .filter(|part| {
                let cur = self.cells[part.tile].kind;
                cur != 0 && cur != part.kind
            })
            .map(|part| (part.tile, [0; ITEMS]))
            .collect::<Vec<_>>();
        if let Err(err) = self.settle_removals(payment.backpack, removals) {
            return err;
        }
        payment.withdraw(self);
        for part in plan.replacements {
            let old = &self.cells[part.tile];
            let same_kind = old.kind == part.kind;
            self.install(
                part.tile,
                Cell {
                    kind: part.kind,
                    dir: part.dir,
                    cfg: if same_kind { old.cfg } else { 0 },
                    split_turn: same_kind && old.split_turn,
                    ..Cell::default()
                },
            );
            self.footprints.set_transport(part.tile, true);
            if !same_kind {
                self.ground.record_device(part.tile, materials(part.kind));
            }
            for (lane, cargo) in part.cargo.into_iter().enumerate() {
                self.cargo[node(part.tile, lane)] = cargo;
            }
        }
        self.rebuild_transport_layout();
        1
    }
}

#[no_mangle]
pub extern "C" fn preview_construction_payment(anchor: i32, len: usize) -> usize {
    RUNTIME.with(|runtime| {
        let mut runtime = runtime.borrow_mut();
        let Runtime {
            world,
            input,
            output,
        } = &mut *runtime;
        output.clear();
        let plan = (|| {
            if !(0..N as i32).contains(&anchor) || len % 2 != 0 || len / 2 > ITEMS {
                return None;
            }
            let mut cost = [0u32; ITEMS];
            for &[item, amount] in input.get(..len)?.as_chunks::<2>().0 {
                if !(1..ITEMS as i32).contains(&item) || amount <= 0 {
                    return None;
                }
                let total = &mut cost[item as usize];
                *total = total.checked_add(amount as u32)?;
                if *total > i32::MAX as u32 {
                    return None;
                }
            }
            Some(world.plan_construction_payment(anchor as usize, cost))
        })();
        if let Some((payment, complete)) = plan {
            wire::ConstructionPayment {
                status: if complete { 1 } else { -4 },
            }
            .append(output);
            for (tile, item, amount) in payment.withdrawals {
                wire::Warehouse {
                    tile: tile as i32,
                    item: item.into(),
                    count: amount as i32,
                }
                .append(output);
            }
        } else {
            wire::ConstructionPayment { status: -1 }.append(output);
        }
        output.len()
    })
}

#[no_mangle]
pub extern "C" fn preview_transports(len: usize) -> usize {
    RUNTIME.with(|runtime| {
        let mut runtime = runtime.borrow_mut();
        let Runtime {
            world,
            input,
            output,
        } = &mut *runtime;
        output.clear();
        let result = input
            .get(..len)
            .ok_or((-1, -1))
            .and_then(|words| world.transport_plan(words));
        match result {
            Ok(plan) => {
                let (_, complete) = world.plan_construction_payment(plan.anchor, plan.cost);
                wire::TransportPreview {
                    status: if complete { 1 } else { -4 },
                    tile: -1,
                    revision: world.layout_revision,
                }
                .append(output);
                for (item, count) in plan.cost.into_iter().enumerate() {
                    if count > 0 {
                        wire::Material {
                            item: item as i32,
                            count: count as i32,
                        }
                        .append(output);
                    }
                }
            }
            Err((error, tile)) => wire::TransportPreview {
                status: error,
                tile,
                revision: world.layout_revision,
            }
            .append(output),
        }
        output.len()
    })
}
