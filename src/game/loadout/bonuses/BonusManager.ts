/**
 * BonusManager — владелец временных бонусов игрока.
 *
 * Построен по образцу WeaponManager (src/game/weapons/WeaponManager.ts):
 *   • хранит экземпляры всех бонусов и тикает их каждый кадр;
 *   • применяет бонус по поднятому пикапу (делегируя конкретному классу);
 *   • отдаёт снимок PlayerBonuses модулю оружия, физике и рендеру;
 *   • отдаёт слоты бонусов для строки снаряжения HUD.
 *
 * Менеджер не знает, что такое «пикап»; он знает только виды бонусов.
 * Мгновенные бонусы (ремонт, минерал) состояния не имеют и здесь
 * не хранятся — их применяет PickupEffects, а HUD мигает по событиям.
 */

import { PhasedSystem, Phase } from "../../ecs/SystemSchedule";
import type { PickupKind } from "../../balance";
import type { LoadoutSlotData } from "../LoadoutTypes";
import type { PlayerBonuses } from "./Bonus";
import {
  bonusIdForPickup,
  createBonusRegistry,
  type BonusRegistryData,
} from "./BonusRegistry";

export class BonusManager extends PhasedSystem {
  private bonuses: BonusRegistryData;
  /** Проклятие «Сброс бонусов»: новые пикапы подбираются, но не работают. */
  private suppressed = false;

  constructor() {
    super(Phase.Upkeep);
    this.bonuses = createBonusRegistry();
  }

  /** Тик всех временных бонусов (внутри engine.run(dt)). */
  process(dt: number): void {
    for (const bonus of Object.values(this.bonuses)) {
      bonus.update(dt);
    }
  }

  /** Сброс всех бонусов — начало забега. */
  reset(): void {
    this.suppressed = false;
    for (const bonus of Object.values(this.bonuses)) {
      bonus.reset();
    }
  }

  /**
   * Применить временный бонус по поднятому пикапу.
   * Пикапы оружия и мгновенные бонусы игнорируются (не наша зона).
   */
  applyPickup(kind: PickupKind): void {
    const id = bonusIdForPickup(kind);
    if (!id) return;
    // Под проклятием пикап расходуется, но эффект не включается.
    if (this.suppressed) return;
    this.bonuses[id]?.activate();
  }

  /** Снять все активные бонусы (проклятие «Сброс бонусов»). */
  cancelAll(): void {
    for (const bonus of Object.values(this.bonuses)) {
      bonus.reset();
    }
  }

  /** Проклятие «Сброс бонусов»: пока true, новые бонусы не включаются. */
  setSuppressed(on: boolean): void {
    this.suppressed = on;
  }

  /** Снимок бонусов для модуля оружия (множитель темпа, стволы). */
  getBonuses(): PlayerBonuses {
    return {
      rateMult: this.getRateMult(),
      rateT: this.getRateT(),
      extraBarrels: this.getExtraBarrels(),
    };
  }

  /** Множитель темпа стрельбы от бонуса «темп огня». */
  getRateMult(): number {
    return this.bonuses.rate.getRateMult();
  }

  /** Задать множитель длительности бонуса «темп огня» из прокачки. */
  setRateDurationMult(mult: number): void {
    this.bonuses.rate.setDurationMult(mult);
  }

  /** Задать множитель длительности бонуса «здоровье» из прокачки. */
  setHealDurationMult(mult: number): void {
    this.bonuses.heal.setDurationMult(mult);
  }

  /** Задать множитель скорости восстановления бонуса «здоровье». */
  setHealRateMult(mult: number): void {
    this.bonuses.heal.setHealRateMult(mult);
  }

  /** Подключить восстановление корпуса бонусом «здоровье». */
  setHealHook(hook: (amount: number) => void): void {
    this.bonuses.heal.setHealHook(hook);
  }

  /** Остаток бонуса «темп огня», секунды. */
  getRateT(): number {
    return this.bonuses.rate.getRemaining();
  }

  /** Временно добавленные стволы пушки. */
  getExtraBarrels(): number {
    return this.bonuses.guns.getExtraBarrels();
  }

  /** Слоты активных временных бонусов для строки снаряжения. */
  getSlots(): LoadoutSlotData[] {
    const slots: LoadoutSlotData[] = [];
    for (const bonus of Object.values(this.bonuses)) {
      if (!bonus.isActive()) continue;
      slots.push({
        kind: bonus.id,
        meta: bonus.meta,
        progress: bonus.getProgress(),
        remaining: bonus.getRemaining(),
      });
    }
    return slots;
  }
}
