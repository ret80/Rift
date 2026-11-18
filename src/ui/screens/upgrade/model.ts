/**
 * Чистые данные и форматирование экрана прокачки.
 *
 * Здесь нет React: только каталоги строк, расчёт текущих значений линий и
 * общие CSS-классы. Компоненты вкладок берут отсюда всё, что можно посчитать
 * заранее.
 */

import {
  UPGRADE_TIERS,
  UPGRADE_LABEL,
  weaponReloadMult,
  weaponDamageMult,
  WEAPON_ACCURACY_PER_LEVEL,
  WEAPON_STAT_MAX_LEVEL,
  type UpgradeKey,
  type WeaponStatKey,
} from "../../../game/upgrades";
import {
  shieldBlockPercent,
  shieldRegenPerSecond,
  RATE_BOOST_TIME,
  HEAL_BONUS_TIME,
  HEAL_BASE,
} from "../../../game/balance/player";
import type { WeaponId, WeaponLoadout } from "../../../game/weapons/Weapon";
import { weaponCritChance } from "../../../game/weapons/Crit";
import {
  WEAPON_CATALOG,
  WEAPON_IDS,
  type WeaponArmoryId,
  type WeaponIcon,
} from "../../../game/weapons/WeaponCatalog";
import {
  DRONE_CATALOG,
  DRONE_STAT_MAX_LEVEL,
  droneDamageMult,
  droneReloadMult,
  type DroneId,
  type DroneLoadout,
  type DroneStatKey,
} from "../../../game/drones/Drone";
import {
  isWeaponAvailable,
  shipUpgradeMaxLevel,
  type ShipDef,
} from "../../../game/ships/ShipCatalog";
import type { TKey } from "../../../i18n";
import { t } from "../../../i18n";
import type { CSSProperties } from "react";

/** Подсветка кнопки, на которой сейчас фокус геймпада. */
export function gamepadFocusStyle(focused: boolean): CSSProperties | undefined {
  if (!focused) return undefined;
  return {
    borderColor: "#ffb84d",
    background: "rgba(255, 184, 77, 0.18)",
    color: "#fff7e0",
    filter: "drop-shadow(0 0 7px rgba(255, 184, 77, 0.7))",
  };
}

/** Линии корабля во вкладке «Корабль». */
export const SHIP_KEYS: Array<"hull" | "speed" | "guns" | "drones"> = [
  "hull", "speed", "guns", "drones",
];

/** Оформление строки линии прокачки (общий стиль для щита и бонусов). */
export const STAT_ROW_CLASS =
  "flex items-center justify-between gap-3 rounded border " +
  "border-[#3d4f6d]/25 bg-[#04070d]/40 px-3 py-2";

/** Оформление строки линии оружия. */
export const WEAPON_STAT_ROW_CLASS = STAT_ROW_CLASS;

/** Строки линий оружия. */
export const WEAPON_STATS: Array<{ stat: WeaponStatKey; valueKey: TKey; descKey: TKey }> = [
  { stat: "reload", valueKey: "upgrade.weapon.reload", descKey: "upgrade.weapon.reloadDesc" },
  { stat: "damage", valueKey: "upgrade.weapon.damage", descKey: "upgrade.weapon.damageDesc" },
  { stat: "accuracy", valueKey: "upgrade.weapon.accuracy", descKey: "upgrade.weapon.accuracyDesc" },
  { stat: "crit", valueKey: "upgrade.weapon.crit", descKey: "upgrade.weapon.critDesc" },
];

/** Виды оружия, доступные в арсенале вообще. */
export const ARMORY_WEAPONS: Array<{
  id: WeaponArmoryId;
  icon: WeaponIcon;
  color: string;
  titleKey: TKey;
  descKey: TKey;
  stats?: Array<{ stat: WeaponStatKey; valueKey: TKey; descKey: TKey }>;
}> = WEAPON_IDS.filter((id): id is WeaponArmoryId => id !== "drone").map((id) => {
  const entry = WEAPON_CATALOG[id];
  const titleKey: TKey = `upgrade.weapon.${id}`;
  const descKey: TKey = `upgrade.weapon.${id}Desc`;
  return {
    id,
    icon: entry.icon,
    color: entry.color,
    titleKey,
    descKey,
    // У оружия с самонаведением, сцеплением и площадным «плевком» линий
    // точности и крита нет: шанс попадания и крит там ни на что не влияют.
    stats: id === "tether" || id === "devourer"
      ? WEAPON_STATS.filter((row) => row.stat !== "accuracy" && row.stat !== "crit")
      : id === "missile"
        ? WEAPON_STATS.filter((row) => row.stat !== "accuracy")
        : undefined,
  };
});

