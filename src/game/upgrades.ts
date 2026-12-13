/**
 * Upgrades — прокачка забега.
 *
 * Детали выпадают из врагов внутри забега и тратятся в ангаре между
 * волнами; их баланс живёт в кошельке (`game/economy/Wallet`), а не в
 * этом состоянии. Всё, что здесь куплено, сбрасывается при старте нового
 * забега: постоянными остаются только кредиты и таланты Эха Разлома.
 */

import type { MetaBonuses } from "./meta/types";
import { noMetaBonuses } from "./meta/types";
import { PLAYER_AIM_BASE_CHANCE } from "./balance/accuracy";
import { DEFAULT_PARAMS, type PlayerParams } from "./balance/params/GameParams";
import { SHIP_CATALOG, type ShipDef } from "./ships/ShipCatalog";
import {
  BASE_WEAPON_MODEL,
  type WeaponId,
  type WeaponLoadout,
  type WeaponLoadoutEntry,
  type WeaponModelUpgrades,
} from "./weapons/Weapon";
import type { TKey } from "../i18n";
import type { PersistencePort } from "./core/PersistencePort";
import { STORAGE_KEYS } from "./core/storageKeys";
import { readNumber, writeNumber } from "./core/storage";

/* ======================== Storage keys ======================== */

const LS_BEST_WAVE = STORAGE_KEYS.bestWave;

/* ======================== Types ======================== */

export interface UpgradeTier {
  baseCost: number;      // стоимость базового уровня
  costStep: number;      // +к стоимости за каждый уровень
  maxLevel: number;      // макс. уровень (0 = выключено)
}

/** Все прокачиваемые линии прокачки. */
export type UpgradeKey =
  | "hull"
  | "speed"
  | "guns"
  | "drones"
  | "shield"
  | "shieldPercent"
  | "shieldRegen"
  | "fireRate"
  | "rateDuration"
  | "healDuration"
  | "healRate";

export interface PlayerUpgrades {
  hull: number;           // уровень прокачки корпуса (+20 HP за уровень)
  speed: number;          // уровень скорости (+5% за уровень)
  guns: number;           // уровень орудий (+1 слот оружия за уровень, макс 2)
  drones: number;         // уровень дронов (+1 дрон за уровень, макс 8)
  shield: number;         // щит куплен (1) или ещё нет (0) — базовые 5% и 9 ед/с
  shieldPercent: number;  // процент блокировки урона щитом (5% + 5% за уровень)
  shieldRegen: number;    // скорость восстановления энергии щита (+30% за уровень)
  fireRate: number;       // уровень «Темп огня» — ускорение стрельбы всех орудий
  rateDuration: number;   // уровень «Время действия» бонуса «Темп огня»
  healDuration: number;   // уровень «Время действия» бонуса «Здоровье»
  healRate: number;       // уровень «Восстановление/с» бонуса «Здоровье»
}

/* ======================== Weapon loadout (armory) ======================== */

/** Линии апгрейда оружия в арсенале. */
export type WeaponStatKey = keyof WeaponModelUpgrades;

/** Пустая запись арсенала (оружие не куплено, всё на нуле). */
function emptyWeaponEntry(): WeaponLoadoutEntry {
  return { owned: false, model: { ...BASE_WEAPON_MODEL } };
}

/**
 * Прибавка корпуса за уровень линии «корпус».
 *
 * Было +20 HP за уровень (120 → 320, больше 2.6×). Теперь +12 (120 → 240):
 * корпус важнее как буфер ошибок, а не как бессмертие.
 */
export const HULL_HP_PER_LEVEL = 12;

/** Пустой арсенал: ничего не куплено. */
export function emptyWeaponLoadout(): WeaponLoadout {
  return {
    cannon: emptyWeaponEntry(),
    missile: emptyWeaponEntry(),
    drone: emptyWeaponEntry(),
    laser: emptyWeaponEntry(),
    railgun: emptyWeaponEntry(),
    flak: emptyWeaponEntry(),
    tether: emptyWeaponEntry(),
    devourer: emptyWeaponEntry(),
  };
}

/**
 * Стартовый арсенал корабля: кораблю при создании выдаётся его стартовое
 * оружие. У первого корабля пушка, у второго лазер.
 */
export function startingWeaponLoadout(ship: ShipDef): WeaponLoadout {
  const loadout = emptyWeaponLoadout();
  for (const id of ship.startingWeapons) loadout[id].owned = true;
  return loadout;
}

/* ======================== Weapon stat scaling ======================== */

/** Максимальный уровень линии апгрейда оружия. */
export const WEAPON_STAT_MAX_LEVEL = 5;

