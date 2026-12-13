/**
 * CannonWeapon — основная пушка игрока.
 *
 * Пушка стреляет, только когда куплена в арсенале. Если есть автоцель, орудие берёт упреждение:
 * снаряд летит не в текущую позицию врага, а в точку, где враг будет
 * к моменту подлёта. Точность задаётся апгрейдом арсенала и никогда
 * не бывает стопроцентной — промах остаётся разбросом угла.
 *
 * Число стволов складывается из постоянного слотового апгрейда
 * и временного бонуса «доп. стволы».
 *
 * Дальность снаряда задаётся временем жизни (BULLET_RANGE_PLAYER / скорость):
 * зона проницаема, поэтому выстрел не гаснет на её краю. CANNON_LEAD_TIME
 * задаёт лишь горизонт упреждения прицела.
 */

import { BULLET_RANGE_PLAYER } from "../balance";
import { mpsToPx } from "../balance/units";
import { aimAtTarget } from "../aiming/AimSolver";
import type {
    Weapon,
    WeaponContext,
    WeaponId,
    WeaponMeta,
    WeaponModifiers,
    WeaponSlotState,
} from "./Weapon";
import { WEAPON_CATALOG } from "./WeaponCatalog";

/**
 * Скорость снаряда пушки, м/с (1 360 м/с = 680 px/с). Поднята с 1 120 м/с:
 * болт долетал до дальней цели заметно позже выстрела, и упреждение
 * приходилось брать на большой срок.
 */
const CANNON_BULLET_SPEED = mpsToPx(1360);
/**
 * Горизонт упреждения прицела, секунды. Это НЕ время жизни снаряда:
 * дальность выстрела задаётся BULLET_RANGE_PLAYER. Параметр ограничивает
 * лишь дальность, на которую имеет смысл брать упреждение.
 */
const CANNON_LEAD_TIME = 0.85;
/** Время жизни снаряда: дальность / скорость. */
const CANNON_BULLET_LIFE = BULLET_RANGE_PLAYER / CANNON_BULLET_SPEED;
/** Базовый урон снаряда пушки. */
const CANNON_BULLET_DMG = 12;
/** Интервал между выстрелами в секундах. */
const CANNON_FIRE_CD = 0.455;
/** Максимальное число стволов пушки. */
export const CANNON_MAX_BARRELS = 5;
/** Смещения стволов относительно центра корабля. */
export const CANNON_BARREL_OFFSETS = [0, 9, -9, 17, -17];
/** Разброс ручного прицела — цели нет, упреждение применить не к чему. */
const CANNON_MANUAL_SPREAD = 0.02;
/** Число картечин в альтернативном залпе. */
const CANNON_ALT_PELLETS = 5;
/** Полуугол залпа картечи, радианы. */
const CANNON_ALT_SPREAD = 0.22;
/** Множитель урона картечины. */
const CANNON_ALT_DAMAGE = 0.6;
/** Скорость картечины, м/с. */
const CANNON_ALT_SPEED = mpsToPx(1040);
/** Время жизни картечины: ближний бой. */
const CANNON_ALT_LIFE = 0.3;
/** Перезарядка альтернативного залпа, секунды. */
const CANNON_ALT_CD = 1.3;
/** Эволюция «Шторм»: пуль в веере на ствол. */
const CANNON_EVOLVED_FAN = 3;
/** Полушаг веера эволюции, радианы. */
const CANNON_EVOLVED_SPREAD = 0.1;
/** Множитель урона одной пули веера: суммарно веер сильнее одиночного выстрела. */
const CANNON_EVOLVED_DAMAGE = 0.6;

export class CannonWeapon implements Weapon {
  readonly id: WeaponId = "cannon";
  readonly meta: WeaponMeta = WEAPON_CATALOG.cannon;
  readonly countUpgrade = null;
  readonly usesPersonalAccuracy = true;
  readonly baseDamage = CANNON_BULLET_DMG;

  /**
   * Пушка куплена в арсенале. По умолчанию true: базовый корабль начинает
   * с пушкой. Корабль может её запретить — тогда арсенал выставляет false.
   */
  private owned = true;
  /** Остаток перезарядки. */
  private fireCd = 0;
  /** Остаток перезарядки альтернативного залпа. */
  private altCd = 0;
  /** Персональный множитель перезарядки (арсенал). */
  private reloadMult = 1;
  /** Персональный множитель урона (арсенал). */
  private damageMult = 1;
  /** Персональная точность из арсенала. */
  private personalAccuracy: number | null = null;
  /** Шанс критического попадания (арсенал). */
  private critChance = 0;
  /** Множитель критического попадания. */
  private critMult = 1;
  /** Орудие эволюционировало: каждый ствол стреляет веером. */
  private evolved = false;

  reset(): void {
    this.owned = true;
    this.fireCd = 0;
    this.altCd = 0;
    this.reloadMult = 1;
    this.damageMult = 1;
    this.personalAccuracy = null;
    this.critChance = 0;
    this.critMult = 1;
    this.evolved = false;
  }

  isAvailable(): boolean {
    return this.owned;
  }

  activate(): void {
    // Отдельного подбора не требуется: owned решает, стреляет пушка или нет.
  }

