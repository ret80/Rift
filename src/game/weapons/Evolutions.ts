/**
 * Эволюции оружия (GDD §6.6).
 *
 * Эволюция — финальная ступень одного орудия. Она не покупается сразу:
 * сначала игрок вкладывает детали во все линии орудия до максимума, а потом
 * платит ещё раз и получает новый режим стрельбы. Так эволюция — награда за
 * вложение в конкретное орудие, а не за универсальный рост.
 *
 * Каталог хранит только правило и цену. Само поведение живёт в классе оружия:
 * оно читает флаг `evolved` из `WeaponModifiers`.
 */

import type { TKey } from "../../i18n";
import type { WeaponId, WeaponStatKey } from "./Weapon";
import { WEAPON_STAT_MAX_LEVEL } from "../upgrades";

/** Описание эволюции одного орудия. */
export interface WeaponEvolution {
  /** Орудие, которое эволюционирует. */
  id: WeaponId;
  nameKey: TKey;
  descKey: TKey;
  /** Цена эволюции в деталях забега. */
  cost: number;
  /** Линии, которые должны быть на максимуме. */
  stats: readonly WeaponStatKey[];
}

/**
 * Каталог эволюций.
 *
 * Тетер и пожиратель пока без эволюции: их сила — не урон орудия, и отдельный
 * режим для них описан в GDD как будущая работа.
 */
export const WEAPON_EVOLUTIONS: Partial<Record<WeaponId, WeaponEvolution>> = {
  cannon: {
    id: "cannon",
    nameKey: "upgrade.evolution.cannon.name",
    descKey: "upgrade.evolution.cannon.desc",
    cost: 700,
    stats: ["reload", "damage", "accuracy", "crit"],
  },
  missile: {
    id: "missile",
    nameKey: "upgrade.evolution.missile.name",
    descKey: "upgrade.evolution.missile.desc",
    cost: 900,
    stats: ["reload", "damage", "crit"],
  },
  laser: {
    id: "laser",
    nameKey: "upgrade.evolution.laser.name",
    descKey: "upgrade.evolution.laser.desc",
    cost: 900,
    stats: ["reload", "damage", "accuracy", "crit"],
  },
  railgun: {
    id: "railgun",
    nameKey: "upgrade.evolution.railgun.name",
    descKey: "upgrade.evolution.railgun.desc",
    cost: 1100,
    stats: ["reload", "damage", "accuracy", "crit"],
  },
  flak: {
    id: "flak",
    nameKey: "upgrade.evolution.flak.name",
    descKey: "upgrade.evolution.flak.desc",
    cost: 1000,
    stats: ["reload", "damage", "accuracy", "crit"],
  },
};

/** Эволюция орудия; null — у орудия её нет. */
export function weaponEvolution(id: WeaponId): WeaponEvolution | null {
  return WEAPON_EVOLUTIONS[id] ?? null;
}

/** Все нужные линии орудия на максимуме. */
export function evolutionStatsMaxed(
  id: WeaponId,
  model: Record<WeaponStatKey, number>,
): boolean {
  const evolution = weaponEvolution(id);
  if (!evolution) return false;
  return evolution.stats.every((stat) => (model[stat] ?? 0) >= WEAPON_STAT_MAX_LEVEL);
}

/**
 * Можно ли эволюционировать орудие прямо сейчас.
 * Нужны купленное орудие, максимум всех его линий и отсутствие эволюции.
 */
export function canEvolveWeapon(
  id: WeaponId,
  entry: { owned: boolean; evolved?: boolean; model: Record<WeaponStatKey, number> },
): boolean {
  const evolution = weaponEvolution(id);
  if (!evolution) return false;
  return entry.owned && !entry.evolved && evolutionStatsMaxed(id, entry.model);
}
