use crate::catalog::*;
use crate::world::{Cell, World};

pub const STOCK_TILE: i32 = -1;

pub fn occupied_slots(count: u32, stack: u32) -> u32 {
    count.div_ceil(stack.max(1))
}

pub fn used_slots(stock: &[u32; ITEMS], stacks: &[u32; ITEMS]) -> u32 {
    stock[1..]
        .iter()
        .zip(&stacks[1..])
        .map(|(&count, &stack)| occupied_slots(count, stack))
        .fold(0, u32::saturating_add)
}

pub fn item_room(count: u32, stack: u32, used: u32, slots: u32) -> u32 {
    if used > slots {
        return 0;
    }
    let stack = stack.max(1);
    let tail = (stack - count % stack) % stack;
    tail + (slots - used) * stack
}

pub fn dedicated_room(count: u32, stack: u32, slots: u32) -> u32 {
    item_room(count, stack, occupied_slots(count, stack), slots)
}

impl Cell {
    pub fn storage_room(&self, item: u8, stack: u32) -> u32 {
        item_room(
            self.inv[item as usize],
            stack,
            self.used_storage_slots,
            STORAGE_SLOTS[self.kind as usize],
        )
    }

    pub fn set_material(&mut self, item: u8, count: u32, stack: u32) {
        let stored = &mut self.inv[item as usize];
        if matches!(self.kind, DEPOT | FREIGHT_YARD) {
            self.used_storage_slots = self
                .used_storage_slots
                .saturating_sub(occupied_slots(*stored, stack))
                .saturating_add(occupied_slots(count, stack));
        }
        *stored = count;
    }
}

impl World {
    pub fn input_room(&self, tile: usize, item: u8) -> Option<u32> {
        let cell = &self.cells[tile];
        let stack = self.progression.stack_limit(item);
        if cell.kind == HUB {
            let need = self.hub_needs(item);
            return (need > 0).then_some(need);
        }
        if cell.kind == DEPOT {
            return Some(cell.storage_room(item, stack));
        }
        if cell.kind == FREIGHT_YARD {
            if let Some((_, true)) = bridgehead_role(tile) {
                // Freight yards accept ALL items including SPEED_MODULE!
                return Some(cell.storage_room(item, stack));
            }
            return None;
        }
        if item == SPEED_MODULE {
            return None;
        }
        let allowed = matches!(
            (cell.kind, item),
            (STATION, CORE | MIRROR | COAL) | (GENERATOR, COAL)
        ) || self
            .recipe_at(tile)
            .is_some_and(|r| r.input.iter().any(|&(id, n)| id == item && n > 0));
        allowed.then(|| {
            dedicated_room(
                cell.inv[item as usize],
                stack,
                INPUT_SLOTS[cell.kind as usize],
            )
        })
    }

    fn manual_input(&self, tile: usize) -> bool {
        // Outer stations can be fed by logistics or manual if unlocked; allow manual everywhere except receiver yards
        if self.cells[tile].kind == FREIGHT_YARD {
            return matches!(bridgehead_role(tile), Some((_, true)));
        }
        true
    }

    fn manual_input_take(&self, tile: usize) -> bool {
        !matches!(self.cells[tile].kind, HUB)
    }

