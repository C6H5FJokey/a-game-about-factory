use std::collections::{BTreeMap, HashSet};

use crate::catalog::*;
use crate::world::World;

const MAX_COUNT: u32 = i32::MAX as u32;
pub type Materials = [u32; ITEMS];
type MaterialRows = Box<[(u8, u32)]>;

enum Payment {
    Materials(MaterialRows),
    Bundle(i32),
}

struct Bundle {
    materials: MaterialRows,
    remaining: usize,
}

#[derive(Clone, Copy)]
pub struct Pile {
    pub id: i32,
    pub count: u32,
}

pub struct Ground {
    pub next_id: i32,
    pub piles: BTreeMap<(usize, u8), Pile>,
    payments: BTreeMap<usize, Payment>,
    bundles: BTreeMap<i32, Bundle>,
}

fn read_materials(data: &[i32], len: i32, max: i32) -> Option<(MaterialRows, &[i32])> {
    if !(1..ITEMS as i32).contains(&len) {
        return None;
    }
    let (rows, tail) = data.split_at_checked(len as usize * 2)?;
    let mut seen = [false; ITEMS];
    let mut materials = Vec::with_capacity(len as usize);
    for &[item, count] in rows.as_chunks::<2>().0 {
        if !(1..ITEMS as i32).contains(&item)
            || !(1..=max).contains(&count)
            || std::mem::replace(&mut seen[item as usize], true)
        {
            return None;
        }
        materials.push((item as u8, count as u32));
    }
    Some((materials.into_boxed_slice(), tail))
}

impl Default for Ground {
    fn default() -> Self {
        Self {
            next_id: 1,
            piles: BTreeMap::new(),
            payments: BTreeMap::new(),
            bundles: BTreeMap::new(),
        }
    }
}

impl Ground {
    pub fn record_device(&mut self, tile: usize, materials: &[(u8, u32)]) {
        if !materials.is_empty() {
            self.payments
                .insert(tile, Payment::Materials(materials.into()));
        }
    }

    pub fn record_bundle(
        &mut self,
        id: i32,
        materials: &[(u8, u32)],
        sites: impl IntoIterator<Item = usize>,
    ) {
        let mut remaining = 0;
        for site in sites {
            self.payments.insert(site, Payment::Bundle(id));
            remaining += 1;
        }
        if remaining > 0 {
            self.bundles.insert(
                id,
                Bundle {
                    materials: materials.into(),
                    remaining,
                },
            );
        }
    }

    fn can_add(&self, tile: usize, item: u8, count: u32) -> bool {
        let current = self.piles.get(&(tile, item)).map_or(0, |p| p.count);
        count <= MAX_COUNT - current
    }

    fn add(&mut self, tile: usize, item: u8, count: u32) {
        self.piles
            .entry((tile, item))
            .and_modify(|p| p.count += count)
            .or_insert_with(|| {
                let id = self.next_id;
                self.next_id += 1;
                Pile { id, count }
            });
    }

    pub fn append_view(&self, out: &mut Vec<i32>, include: impl Fn(usize) -> bool) {
        for (&(tile, item), pile) in &self.piles {
            if include(tile) {
                wire::Ground {
                    tile: tile as i32,
                    item: item.into(),
                    id: pile.id,
                    count: pile.count as i32,
                }
                .append(out);
            }
        }
    }

    pub fn write_save(&self, out: &mut Vec<i32>) {
        out.extend([
            self.next_id,
            self.piles.len() as i32,
            self.payments.len() as i32,
            self.bundles.len() as i32,
        ]);
        for (&(tile, item), pile) in &self.piles {
            out.extend([tile as i32, item.into(), pile.id, pile.count as i32]);
        }
        for (&tile, payment) in &self.payments {
            out.push(tile as i32);
            match payment {
                Payment::Materials(rows) => {
                    out.extend([0, rows.len() as i32]);
                    for &(item, count) in rows {
                        out.extend([item.into(), count as i32]);
                    }
                }
                Payment::Bundle(id) => out.extend([1, *id]),
            }
        }
        for (&id, bundle) in &self.bundles {
            out.extend([id, bundle.materials.len() as i32, bundle.remaining as i32]);
            for &(item, count) in &bundle.materials {
                out.extend([item.into(), count as i32]);
            }
        }
    }
}

