use crate::catalog::*;
use crate::world::{Cell, World};

pub fn installed_modules(cell: &Cell) -> u32 {
    if MODULE_SLOTS[cell.kind as usize] == 0 {
        0
    } else {
        cell.inv[SPEED_MODULE as usize].min(u32::from(MODULE_SLOTS[cell.kind as usize]))
    }
}

pub fn effective_ticks(cell: &Cell, base_ticks: u32) -> u32 {
    let mods = installed_modules(cell);
    let base_mult = u32::from(SPEED_MULTIPLIER_PCT[cell.kind as usize]).max(100);
    let total_pct = base_mult * (100 + mods * SPEED_MODULE_BONUS_PCT) / 100;
    (base_ticks * 100).div_ceil(total_pct.max(1)).max(1)
}

pub fn effective_power(cell: &Cell, base_power: u16) -> u16 {
    let mods = installed_modules(cell);
    let scaled = (u32::from(base_power) * (100 + mods * SPEED_MODULE_POWER_PCT) + 50) / 100;
    scaled.min(u32::from(u16::MAX)) as u16
}

pub fn device_recipe(cell: &Cell) -> Option<Recipe> {
    if is_miner(cell.kind) {
        let rate = u32::from(MINER_RATE[cell.kind as usize]);
        if rate == 0 || cell.mining_ore == 0 {
            return None;
        }
        let base_ticks = (HZ * 60).div_ceil(rate);
        return Some(Recipe {
            input: [(0, 0); 3],
            output: cell.mining_ore,
            amount: 1,
            ticks: effective_ticks(cell, base_ticks),
            power: effective_power(cell, MACHINE_POWER[cell.kind as usize]),
        });
    }
    if !PROCESSING[cell.kind as usize] {
        return None;
    }
    let idx = usize::from(cell.selected_recipe.checked_sub(1)?);
    let mut r = RECIPES.get(idx)?.recipe;
    r.ticks = effective_ticks(cell, r.ticks);
    r.power = effective_power(cell, MACHINE_POWER[cell.kind as usize]);
    Some(r)
}

impl World {
    pub fn recipe_at_cell(&self, cell: &Cell) -> Option<Recipe> {
        device_recipe(cell)
    }

    pub fn recipe_at(&self, tile: usize) -> Option<Recipe> {
        device_recipe(&self.cells[tile])
    }

    pub fn select_recipe(&mut self, tile: usize, identity: i32, key: i32) -> i32 {
        let Some(anchor) = self.footprints.owner(tile) else {
            return -15;
        };
        let cell = &self.cells[anchor];
        if identity <= 0 || identity != cell.identity {
            return -15;
        }
        if !PROCESSING[cell.kind as usize] {
            return -6;
        }
        let Some(index) = recipe_index(key) else {
            return -13;
        };
        let spec = &RECIPES[index];
        if !spec.machines.contains(&cell.kind) || self.progression.phase < spec.unlock_phase {
            return -6;
        }
        let selected = (index + 1) as u16;
        if cell.selected_recipe == selected {
            return 1;
        }
        if cell.progress != 0
            || cell
                .inv
                .iter()
                .enumerate()
                .any(|(item, amount)| item != SPEED_MODULE as usize && *amount != 0)
        {
            return -26;
        }
        self.materialize();
        self.cells[anchor].selected_recipe = selected;
        self.cells[anchor].identity = self.next_device_id;
        self.next_device_id += 1;
        self.rebuild();
        1
    }

    fn handcraft_stock(&self, spec: &RecipeSpec) -> Result<[u32; ITEMS], i32> {
        let Some(hc) = &spec.handcraft else {
            return Err(-6);
        };
        if self.progression.phase < hc.unlock_phase {
            return Err(-6);
        }
        let mut next = self.stock;
        for (item, amount) in hc.input {
            if item == 0 || amount == 0 {
                continue;
            }
            let slot = &mut next[item as usize];
            *slot = slot.checked_sub(u32::from(amount)).ok_or(-8)?;
        }
        let output = &mut next[spec.recipe.output as usize];
        *output = output
            .checked_add(u32::from(spec.recipe.amount))
            .ok_or(-24)?;
        self.fits_stock(&next).then_some(next).ok_or(-24)
    }

    pub fn start_handcraft(&mut self, key: i32, token: i32) -> i32 {
        let Some(index) = recipe_index(key) else {
            return -13;
        };
        if token <= 0 {
            return -1;
        }
        if let Err(error) = self.handcraft_stock(&RECIPES[index]) {
            return error;
        }
        self.handcraft = Some((index, token, self.tick));
        1
    }

    pub fn cancel_handcraft(&mut self, token: i32) -> i32 {
        if self.handcraft.is_some_and(|(_, active, _)| active == token) {
            self.handcraft = None;
        }
        1
    }

    pub fn finish_handcraft(&mut self, token: i32) -> i32 {
        let Some((index, active, started)) = self.handcraft else {
            return -1;
        };
        if token != active {
            return -1;
        }
        let spec = &RECIPES[index];
        let Some(hc) = &spec.handcraft else {
            return -6;
        };
        if self.tick.saturating_sub(started) < hc.ticks {
            return -27;
        }
        match self.handcraft_stock(spec) {
            Ok(next) => {
                self.stock = next;
                self.handcraft = Some((index, token, self.tick));
                spec.recipe.amount.into()
            }
            Err(error) => {
                self.handcraft = None;
                error
            }
        }
    }

    pub fn append_recipe_view(&self, out: &mut Vec<i32>, include: impl Fn(usize) -> bool) {
        for &tile in &self.machines {
            let cell = &self.cells[tile];
            if cell.selected_recipe > 0 && include(tile) {
                if let Some(r) = device_recipe(cell) {
                    wire::Recipe {
                        tile: tile as i32,
                        key: RECIPES[cell.selected_recipe as usize - 1].key,
                        ticks: r.ticks as i32,
                        power: i32::from(r.power),
                    }
                    .append(out);
                }
            }
        }
    }
}