    pub fn transfer(&mut self, source: i32, destination: i32, item: i32, words: &[i32]) -> i32 {
        let (quantity, source_id, destination_id, role) = match words {
            &[amount, src, dst] => (amount, src, dst, 2),
            &[amount, src, dst, role @ (1 | 2 | 3)] => (amount, src, dst, role),
            _ => return -1,
        };
        if quantity <= 0
            || !(1..ITEMS as i32).contains(&item)
            || (source == STOCK_TILE) == (destination == STOCK_TILE)
        {
            return -1;
        }
        let input = source == STOCK_TILE;
        let (tile, id, stock_id) = if input {
            (destination, destination_id, source_id)
        } else {
            (source, source_id, destination_id)
        };
        let tile = tile as usize;
        if stock_id != 0 || tile >= N {
            return -1;
        }
        let tile = self.footprints.owner(tile).unwrap_or(tile);
        let cell = self.cells[tile];
        if id <= 0 || id != cell.identity {
            return -15;
        }
        let item = item as u8;
        let slot = item as usize;
        let requested = quantity as u32;

        // Hub manual deposit
        if cell.kind == HUB {
            if !input {
                return -12;
            }
            return self.submit_hub(item.into(), requested as i32);
        }

        // Module slot (role 3)
        if role == 3 {
            let max_mods = u32::from(MODULE_SLOTS[cell.kind as usize]);
            if item != SPEED_MODULE || max_mods == 0 {
                return -13;
            }
            if input {
                let current = cell.inv[slot];
                if current >= max_mods {
                    return -32;
                }
                let avail = self.stock[slot];
                if avail == 0 {
                    return -9;
                }
                let moved = requested.min(max_mods - current).min(avail);
                self.stock[slot] -= moved;
                self.cells[tile].inv[slot] += moved;
                return moved as i32;
            } else {
                let current = cell.inv[slot];
                if current == 0 {
                    return -9;
                }
                let room = self.stock_room(item);
                if room == 0 {
                    return -24;
                }
                let moved = requested.min(current).min(room);
                self.cells[tile].inv[slot] -= moved;
                self.stock[slot] += moved;
                return moved as i32;
            }
        }

        // General storage (Depot or Freight Yard)
        if matches!(cell.kind, DEPOT | FREIGHT_YARD) {
            let stack = self.progression.stack_limit(item);
            if input {
                if !self.manual_input(tile) {
                    return -12;
                }
                let available = self.stock[slot];
                if available == 0 {
                    return -9;
                }
                let room = cell.storage_room(item, stack);
                if room == 0 {
                    return -14;
                }
                let moved = requested.min(available).min(room);
                self.stock[slot] -= moved;
                self.cells[tile].set_material(item, cell.inv[slot] + moved, stack);
                return moved as i32;
            } else {
                let available = cell.inv[slot];
                if available == 0 {
                    return -9;
                }
                let room = self.stock_room(item);
                if room == 0 {
                    return -24;
                }
                let moved = requested.min(available).min(room);
                self.stock[slot] += moved;
                self.cells[tile].set_material(item, cell.inv[slot] - moved, stack);
                return moved as i32;
            }
        }

        // Dedicated input / output slots on machines
        if input {
            let Some(room) = self.input_room(tile, item) else {
                return -13;
            };
            if room == 0 {
                return -14;
            }
            let moved = requested.min(room).min(self.stock[slot]);
            if moved == 0 {
                return -9;
            }
            self.stock[slot] -= moved;
            self.cells[tile].set_material(
                item,
                cell.inv[slot] + moved,
                self.progression.stack_limit(item),
            );
            moved as i32
        } else {
            if role == 1 {
                if self.input_room(tile, item).is_none() {
                    return -13;
                }
                if !self.manual_input_take(tile) {
                    return -12;
                }
            } else {
                let Some(r) = self.recipe_at(tile) else {
                    return -12;
                };
                if item != r.output {
                    return -13;
                }
            }
            let available = cell.inv[slot];
            let room = self.stock_room(item);
            if available > 0 && room == 0 {
                return -24;
            }
            let moved = requested.min(available).min(room);
            if moved == 0 {
                return -9;
            }
            self.cells[tile].inv[slot] -= moved;
            self.stock[slot] += moved;
            moved as i32
        }
    }

    /// One-click fill all matching inputs / fuel from backpack into a device.
    pub fn quick_fill(&mut self, tile: usize, identity: i32) -> i32 {
        let Some(anchor) = self.footprints.owner(tile) else {
            return -15;
        };
        let cell = self.cells[anchor];
        if identity <= 0 || identity != cell.identity {
            return -15;
        }
        if cell.kind == HUB {
            return self.submit_hub(0, 0);
        }
        let mut total = 0u32;
        let items_to_fill: Vec<u8> = match cell.kind {
            GENERATOR => vec![COAL],
            STATION => vec![MIRROR, COAL, CORE],
            _ => {
                if let Some(r) = self.recipe_at(anchor) {
                    r.input
                        .iter()
                        .filter(|&&(id, n)| id > 0 && n > 0)
                        .map(|&(id, _)| id)
                        .collect()
                } else {
                    Vec::new()
                }
            }
        };
        for item in items_to_fill {
            if let Some(room) = self.input_room(anchor, item) {
                let take = room.min(self.stock[item as usize]);
                if take > 0 {
                    self.stock[item as usize] -= take;
                    let cur = self.cells[anchor].inv[item as usize];
                    let stack = self.progression.stack_limit(item);
                    self.cells[anchor].set_material(item, cur + take, stack);
                    total += take;
                }
            }
        }
        if total == 0 {
            -9
        } else {
            total as i32
        }
    }