  update(dt: number, ctx: WeaponContext): void {
    this.fireCd = Math.max(0, this.fireCd - dt);
    this.altCd = Math.max(0, this.altCd - dt);
    // Пушки нет в арсенале корабля — орудие молчит, как и остальные.
    if (!this.owned) return;
    if (!ctx.aim.firing || ctx.aim.angle === null) return;

    // Альтернативный огонь: залп картечи вместо точных очередей.
    if (ctx.aim.altFiring) {
      if (this.altCd > 0) return;
      this.altCd = (CANNON_ALT_CD * this.reloadMult) / ctx.bonuses.rateMult;
      this.fireShotgun(ctx);
      return;
    }

    if (this.fireCd > 0) return;
    this.fireCd = this.getReloadTime(ctx);
    this.fire(ctx);
  }

  getSlot(ctx: WeaponContext): WeaponSlotState {
    const max = this.getReloadTime(ctx);
    return {
      id: this.id,
      meta: this.meta,
      progress: max > 0 ? 1 - Math.min(1, Math.max(0, this.fireCd) / max) : 1,
      remaining: Math.max(0, this.fireCd),
    };
  }

  getInstanceCount(ctx: WeaponContext): number {
    if (!this.owned) return 0;
    return Math.min(CANNON_MAX_BARRELS, 1 + ctx.bonuses.extraBarrels);
  }

  applyModifiers(mods: WeaponModifiers): void {
    if (mods.owned != null) this.owned = mods.owned;
    if (mods.damageMult != null) this.damageMult = mods.damageMult;
    if (mods.reloadMult != null) this.reloadMult = mods.reloadMult;
    if (mods.accuracy != null) this.personalAccuracy = mods.accuracy;
    if (mods.critChance != null) this.critChance = mods.critChance;
    if (mods.critMult != null) this.critMult = mods.critMult;
    if (mods.evolved != null) this.evolved = mods.evolved;
  }

  /** Полная перезарядка пушки при текущем темпе стрельбы. */
  private getReloadTime(ctx: WeaponContext): number {
    return (CANNON_FIRE_CD * this.reloadMult) / ctx.bonuses.rateMult;
  }

  /** Точность пушки: персональная из арсенала или общий апгрейд. */
  private getHitChance(ctx: WeaponContext): number {
    return this.personalAccuracy ?? ctx.aim.hitChance;
  }

  /**
   * Направление стволов: с автоцелью — упреждающий угол с рассеиванием,
   * без цели — ручной прицел с минимальным разбросом.
   */
  private turretAngle(ctx: WeaponContext): number {
    const target = ctx.aim.target;
    if (!target) return ctx.aim.angle ?? 0;

    return aimAtTarget(
      {
        sx: ctx.player.x,
        sy: ctx.player.y,
        target: {
          x: target.position.x,
          y: target.position.y,
          vx: target.velocity.vx,
          vy: target.velocity.vy,
          r: target.radius.r,
        },
        bulletSpeed: CANNON_BULLET_SPEED,
        maxFlightTime: CANNON_LEAD_TIME,
      },
      this.getHitChance(ctx),
      target.radius.r,
      ctx.rng,
    );
  }

  /**
   * Выстрел: по одному снаряду из каждого ствола, у каждого свой разброс.
   * Время жизни ограничивает дальность, а не край зоны.
   */
  private fire(ctx: WeaponContext): void {
    const barrels = this.getInstanceCount(ctx);
    const turret = this.turretAngle(ctx);
    // Разброс стволов: при автонаведении он уже внесён упреждающим расчётом.
    const spread = ctx.aim.target ? 0 : CANNON_MANUAL_SPREAD;
    // Эволюция «Шторм»: каждый ствол бьёт веером из трёх пуль.
    const fan = this.evolved ? CANNON_EVOLVED_FAN : 1;
    const dmgMult = this.evolved ? CANNON_EVOLVED_DAMAGE : 1;

    for (let i = 0; i < barrels; i++) {
      const barrelAngle = turret + (ctx.rng.next() - 0.5) * 2 * spread;
      const offset = CANNON_BARREL_OFFSETS[i] ?? 0;
      for (let j = 0; j < fan; j++) {
        const pelletAngle = barrelAngle + (j - (fan - 1) / 2) * CANNON_EVOLVED_SPREAD;
        ctx.addBullet({
          x: ctx.player.x + Math.cos(turret) * 14 - Math.sin(turret) * offset,
          y: ctx.player.y + Math.sin(turret) * 14 + Math.cos(turret) * offset,
          vx: Math.cos(pelletAngle) * CANNON_BULLET_SPEED,
          vy: Math.sin(pelletAngle) * CANNON_BULLET_SPEED,
          life: CANNON_BULLET_LIFE,
          dmg: CANNON_BULLET_DMG * this.damageMult * dmgMult,
          crit: { chance: this.critChance, mult: this.critMult },
        });
      }
    }

    ctx.onFired(this.id);
  }

  /** Альтернативный залп: веер картечи по направлению стволов. */
  private fireShotgun(ctx: WeaponContext): void {
    const turret = this.turretAngle(ctx);
    const dmg = CANNON_BULLET_DMG * CANNON_ALT_DAMAGE * this.damageMult;

    for (let i = 0; i < CANNON_ALT_PELLETS; i++) {
      const offset = (i - (CANNON_ALT_PELLETS - 1) / 2) * CANNON_ALT_SPREAD;
      const angle = turret + offset + (ctx.rng.next() - 0.5) * CANNON_MANUAL_SPREAD;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      ctx.addBullet({
        x: ctx.player.x + dx * 14,
        y: ctx.player.y + dy * 14,
        vx: dx * CANNON_ALT_SPEED,
        vy: dy * CANNON_ALT_SPEED,
        life: CANNON_ALT_LIFE,
        dmg,
        crit: { chance: this.critChance, mult: this.critMult },
      });
    }

    ctx.onFired(this.id);
  }
}
