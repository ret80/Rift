/**
 * WeaponManager — владелец оружия игрока.
 *
 * Менеджер отвечает за три вещи:
 *   • хранит экземпляры всех видов оружия и обновляет их каждый кадр;
 *   • ведёт наведение (автоцель + ручной прицел) и передаёт его оружию;
 *   • раскладывает персистентные апгрейды по подходящим видам оружия.
 *
 * Менеджер ничего не знает о пулах игры: всё, что нужно оружию,
 * он получает через WeaponWorld — набор провайдеров живых данных.
 */

import { PhasedSystem, Phase } from "../ecs/SystemSchedule";
import { PLAYER_AIM_BASE_CHANCE } from "../balance";
import { weaponDamageMult, weaponReloadMult, weaponHitChance } from "../upgrades";
import { weaponCritChance, weaponCritMult } from "./Crit";
import type { Rng } from "../core/rng";
import type { LoadoutSlotData } from "../loadout/LoadoutTypes";
import type { PlayerBonuses } from "../loadout/bonuses/Bonus";
import type { BeamSpawn, BulletSpawn } from "../ecs/spawn";
import { Targeting, DEFAULT_TARGET_RANGE } from "./Targeting";
import type { AnchorTarget } from "./Weapon";
import type { DroneFleetSpec } from "../drones/Drone";
import type { AllyDroneSpawn, BeamRef, DroneRef, EnemyBulletRef, EnemyRef } from "../ecs";
import type { EnemyDamagePort } from "../ecs/EnemyLifecycle";
import type {
  AimState,
  PlayerSnapshot,
  Weapon,
  WeaponContext,
  WeaponId,
  WeaponLoadout,
  WeaponModifiers,
  WeaponUpgrades,
} from "./Weapon";
import { createWeaponRegistry } from "./WeaponRegistry";

/** Провайдеры живых данных игрового мира для оружия. */
export interface WeaponWorld extends EnemyDamagePort {
  /** Текущее состояние игрока. */
  getPlayer(): PlayerSnapshot;
  /** Враги — цели для наведения. */
  getEnemies(): readonly EnemyRef[];
  /** Якоря-разломы — цель волны (вне ECS-врагов). */
  getAnchors?(): readonly AnchorTarget[];
  /** Нанести урон якорю (мгновенные орудия: луч, рельса, цепь, выброс). */
  damageAnchor?(anchorId: string, dmg: number): void;
  /** Вражеские снаряды — для оружия, которое их поглощает. */
  getEnemyBullets?(): EnemyBulletRef[];
  /** Удалить вражеский снаряд (поглощение). */
  removeEnemyBullet?(bullet: EnemyBulletRef): void;
  /** Зарегистрировать новый снаряд игрока в ECS-мире. */
  addBullet(bullet: BulletSpawn): void;
  /** Пул дронов-компаньонов (живые связки компонентов). */
  getDrones(): DroneRef[];
  /** Зарегистрировать новый дрон-компаньон в ECS-мире. */
  addAllyDrone(drone: AllyDroneSpawn): void;
  /** Текущие временные бонусы игрока. */
  getBonuses(): PlayerBonuses;
  /** Пул лучей лазера — визуальная трасса выстрела. */
  getBeams?(): BeamRef[];
  /** Зарегистрировать новый визуальный луч лазера в ECS-мире. */
  addBeam?(beam: BeamSpawn): void;
}

export class WeaponManager extends PhasedSystem {
  private weapons: Record<WeaponId, Weapon>;
  private targeting: Targeting;
  private world: WeaponWorld;
  private onWeaponFired: (id: WeaponId) => void;
  /** Шанс попадания орудий игрока (0..1, всегда < 1). */
  private hitChance = PLAYER_AIM_BASE_CHANCE;
  /** Множитель темпа стрельбы из постоянного бонуса «Темп огня». */
  private fireRateMult = 1;
  /** Арсенал: купленные виды оружия и их модели. */
  private loadout: WeaponLoadout | null = null;
  /** Снимок флота купленных дронов (для DroneWeapon). */
  private droneFleet: DroneFleetSpec | undefined = undefined;
  /** Орудие, отключённое проклятием бури; null — все орудия работают. */
  private suppressedWeapon: WeaponId | null = null;

  /** Текущий шанс попадания орудий игрока (для систем дронов). */
  getHitChance(): number {
    return this.hitChance;
  }

  /** Текущий множитель темпа стрельбы (для систем дронов). */
  getFireRateMult(): number {
    return this.fireRateMult;
  }

  constructor(
    world: WeaponWorld,
    onWeaponFired: (id: WeaponId) => void,
    /** Боевой поток случайности (разброс стволов). */
    private readonly rng: Rng,
    /** Визуальный поток (seed'ы лучей). */
    private readonly rngFx: Rng,
    targetRange: number = DEFAULT_TARGET_RANGE
  ) {
    super(Phase.Weapons);
    this.world = world;
    this.onWeaponFired = onWeaponFired;
    this.weapons = createWeaponRegistry();
    this.targeting = new Targeting(targetRange);
  }

  /** Тик оружия: обновить наведение и все виды оружия. */
  process(dt: number): void {
    this.targeting.update(
      this.world.getPlayer(),
      this.world.getEnemies(),
      this.world.getAnchors?.() ?? [],
    );
    const ctx = this.buildContext();
    for (const weapon of Object.values(this.weapons)) {
      // Проклятие «Отказ оружия»: одно орудие молчит, его таймеры стоят.
      if (weapon.id === this.suppressedWeapon) continue;
      weapon.update(dt, ctx);
    }
  }

  /** Отключить одно орудие проклятием бури; null — вернуть все. */
  setSuppressedWeapon(id: WeaponId | null): void {
    this.suppressedWeapon = id;
  }