    /// One-click take all output (or storage) items from a device into backpack.
    pub fn quick_take(&mut self, tile: usize, identity: i32) -> i32 {
        let Some(anchor) = self.footprints.owner(tile) else {
            return -15;
        };
        let cell = self.cells[anchor];
        if identity <= 0 || identity != cell.identity {
            return -15;
        }
        let mut total = 0u32;
        if matches!(cell.kind, DEPOT | FREIGHT_YARD) {
            for item in 1..ITEMS as u8 {
                let avail = self.cells[anchor].inv[item as usize];
                if avail == 0 {
                    continue;
                }
                let room = self.stock_room(item);
                let take = avail.min(room);
                if take > 0 {
                    self.stock[item as usize] += take;
                    let stack = self.progression.stack_limit(item);
                    self.cells[anchor].set_material(item, avail - take, stack);
                    total += take;
                }
            }
        } else if let Some(r) = self.recipe_at(anchor) {
            let item = r.output;
            let avail = self.cells[anchor].inv[item as usize];
            if avail > 0 {
                let room = self.stock_room(item);
                if room == 0 {
                    return -24;
                }
                let take = avail.min(room);
                self.cells[anchor].inv[item as usize] -= take;
                self.stock[item as usize] += take;
                total = take;
            }
        } else {
            return -9;
        }
        if total == 0 {
            -9
        } else {
            total as i32
        }
    }

    pub fn append_slots(&self, tile: usize, out: &mut Vec<i32>) -> i32 {
        let cell = self.cells[tile];
        let recipe = self.recipe_at(tile);
        let header = out.len();
        for item in 1..ITEMS as u8 {
            if item == SPEED_MODULE && !matches!(cell.kind, DEPOT | FREIGHT_YARD) {
                continue;
            }
            let count = cell.inv[item as usize];
            if count == 0 && matches!(cell.kind, DEPOT | FREIGHT_YARD) {
                continue;
            }
            let stack = self.progression.stack_limit(item) as i32;
            if matches!(cell.kind, DEPOT | FREIGHT_YARD) {
                let is_receiver = cell.kind == FREIGHT_YARD
                    && matches!(bridgehead_role(tile), Some((_, false)));
                wire::Slot {
                    item: item.into(),
                    role: if is_receiver { 2 } else { 1 },
                    count: count as i32,
                    stack,
                    permissions: (i32::from(!is_receiver))
                        | (1 << 1)
                        | (i32::from(cell.storage_room(item, stack as u32) > 0) << 2),
                }
                .append(out);
                continue;
            }
            if let Some(room) = self.input_room(tile, item) {
                if cell.kind != HUB {
                    wire::Slot {
                        item: item.into(),
                        role: 1,
                        count: count as i32,
                        stack,
                        permissions: 1 | (1 << 1) | (i32::from(room > 0) << 2),
                    }
                    .append(out);
                }
            }
            if recipe.as_ref().is_some_and(|r| r.output == item) {
                wire::Slot {
                    item: item.into(),
                    role: 2,
                    count: count as i32,
                    stack,
                    permissions: 2,
                }
                .append(out);
            }
        }
        let max_mods = MODULE_SLOTS[cell.kind as usize];
        if max_mods > 0 {
            let count = cell.inv[SPEED_MODULE as usize];
            wire::Slot {
                item: SPEED_MODULE.into(),
                role: 3,
                count: count as i32,
                stack: i32::from(max_mods),
                permissions: 3 | (i32::from(count < u32::from(max_mods)) << 2),
            }
            .append(out);
        }
        ((out.len() - header) / wire::Slot::WORDS) as i32
    }
}