/** Арсенал конкретного корабля: недоступное ему оружие скрыто. */
export function armoryWeaponsFor(ship: ShipDef) {
  return ARMORY_WEAPONS.filter((weapon) => isWeaponAvailable(ship, weapon.id));
}

/** Строки линий дрона. */
export const DRONE_STATS: Array<{ stat: DroneStatKey; valueKey: TKey; descKey: TKey }> = [
  { stat: "reload", valueKey: "upgrade.drone.reload", descKey: "upgrade.drone.reloadDesc" },
  { stat: "damage", valueKey: "upgrade.drone.damage", descKey: "upgrade.drone.damageDesc" },
];

export { DRONE_CATALOG, DRONE_STAT_MAX_LEVEL };

/** Текущее значение линии корабля/бонуса. */
export function getUpgradeValue(
  key: UpgradeKey,
  level: number,
): string {
  switch (key) {
    case "hull": return `${100 + level * 20} ${t("common.hp")}`;
    case "speed": return `${(100 + level * 5).toFixed(0)}%`;
    case "guns": return `${1 + level}`;
    case "drones": return `${1 + level}`;
    case "shield": return level > 0 ? t("common.on") : t("common.off");
    case "shieldPercent": return `${Math.round(shieldBlockPercent(level) * 100)}%`;
    case "shieldRegen": return `${shieldRegenPerSecond(level).toFixed(1)}${t("upgrade.perSecond")}`;
    case "fireRate": return `${(100 + level * 8).toFixed(0)}%`;
    case "rateDuration": return `${Math.round(RATE_BOOST_TIME * (1 + level * 0.2))}${t("common.seconds")}`;
    case "healDuration": return `${Math.round(HEAL_BONUS_TIME * (1 + level * 0.2))}${t("common.seconds")}`;
    case "healRate": return `${Math.round(HEAL_BASE * (1 + level * 0.2))}${t("upgrade.perSecond")}`;
    default: return `${level}`;
  }
}

/** Максимальный уровень линии для конкретного корабля. */
export function upgradeMaxLevel(key: UpgradeKey, ship: ShipDef): number {
  if (key === "guns" || key === "drones") return shipUpgradeMaxLevel(key, ship);
  return UPGRADE_TIERS[key].maxLevel;
}

/** Текст эффекта «текущее / максимум» для строки корабля. */
export function getEffectText(key: UpgradeKey, level: number, maxLevel: number): string {
  return `${getUpgradeValue(key, level)} / ${getUpgradeValue(key, maxLevel)}`;
}

/** Текущее значение линии оружия в процентах. */
export function weaponStatValue(
  stat: WeaponStatKey,
  id: WeaponId,
  model: WeaponLoadout[WeaponId]["model"],
): string {
  if (stat === "reload") {
    return `${Math.round(weaponReloadMult(model) * 100)}%`;
  }
  if (stat === "damage") {
    return `+${Math.round((weaponDamageMult(model) - 1) * 100)}%`;
  }
  if (stat === "crit") {
    return `${Math.round(weaponCritChance(id, model) * 100)}%`;
  }
  const level = Math.max(0, Math.min(WEAPON_STAT_MAX_LEVEL, model.accuracy));
  return `+${Math.round(level * WEAPON_ACCURACY_PER_LEVEL * 100)}%`;
}

/** Текущее значение линии дрона в процентах. */
export function droneStatValue(
  stat: DroneStatKey,
  model: DroneLoadout["entries"][DroneId]["model"],
): string {
  if (stat === "reload") {
    return `${Math.round(droneReloadMult(model) * 100)}%`;
  }
  return `+${Math.round((droneDamageMult(model) - 1) * 100)}%`;
}

export { UPGRADE_TIERS, UPGRADE_LABEL };
