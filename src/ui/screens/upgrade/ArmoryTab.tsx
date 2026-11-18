/**
 * Вкладка «Арсенал»: покупка оружия и прокачка его линий.
 */

import {
  weaponCost,
  weaponStatUpgradeCost,
  WEAPON_STAT_MAX_LEVEL,
  type WeaponStatKey,
} from "../../../game/upgrades";
import type { WeaponId, WeaponLoadout } from "../../../game/weapons/Weapon";
import type { ShipDef } from "../../../game/ships/ShipCatalog";
import { useT } from "../../../i18n";
import { achievementForReward } from "../../../game/meta/achievements";
import { Icon } from "../../components/Icon";
import {
  armoryWeaponsFor,
  WEAPON_STATS,
  WEAPON_STAT_ROW_CLASS,
  gamepadFocusStyle,
  weaponStatValue,
} from "./model";

export function ArmoryTab(props: {
  /** Баланс деталей из кошелька. */
  parts: number;
  /** Бесконечные детали: покупка доступна всегда. */
  infinite: boolean;
  loadout: WeaponLoadout | null;
  weaponSlots: number;
  usedWeaponSlots: number;
  /** Виды, закрытые достижением: покупка недоступна. */
  lockedIds: ReadonlySet<string>;
  onBuyWeapon: (id: WeaponId) => void;
  onBuyStat: (id: WeaponId, stat: WeaponStatKey) => void;
  focusedId?: string | null;
  /** Корабль забега: его арсенал не показывает недоступное оружие. */
  ship: ShipDef;
}) {
  const t = useT();
  const { parts, infinite, loadout, weaponSlots, usedWeaponSlots } = props;
  const weapons = armoryWeaponsFor(props.ship);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="mb-2 flex shrink-0 items-center justify-center gap-2
          text-[11px] tracking-[0.2em] text-[#6f86a8]"
        aria-label={`Weapon slots: ${usedWeaponSlots} of ${weaponSlots}`}
      >
        <span className="font-mono font-bold text-[#5ef2ff]">
          {usedWeaponSlots}/{weaponSlots}
        </span>
        <span>{t("upgrade.weapon.slots")}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1">
        {weapons.map((weapon) => {
          const entry = loadout?.[weapon.id];
          const owned = entry?.owned ?? false;
          const noFreeSlots = usedWeaponSlots >= weaponSlots;
          const locked = props.lockedIds.has(weapon.id);
          const achievement = achievementForReward("weapon", weapon.id);
          const weaponFocused = !owned && props.focusedId === `weapon:${weapon.id}`;
          return (
            <div
              key={weapon.id}
              className={`rounded border px-4 py-3 ${
                owned
                  ? "border-[#ffb84d]/40 bg-[#ffb84d]/5"
                  : "border-[#3d4f6d]/40 bg-[#0a1020]/60"
              }`}
              data-gamepad-focused={weaponFocused ? "true" : undefined}
              style={gamepadFocusStyle(weaponFocused)}
            >
              {/* Weapon header */}
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <Icon kind={weapon.icon} color={weapon.color} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-bold text-[#eaffff]">
                        {t(weapon.titleKey)}
                      </span>
                      {owned ? (
                        weapon.id === "cannon" ? (
                          <span className="font-mono text-[9px] tracking-[0.15em] text-[#5ef2ff]">
                            {t("upgrade.weapon.start")}
                          </span>
                        ) : (
                          <span className="font-mono text-[9px] tracking-[0.15em] text-[#ffb84d]">
                            {t("upgrade.weapon.owned")}
                          </span>
                        )
                      ) : null}
                    </div>
                    <div className="text-[10px] text-[#6f86a8]">{t(weapon.descKey)}</div>
                    {locked && achievement && (
                      <div className="text-[9px] text-[#c79bff]">
                        {t("upgrade.lockHint", { name: t(achievement.nameKey) })}
                      </div>
                    )}
                  </div>
                </div>
                {!owned && (
                  <button
                    onClick={() => props.onBuyWeapon(weapon.id)}
                    disabled={
                      locked || noFreeSlots || (!infinite && parts < weaponCost(weapon.id))
                    }
                    title={
                      locked && achievement
                        ? t("upgrade.lockHint", { name: t(achievement.nameKey) })
                        : noFreeSlots
                          ? t("upgrade.weapon.noSlots")
                          : !infinite && parts < weaponCost(weapon.id)
                            ? t("upgrade.noParts")
                            : undefined
                    }
                    className={`clip-btn btn-buy btn-amber text-xs font-mono tracking-[0.15em] ${
                      !locked && !noFreeSlots && (infinite || parts >= weaponCost(weapon.id))
                        ? "cursor-pointer"
                        : "cursor-not-allowed"
                    }`}
                  >
                    {weaponCost(weapon.id)}
                  </button>
                )}
              </div>

              {/* Stat rows */}
              {owned && (
                <div className="mt-3 flex flex-col gap-1.5">
                  {(weapon.stats ?? WEAPON_STATS).map((row) => {
                    const level = entry!.model[row.stat];
                    const maxed = level >= WEAPON_STAT_MAX_LEVEL;
                    const cost = weaponStatUpgradeCost(row.stat, level);
                    const affordable = maxed ? false : infinite || parts >= cost;
                    const statFocused = !maxed && props.focusedId === `weapon:${weapon.id}:${row.stat}`;
                    return (
                      <div
                        key={row.stat}
                        className={WEAPON_STAT_ROW_CLASS}
                        data-gamepad-focused={statFocused ? "true" : undefined}
                        style={gamepadFocusStyle(statFocused)}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-bold text-[#eaffff]">
                              {t(row.valueKey)}
                            </span>
                            <span className="font-mono text-[9px] text-[#6f86a8]">
                              {maxed ? `/// ${t("common.max")}` : `lv.${level}`}
                            </span>
                          </div>
                          <div className="text-[9px] text-[#6f86a8]">
                            {t(row.descKey)} ·{" "}
                            <span className="text-[#5ef2ff]">
                              {weaponStatValue(row.stat, weapon.id, entry!.model)}
                            </span>
                          </div>
                        </div>
                        {maxed ? (
                          <div className="font-mono text-[9px] tracking-[0.2em] text-[#5ef2ff]">
                            {t("common.max")}
                          </div>
                        ) : (
                          <button
                            onClick={() => props.onBuyStat(weapon.id, row.stat)}
                            disabled={!affordable}
                            title={!affordable ? t("upgrade.noParts") : undefined}
                            className={`clip-btn btn-buy text-xs font-mono tracking-[0.15em] ${
                              affordable ? "cursor-pointer" : "cursor-not-allowed"
                            }`}
                          >
                            {cost}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