/**
 * Доли прироста линии оружия по уровням. Сумма = 1.
 *
 * Улучшения не линейные: первое даёт мало, каждое следующее — больше
 * предыдущего. Поэтому раннее вложение слабое, а последний уровень —
 * самый дорогой по деталям и самый сильный по эффекту.
 */
export const WEAPON_UPGRADE_SHARES: readonly number[] = [0.08, 0.12, 0.18, 0.26, 0.36];

/** Накопленная доля линии оружия на уровне: 0 — ноль, 1 — максимум. */
export function weaponUpgradeShare(level: number): number {
  const lv = Math.max(0, Math.min(WEAPON_STAT_MAX_LEVEL, Math.floor(level)));
  let sum = 0;
  for (let i = 0; i < lv; i++) sum += WEAPON_UPGRADE_SHARES[i] ?? 0;
  return sum;
}

/* --- Границы линий оружия: минимум (уровень 0) и максимум (уровень 5). --- */

/** Урон: 0 % на нуле, +45 % на максимуме (было +60 % линейно). */
export const WEAPON_DAMAGE_MAX = 0.45;

/** Время перезарядки: 100 % на нуле, 78 % на максимуме (быстрее на 22 %). */
export const WEAPON_RELOAD_MIN = 1;
export const WEAPON_RELOAD_MAX = 0.78;

/** Точность: базовый шанс попадания на нуле, не больше 0.95 на максимуме. */
export const WEAPON_ACCURACY_MAX = 0.95;

/** Текущий множитель времени перезарядки оружия (меньше — быстрее). */
export function weaponReloadMult(model: WeaponModelUpgrades): number {
  const share = weaponUpgradeShare(model.reload);
  return WEAPON_RELOAD_MIN + (WEAPON_RELOAD_MAX - WEAPON_RELOAD_MIN) * share;
}

/** Текущий множитель урона оружия. */
export function weaponDamageMult(model: WeaponModelUpgrades): number {
  return 1 + WEAPON_DAMAGE_MAX * weaponUpgradeShare(model.damage);
}

/** Прибавка к шансу попадания от линии точности (0..0.20). */
export function weaponAccuracyBonus(model: WeaponModelUpgrades): number {
  return (WEAPON_ACCURACY_MAX - PLAYER_AIM_BASE_CHANCE) * weaponUpgradeShare(model.accuracy);
}

/**
 * Эффективная точность оружия в бою: для пушки и лазера
 * персональная линия «точность» арсенала добавляется поверх базового шанса.
 */
export function weaponHitChance(id: WeaponId, model: WeaponModelUpgrades): number {
  if (id === "cannon" || id === "laser" || id === "railgun" || id === "flak") {
    return Math.min(WEAPON_ACCURACY_MAX, PLAYER_AIM_BASE_CHANCE + weaponAccuracyBonus(model));
  }
  return PLAYER_AIM_BASE_CHANCE;
}

/** Стоимость уровня линии оружия (идёт после текущего уровня). */
export function weaponUpgradeCost(level: number): number {
  return 180 + 140 * Math.max(0, level);
}

/**
 * Стоимость уровня линии крита: 150 + 120×level (GDD §6.7).
 *
 * Крит дешевле урона: в среднем он даёт меньше DPS и работает только
 * на состоявшихся попаданиях.
 */
export function weaponCritUpgradeCost(level: number): number {
  return 150 + 120 * Math.max(0, level);
}

/** Стоимость уровня любой линии оружия в арсенале. */
export function weaponStatUpgradeCost(stat: WeaponStatKey, level: number): number {
  return stat === "crit" ? weaponCritUpgradeCost(level) : weaponUpgradeCost(level);
}

/**
 * Стоимость покупки оружия в мастерской: одинакова для всех орудий.
 * Стартовое оружие не покупается — корабль получает его при создании.
 *
 * Все орудия стоят 420 (было 900)
 */
export function weaponCost(): number {
  return 420;
}

/* ======================== Default state ======================== */

export function defaultUpgrades(): PlayerUpgrades {
  return {
    hull: 0,
    speed: 0,
    guns: 0,
    drones: 0,
    shield: 0,
    shieldPercent: 0,
    shieldRegen: 0,
    fireRate: 0,
    rateDuration: 0,
    healDuration: 0,
    healRate: 0,
  };
}

/* ======================== Slot caps ======================== */

/**
 * Максимум слотов оружия базового корабля.
 *
 * Арсенал шире (7 орудий), но «Авангард» несёт не больше 5 стволов:
 * выбор сборки важнее, чем «поставить всё сразу». Фрегат расширяет
 * потолок до 6 — свои пределы живут в `ships/ShipCatalog`.
 */
export const MAX_WEAPON_SLOTS = 5;

/** Максимум слотов под дроны базового корабля (фрегат — 5). */
export const MAX_DRONE_SLOTS = 4;