  /** Активировать оружие — подбор пикапа с оружием. */
  equipWeapon(id: WeaponId): void {
    this.weapons[id]?.activate(this.buildContext());
  }

  /** Сбросить оружие — начало забега. */
  reset(): void {
    this.fireRateMult = 1;
    this.hitChance = PLAYER_AIM_BASE_CHANCE;
    this.suppressedWeapon = null;
    const ctx = this.buildContext();
    for (const weapon of Object.values(this.weapons)) {
      weapon.reset(ctx);
    }
  }

  /** Применить персистентные апгрейды к подходящим видам оружия. */
  applyUpgrades(upgrades: WeaponUpgrades): void {
    this.fireRateMult = upgrades.fireRateMult;
    const ctx = this.buildContext();
    for (const weapon of Object.values(this.weapons)) {
      const mods: WeaponModifiers = {};
      if (weapon.countUpgrade === "drones") mods.count = upgrades.droneSlots;
      const entry = this.loadout?.[weapon.id];
      if (entry) {
        mods.owned = entry.owned;
        mods.evolved = entry.evolved === true;
        mods.model = { ...entry.model };
        mods.reloadMult = weaponReloadMult(entry.model);
        mods.damageMult = weaponDamageMult(entry.model);
        mods.critChance = weaponCritChance(weapon.id, entry.model);
        mods.critMult = weaponCritMult(weapon.id);
        if (weapon.usesPersonalAccuracy) {
          mods.accuracy = weaponHitChance(weapon.id, entry.model);
        }
      }
      if (weapon.id === "drone") {
        mods.droneFleet = this.droneFleet;
      }
      weapon.applyModifiers(mods, ctx);
    }
  }

  /** Установить персистентный арсенал из хранилища. */
  setLoadout(loadout: WeaponLoadout): void {
    this.loadout = loadout;
  }

  /** Установить снимок флота купленных дронов. */
  setDroneFleet(fleet: DroneFleetSpec): void {
    this.droneFleet = fleet;
  }

  /** Оружие куплено игроком. */
  isOwned(id: WeaponId): boolean {
    return this.loadout?.[id]?.owned ?? false;
  }

  /** Слоты оружия для строки снаряжения. */
  getSlots(): LoadoutSlotData[] {
    const ctx = this.buildContext();
    const slots: LoadoutSlotData[] = [];
    for (const weapon of Object.values(this.weapons)) {
      if (!weapon.isAvailable(ctx)) continue;
      const slot = weapon.getSlot(ctx);
      slots.push({
        kind: slot.id,
        meta: slot.meta,
        progress: slot.progress,
        remaining: slot.remaining,
      });
    }
    return slots;
  }

  /** Число экземпляров оружия у игрока (стволы пушки, дроны). */
  getInstanceCount(id: WeaponId): number {
    const weapon = this.weapons[id];
    return weapon ? weapon.getInstanceCount(this.buildContext()) : 0;
  }

  /** Задать ручной прицел (мышь/тач). */
  setManualAim(angle: number | null): void {
    this.targeting.setManualAim(angle);
  }

  /** Подключить проверку зоны глушилки. */
  setJammerSource(source: (x: number, y: number) => boolean): void {
    this.targeting.setJammerSource(source);
  }

  /** Сообщить, что игрок держит огонь. */
  setManualFiring(firing: boolean): void {
    this.targeting.setManualFiring(firing);
  }

  /** Отключить огонь игрока целиком (отладочная кнопка теста). */
  setFireSuppressed(on: boolean): void {
    this.targeting.setFireSuppressed(on);
  }

  /** Передать оружию цель, взятую игроком в лок. */
  setLockedTarget(target: EnemyRef | null): void {
    this.targeting.setLocked(target);
  }

  /** Сообщить, что игрок держит альтернативный огонь. */
  setManualAltFiring(altFiring: boolean): void {
    this.targeting.setManualAltFiring(altFiring);
  }

  /** Текущий угол прицеливания (null — прицел не задан). */
  getAimAngle(): number | null {
    return this.targeting.angle;
  }

  /** Собрать контекст для оружия из живых данных мира. */
  private buildContext(): WeaponContext {
    const aim: AimState = {
      angle: this.targeting.angle,
      firing: this.targeting.firing,
      altFiring: this.targeting.altFiring,
      target: this.targeting.currentTarget,
      locked: this.targeting.lockedTarget,
      anchor: this.targeting.currentAnchor,
      hitChance: this.hitChance,
    };
    const bonuses = this.world.getBonuses();
    const world = this.world;

    return {
      player: this.world.getPlayer(),
      bonuses: {
        ...bonuses,
        rateMult: bonuses.rateMult * this.fireRateMult,
      },
      aim,
      enemies: this.world.getEnemies(),
      anchors: this.world.getAnchors?.() ?? [],
      // Лениво: вражеские снаряды нужны только поглощающему оружию.
      get enemyBullets() {
        return world.getEnemyBullets?.() ?? [];
      },
      removeEnemyBullet: (bullet) => world.removeEnemyBullet?.(bullet),
      damageAnchor: (anchorId, dmg) => world.damageAnchor?.(anchorId, dmg),
      addBullet: (bullet) => this.world.addBullet(bullet),
      drones: this.world.getDrones(),
      addAllyDrone: (drone) => this.world.addAllyDrone(drone),
      beams: this.world.getBeams?.() ?? [],
      addBeam: (beam) => this.world.addBeam?.(beam),
      onFired: (id) => this.onWeaponFired(id),
      damageEnemy: (enemy, dmg) => this.world.damageEnemy(enemy, dmg),
      rng: this.rng,
      rngFx: this.rngFx,
    };
  }
}