impl World {
    pub fn settle_removals(
        &mut self,
        mut stock: Materials,
        removals: impl IntoIterator<Item = (usize, Materials)>,
    ) -> Result<(), i32> {
        let mut tiles = Vec::new();
        let mut drops = Vec::new();
        let mut groups = BTreeMap::new();
        let mut new_piles = 0i32;
        for (site, mut returned) in removals {
            tiles.push(site);
            match self.ground.payments.get(&site) {
                Some(Payment::Materials(cost)) => {
                    for &(item, count) in cost.iter() {
                        returned[item as usize] += count;
                    }
                }
                Some(Payment::Bundle(id)) => {
                    let bundle = &self.ground.bundles[id];
                    let remaining = groups.entry(*id).or_insert(bundle.remaining);
                    *remaining -= 1;
                    if *remaining == 0 {
                        for &(item, count) in &bundle.materials {
                            returned[item as usize] += count;
                        }
                    }
                }
                None => {}
            }
            for (item, total) in returned
                .into_iter()
                .enumerate()
                .skip(1)
                .filter(|&(_, n)| n > 0)
            {
                let item = item as u8;
                let accepted = total.min(self.stock_room_for(&stock, item));
                stock[item as usize] += accepted;
                let excess = total - accepted;
                if excess == 0 {
                    continue;
                }
                if !self.ground.can_add(site, item, excess) {
                    return Err(-29);
                }
                new_piles += i32::from(!self.ground.piles.contains_key(&(site, item)));
                drops.push((site, item, excess));
            }
        }
        self.ground.next_id.checked_add(new_piles).ok_or(-29)?;
        self.stock = stock;
        for tile in tiles {
            self.ground.payments.remove(&tile);
        }
        for (id, remaining) in groups {
            if remaining == 0 {
                self.ground.bundles.remove(&id);
            } else {
                self.ground.bundles.get_mut(&id).unwrap().remaining = remaining;
            }
        }
        for (tile, item, count) in drops {
            self.ground.add(tile, item, count);
        }
        Ok(())
    }

    pub fn drop_held(&mut self, tile: usize, item: i32, count: i32) -> i32 {
        if tile >= N || !self.region_unlocked(tile) || terrain_at(tile) == TERRAIN_CHASM {
            return -3;
        }
        if !(1..ITEMS as i32).contains(&item) || count <= 0 {
            return -1;
        }
        let (item, amount) = (item as u8, count as u32);
        if self.stock[item as usize] < amount {
            return -9;
        }
        if !self.ground.can_add(tile, item, amount)
            || (self.ground.next_id == i32::MAX && !self.ground.piles.contains_key(&(tile, item)))
        {
            return -29;
        }
        self.stock[item as usize] -= amount;
        self.ground.add(tile, item, amount);
        count
    }

    pub fn pick_ground(&mut self, tile: usize, item: i32, identity: i32) -> i32 {
        if tile >= N {
            return -3;
        }
        if !(1..ITEMS as i32).contains(&item) {
            return -1;
        }
        let key = (tile, item as u8);
        let Some(pile) = self
            .ground
            .piles
            .get(&key)
            .copied()
            .filter(|p| p.id == identity)
        else {
            return -28;
        };
        let picked = pile.count.min(self.stock_room(item as u8));
        if picked == 0 {
            return -24;
        }
        self.stock[item as usize] += picked;
        if picked == pile.count {
            self.ground.piles.remove(&key);
        } else {
            self.ground.piles.get_mut(&key).unwrap().count -= picked;
        }
        picked as i32
    }

    pub fn read_ground_save<'a>(&mut self, data: &'a [i32]) -> Option<&'a [i32]> {
        let [next_id, piles, payments, bundles, rest @ ..] = data else {
            return None;
        };
        let mut rest = rest;
        let (piles, payments, bundles) = (
            usize::try_from(*piles).ok()?,
            usize::try_from(*payments).ok()?,
            usize::try_from(*bundles).ok()?,
        );
        if *next_id < 1 || piles > N * ITEMS || payments > N || bundles > payments {
            return None;
        }
        let mut ids = HashSet::with_capacity(piles);
        let mut membership = BTreeMap::new();
        self.ground.next_id = *next_id;
        for _ in 0..piles {
            let [tile, item, id, count, tail @ ..] = rest else {
                return None;
            };
            let tile = usize::try_from(*tile).ok()?;
            if tile >= N
                || !(1..ITEMS as i32).contains(item)
                || !(1..*next_id).contains(id)
                || *count <= 0
                || !ids.insert(*id)
            {
                return None;
            }
            if self
                .ground
                .piles
                .insert(
                    (tile, *item as u8),
                    Pile {
                        id: *id,
                        count: *count as u32,
                    },
                )
                .is_some()
            {
                return None;
            }
            rest = tail;
        }
        for _ in 0..payments {
            let [tile, kind, value, tail @ ..] = rest else {
                return None;
            };
            let site = usize::try_from(*tile).ok()?;
            if site >= N || self.cells[site].kind == 0 {
                return None;
            }
            rest = tail;
            let payment = match kind {
                0 => {
                    let (materials, tail) = read_materials(rest, *value, u16::MAX.into())?;
                    rest = tail;
                    Payment::Materials(materials)
                }
                1 if (1..self.next_device_id).contains(value) => {
                    *membership.entry(*value).or_insert(0usize) += 1;
                    Payment::Bundle(*value)
                }
                _ => return None,
            };
            if self.ground.payments.insert(site, payment).is_some() {
                return None;
            }
        }
        for _ in 0..bundles {
            let [id, value, count, tail @ ..] = rest else {
                return None;
            };
            let remaining = membership.remove(id)?;
            if remaining as i32 != *count {
                return None;
            }
            rest = tail;
            let (materials, tail) =
                read_materials(rest, *value, i32::from(u16::MAX).saturating_mul(N as i32))?;
            rest = tail;
            self.ground.bundles.insert(
                *id,
                Bundle {
                    materials,
                    remaining,
                },
            );
        }
        membership.is_empty().then_some(rest)
    }
}