/* ======================== Tier definitions ======================== */

/**
 * Стоимости подобраны так, чтобы суммарная стоимость ВСЕХ апгрейдов
 * совпадала с ожидаемым кумулятивным доходом деталей к 25–30-й волне.
 *
 * Пересчёт выполняется скриптом scripts/upgrade-cost-calc.mjs:
 * в него попадают те же линии и те же веса ценности, что и здесь.
 *
 * Вес ценности (что дороже):
 *  - drones (×1.3) — авто-DPS, самый сильный боевой апгрейд;
 *  - shieldPercent (×1.25) — супер-защита: постоянный срез урона;
 *  - guns (×1.15) — мультипликативный рост урона;
 *  - shieldRegen (×1.1) — защита: быстрее возвращается щит;
 *  - hull (×1.0) — защита;
 *  - speed (×0.6) — мобильность: самая влиятельная на выживаемость линия
 *    после пересмотра цены (было ×0.45: 460 деталей за +40 % скорости
 *    делали обгон врагов бесплатным билетом в безопасность).
 *
 * Щит покупается один раз (линия shield, maxLevel 1) и открывает две
 * под-линии: процент блокировки и скорость восстановления.
 */
export const UPGRADE_TIERS: Record<UpgradeKey, UpgradeTier> = {
  hull:          { baseCost: 81,  costStep: 60,  maxLevel: 10 },
  // Скорость: 8 уровней дают в сумме ~2 080 деталей вместо 460. Мобильность
  // должна быть выбором с ценой, а не бесплатным билетом в безопасность.
  speed:         { baseCost: 160, costStep: 30,  maxLevel: 8  },
  // Орудия: 1 базовый слот + уровень, всего не больше MAX_WEAPON_SLOTS (5),
  // поэтому 4 уровня — последний упирается в потолок слотов.
  guns:          { baseCost: 214, costStep: 160, maxLevel: MAX_WEAPON_SLOTS - 1 },
  // Дроны: 1 базовый слот + уровень, потолок — MAX_DRONE_SLOTS (4).
  drones:        { baseCost: 341, costStep: 239, maxLevel: MAX_DRONE_SLOTS - 1 },
  shield:        { baseCost: 420, costStep: 0,   maxLevel: 1  },
  shieldPercent: { baseCost: 160, costStep: 120, maxLevel: 7  },
  shieldRegen:   { baseCost: 110, costStep: 85,  maxLevel: 5  },
  fireRate:      { baseCost: 121, costStep: 81,  maxLevel: 10 },
  rateDuration:  { baseCost: 145, costStep: 116, maxLevel: 5  },
  healDuration:  { baseCost: 145, costStep: 116, maxLevel: 5  },
  healRate:      { baseCost: 121, costStep: 81,  maxLevel: 10 },
};

/** Ключи локализации для каждой ветки прокачки (статический маппинг). */
export const UPGRADE_LABEL: Record<UpgradeKey, { label: TKey; desc: TKey }> = {
  hull:          { label: "upgrade.hull",          desc: "upgrade.hullDesc" },
  speed:         { label: "upgrade.speed",         desc: "upgrade.speedDesc" },
  guns:          { label: "upgrade.guns",          desc: "upgrade.gunsDesc" },
  drones:        { label: "upgrade.drones",        desc: "upgrade.dronesDesc" },
  shield:        { label: "upgrade.shield",        desc: "upgrade.shieldDesc" },
  shieldPercent: { label: "upgrade.shieldPercent", desc: "upgrade.shieldPercentDesc" },
  shieldRegen:   { label: "upgrade.shieldRegen",   desc: "upgrade.shieldRegenDesc" },
  fireRate:      { label: "upgrade.fireRate",      desc: "upgrade.fireRateDesc" },
  rateDuration:  { label: "upgrade.rateDuration",  desc: "upgrade.rateDurationDesc" },
  healDuration:  { label: "upgrade.healDuration",  desc: "upgrade.healDurationDesc" },
  healRate:      { label: "upgrade.healRate",      desc: "upgrade.healRateDesc" },
};

/* ======================== Cost calculation ======================== */

/** Calculate cost to upgrade to next level */
export function upgradeCost(key: UpgradeKey, level: number): number {
  const tier = UPGRADE_TIERS[key];
  // Первый уровень дешевле: игрок должен получить значимый апгрейд
  // за 1–2 коротких забега, а не копить на него 4–10 попыток.
  const base = level === 0 ? tier.baseCost * 0.75 : tier.baseCost;
  return Math.round(base + tier.costStep * level);
}

/* ======================== Best wave tracking ======================== */

/** Загрузить лучший результат по волнам */
export function loadBestWave(storage: PersistencePort): number {
  const n = readNumber(storage, LS_BEST_WAVE, 1);
  return n > 0 ? Math.floor(n) : 1;
}

/** Сохранить лучший результат по волнам */
export function saveBestWave(wave: number, storage: PersistencePort): void {
  const current = loadBestWave(storage);
  if (wave > current) {
    writeNumber(storage, LS_BEST_WAVE, wave);
  }
}

/* ======================== Apply upgrades to game values ======================== */

export interface AppliedUpgrades {
  /** Максимальный корпус: 100 базис + 20 за уровень, множитель меты. */
  baseHp: number;
  /** Множитель темпа стрельбы: 1.0 база + 0.08 за уровень. */
  fireRateMult: number;
  /** Множитель длительности бонуса «темп огня»: 1.0 + 0.2 за уровень. */
  rateDurationMult: number;
  /** Множитель длительности бонуса «здоровье»: 1.0 + 0.2 за уровень. */
  healDurationMult: number;
  /** Множитель скорости восстановления бонуса «здоровье»: 1.0 + 0.2 за уровень. */
  healRateMult: number;
  /** Множитель скорости: 1.0 база + 0.05 за уровень. */
  speedMult: number;
  /** Число слотов оружия: стартовые слоты корабля + уровень, не выше потолка. */
  weaponSlots: number;
  /** Число слотов под дроны: стартовые слоты корабля + уровень, не выше потолка. */
  droneSlots: number;
  /** Щит куплен — без него блокировка урона и HUD-полоса не работают. */
  shieldOwned: boolean;
  /** Уровень линии «процент щита» (5% + 5% за уровень). */
  shieldBlockLevel: number;
  /** Уровень линии «скорость восстановления щита». */
  shieldRegenLevel: number;
  /** Множитель деталей за забег из мета-талантов. */
  partsMult: number;
  /** Множитель кредитов за забег из мета-талантов. */
  creditsMult: number;
}

/**
 * Пересчитать боевые значения из прокачки забега и бонусов меты.
 * Мета применяется поверх забега, поэтому один и тот же забег на разных
 * уровнях Эха Разлома ощущается по-разному. Постоянные характеристики
 * корабля — ещё один слой: они сдвигают корпус, скорость и потолок слотов.
 */
export function applyUpgrades(
  upgrades: PlayerUpgrades,
  meta: MetaBonuses = noMetaBonuses(),
  player: PlayerParams = DEFAULT_PARAMS.player,
  ship: ShipDef = SHIP_CATALOG.vanguard,
): AppliedUpgrades {
  // hp: базовый запас + 12 за уровень корпуса (было +20), затем множители
  // меты и корабля: полный корпус остаётся в пределах ~2× базового.
  const baseHp = Math.round(
    (player.baseHp + upgrades.hull * HULL_HP_PER_LEVEL) * meta.hpMult * ship.hullMult,
  );

  // fire rate: 1.0 base + 0.08 per level
  const fireRateMult = (1.0 + upgrades.fireRate * 0.08) * meta.fireRateMult;

  // rate bonus duration: 1.0 base + 0.2 per level
  const rateDurationMult = 1.0 + upgrades.rateDuration * 0.2;

  // heal bonus duration: 1.0 base + 0.2 per level
  const healDurationMult = 1.0 + upgrades.healDuration * 0.2;

  // heal bonus rate: 1.0 base + 0.2 per level
  const healRateMult = 1.0 + upgrades.healRate * 0.2;

  // speed: 1.0 base + 0.05 per level, затем множители меты и корабля
  const speedMult = (1.0 + upgrades.speed * 0.05) * meta.speedMult * ship.speedMult;

  // weapon slots: стартовые слоты корабля + уровень + мета, не выше потолка
  const weaponSlots = Math.min(
    ship.weaponSlotsBase + upgrades.guns + meta.weaponSlots,
    ship.weaponSlotsMax,
  );

  // drone slots: стартовые слоты корабля + уровень + мета, не выше потолка
  const droneSlots = Math.min(
    ship.droneSlotsBase + upgrades.drones + meta.droneSlots,
    ship.droneSlotsMax,
  );

  // Щит: покупается один раз, после покупки работают под-линии.
  const shieldOwned = Math.max(0, upgrades.shield) > 0;

  return {
    baseHp,
    fireRateMult,
    rateDurationMult,
    healDurationMult,
    healRateMult,
    speedMult,
    weaponSlots,
    droneSlots,
    shieldOwned,
    shieldBlockLevel: shieldOwned
      ? Math.max(0, upgrades.shieldPercent) + meta.shieldBlockLevel
      : 0,
    shieldRegenLevel: shieldOwned
      ? Math.max(0, upgrades.shieldRegen) + meta.shieldRegenLevel
      : 0,
    partsMult: meta.partsMult,
    creditsMult: meta.creditsMult,
  };
}
