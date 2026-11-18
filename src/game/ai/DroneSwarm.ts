/**
 * DroneSwarm — координатор стайного поведения дронов.
 *
 * Дроны летают группами по кольцу внутри зоны: одна группа по часовой,
 * другая против. Группа сама решает, когда отпустить 1–2 дронов на атаку;
 * после промаха дрон возвращается в ближайшую группу.
 *
 * Координатор хранит только групповое состояние и маркеры намерений в
 * EnemyComponent. Движение выполняет DroneStrategy, поэтому физика, avoidance
 * и интегрирование позиции остаются в общем конвейере EnemySystem.
 */

import { EnemyKind } from "../balance";
import { mpsToPx } from "../balance/units";
import type { EnemyRef } from "../ecs";
import type { GameContext } from "./GameContext";

/** Максимум дронов в одной группе. */
const MAX_GROUP_SIZE = 20;
/** Максимум групп: 100 дронов → 6 групп. */
const MAX_GROUPS = 6;
/** Зазор между корпусами соседей в строю, px. */
const SLOT_GAP = 10;
/**
 * Кольца патруля: группы расходятся по разным радиусам от центра зоны.
 * Внутреннее кольцо — около 0.5R, внешнее — около 0.8R. Так рой покрывает
 * площадь, а не летит одной каруселью на одной высоте.
 */
const PATROL_RADIUS_BASE_R = 0.45;
const PATROL_RADIUS_OUTER_R = 0.84;
const PATROL_RADIUS_MIN = 170;
const PATROL_RADIUS_MAX = 500;
/**
 * Угловая скорость патруля, рад/с.
 *
 * Дрон в строю держится скорости кольца, поэтому именно она задаёт
 * видимую скорость патруля. 0.55 (было 0.4) — карусель не плетётся вдвое
 * медленнее игрока и читается как угроза, а не как «медленное вращение».
 * На внешнем кольце и полном строе скорость кольца почти равна пределу
 * скорости игрока.
 */
const PATROL_OMEGA = 0.55;
/**
 * Прибавка к скорости кольца за каждого участника группы.
 * Чем плотнее строй, тем быстрее он кружит: масса роя читается по движению.
 * 0.09 (было 0.05) — рост группы чувствуется с первых же дронов, а потолок
 * достигается уже на 16 участниках, а не практически никогда.
 */
const GROUP_SPEED_PER_MEMBER = 0.09;
/** Нижняя граница множителя: одиночка не должен еле плестись. */
const GROUP_SPEED_MIN = 0.8;
/** Верхняя граница множителя: строй не разгоняется до нечитаемого вихря. */
const GROUP_SPEED_MAX = 2.2;
/**
 * Скорость кольца в момент, когда группа только вышла на патруль.
 * Свежий рой заходит медленно и разгоняется на глазах: по скорости кольца
 * игрок читает, сколько времени группа уже кружит.
 */
const PATROL_START_SPEED_MULT = 0.55;
/** За сколько секунд патруля группа выходит на полную скорость. */
const PATROL_RAMP_TIME = 8;
/** Дальность отделения: не меньше 220 px и не меньше 0.35R. */
const DETACH_MIN_RANGE = 220;
const DETACH_RANGE_R = 0.35;
/** Время атаки отделившегося дрона до возврата, секунды. */
const DETACH_TIME = 1.6;
/** Дальше этого от игрока дрон прекращает погоню, px. */
const DETACH_LEASH = 520;
/** Пауза группы между отделениями, секунды. */
const DETACH_COOLDOWN_MIN = 4;
const DETACH_COOLDOWN_MAX = 6;

/** Порог скорости игрока (м/с): ниже — считается неподвижным. */
const DRONE_STATIONARY_SPEED_THRESHOLD = mpsToPx(80);
/** Сколько секунд игрок должен стоять, чтобы рой сорвался. */
const DRONE_MASS_ATTACK_DELAY = 1.5;
/** Минимум дронов в строю для массового срыва. */
const DRONE_MASS_ATTACK_MIN_COUNT = 5;
/** Перезарядка массового срыва, секунды. */
const DRONE_MASS_ATTACK_COOLDOWN = 6;

interface DroneGroup {
  id: number;
  /** +1 — по часовой, −1 — против. */
  dir: 1 | -1;
  /** Номер концентрического кольца; задаёт высоту/радиус группы. */
  ringIndex: number;
  /** Текущий угол якоря группы, радианы. */
  phase: number;
  /** Живые участники (объектная идентичность стабильна). */
  members: Set<EnemyRef>;
  /** Занятые слоты строя. */
  slots: Set<number>;
  /** Секунды до следующего отделения. */
  cooldown: number;
  /** Текущая угловая скорость кольца, рад/с: зависит от числа участников. */
  omega: number;
  /** Сколько секунд группа уже патрулирует: задаёт разгон. */
  age: number;
}

export interface SwarmTarget {
  x: number;
  y: number;
  /** Желаемая скорость вдоль кольца. */
  vx: number;
  vy: number;
  /** Множитель крейсерской скорости под скорость кольца группы. */
  speedMult: number;
}

export class DroneSwarm {
  private groups = new Map<number, DroneGroup>();
  private nextId = 0;
  /** Сколько секунд игрок стоит на месте. */
  private stationaryTimer = 0;
  /** Перезарядка массового срыва роя. */
  private massAttackCooldown = 0;

  /** Полный сброс (новый забег). */
  clear(): void {
    this.groups.clear();
    this.nextId = 0;
    this.stationaryTimer = 0;
    this.massAttackCooldown = 0;
  }

  /** Обновить группы перед AI-проходом. */
  update(enemies: EnemyRef[], context: GameContext, dt: number): void {
    const drones: EnemyRef[] = [];
    for (const e of enemies) {
      if (
        e.marker.dead ||
        e.marker.kind !== EnemyKind.Drone ||
        e.marker.droneState === "orbiting"
      ) {
        continue;
      }
      drones.push(e);
    }

    // Отслеживание неподвижности игрока для массового срыва роя.
    const playerSpeed = Math.hypot(context.playerVx, context.playerVy);
    if (playerSpeed < DRONE_STATIONARY_SPEED_THRESHOLD) {
      this.stationaryTimer += dt;
    } else {
      this.stationaryTimer = 0;
    }
    this.massAttackCooldown = Math.max(0, this.massAttackCooldown - dt);

    this.dropMembers();
    if (drones.length === 0) return;

    this.ensureGroups(drones.length);
    this.assignMembers(drones);
    this.updateGroups(dt);
    // Массовый срыв, если игрок стоит и набралось достаточно дронов.
    this.tryMassAttack(drones);
    this.detachAttackers(drones, context);
    this.updateAttackers(drones, context, dt);
  }

  /**
   * Точка строя для дрона. false — дрон не в группе (нужен fallback).
   */
  formationTarget(enemy: EnemyRef, context: GameContext, out: SwarmTarget): boolean {
    const marker = enemy.marker;
    const group = this.groups.get(marker.swarmGroupId);
    if (!group) return false;

    const radius = this.patrolRadius(group, context);
    const count = Math.max(1, group.members.size);
    const center = (count - 1) / 2;
    // Шаг считаем по дуге: соседние корпуса не должны попадать в зону
    // avoidance даже на минимальном радиусе патруля.
    const slotArc = enemy.radius.r * 2 + SLOT_GAP;
    const slotOffset = (marker.swarmSlot - center) * (slotArc / radius);
    const angle = group.phase + group.dir * slotOffset;
    // Группы держат строго своё кольцо; соседние слоты разводит дуга.
    const radial = radius;

    out.x = context.zoneX + Math.cos(angle) * radial;
    out.y = context.zoneY + Math.sin(angle) * radial;
    // Скорость вдоль кольца: дрон не догоняет слот на полном ходу и не
    // проскакивает его, из-за чего рой раньше дёргался на месте.
    const tangentSpeed = group.omega * radial;
    out.vx = -Math.sin(angle) * group.dir * tangentSpeed;
    out.vy = Math.cos(angle) * group.dir * tangentSpeed;
    out.speedMult = this.speedMultFor(count, group.age);
    return true;
  }

  /** Направление группы (для отладки/визуала). */
  directionOf(groupId: number): 1 | -1 | 0 {
    return this.groups.get(groupId)?.dir ?? 0;
  }

  /** Число живых групп. */
  get groupCount(): number {
    return this.groups.size;
  }

  /** Направления групп для debug-оверлея: `0:CW 1:CCW`. */
  get directions(): string {
    return Array.from(this.groups.values())
      .map((group) => `${group.id}:${group.dir > 0 ? "CW" : "CCW"}`)
      .join(" ");
  }

  /** Сколько дронов сейчас в атаке. */
  detachedCount(enemies: EnemyRef[]): number {
    let n = 0;
    for (const e of enemies) {
      if (e.marker.kind === EnemyKind.Drone && e.marker.swarmState === "detached") n++;
    }
    return n;
  }

  // ============================== internal ==============================

  /**
   * Радиус кольца группы. Кольца равномерно распределены между внутренним
   * и внешним пределом зоны; при изменении числа групп они плавно
   * перестраиваются, а не слипаются в одно кольцо.
   */
  private patrolRadius(group: DroneGroup, context: GameContext): number {
    const base = Math.max(
      PATROL_RADIUS_MIN,
      Math.min(PATROL_RADIUS_MAX, context.zoneRadius * PATROL_RADIUS_BASE_R),
    );
    const outer = Math.max(
      base,
      Math.min(PATROL_RADIUS_MAX, context.zoneRadius * PATROL_RADIUS_OUTER_R),
    );
    const count = Math.max(1, this.groups.size);
    const t = count <= 1 ? 0 : group.ringIndex / (count - 1);
    return base + (outer - base) * Math.max(0, Math.min(1, t));
  }

  private ensureGroups(count: number): void {
    // Группы набиваются до MAX_GROUP_SIZE, прежде чем заводить новую: иначе
    // рост роя разбивал его на мелкие группы и скорость не росла.
    const desired = Math.max(2, Math.min(MAX_GROUPS, Math.ceil(count / MAX_GROUP_SIZE)));
    while (this.groups.size < desired) {
      this.createGroup();
    }
    // Лишние пустые группы убираем, но минимум две оставляем.
    if (this.groups.size > desired) {
      for (const [id, group] of this.groups) {
        if (this.groups.size <= desired) break;
        if (group.members.size === 0) this.groups.delete(id);
      }
    }
  }

  private createGroup(): DroneGroup {
    // Свободное кольцо: после потерь группы не должны делить один радиус.
    const usedRings = new Set(
      Array.from(this.groups.values()).map((group) => group.ringIndex),
    );
    let ringIndex = 0;
    while (usedRings.has(ringIndex)) ringIndex++;

    const group: DroneGroup = {
      id: this.nextId++,
      dir: ringIndex % 2 === 0 ? 1 : -1,
      ringIndex,
      // Соседние группы стартуют с противоположных сторон кольца.
      phase: ringIndex * Math.PI,
      members: new Set(),
      slots: new Set(),
      cooldown: 0,
      omega: PATROL_OMEGA * GROUP_SPEED_MIN * PATROL_START_SPEED_MULT,
      age: 0,
    };
    this.groups.set(group.id, group);
    return group;
  }

  private dropMembers(): void {
    for (const [id, group] of this.groups) {
      let removed = false;
      for (const member of Array.from(group.members)) {
        if (member.marker.dead || member.marker.swarmGroupId !== id) {
          group.members.delete(member);
          removed = true;
        }
      }
      if (removed) this.compactSlots(group);
      if (group.members.size === 0 && this.groups.size > 2) {
        this.groups.delete(id);
      }
    }
  }

  /** После потерь слоты сжимаются: строй не растягивается дырами. */
  private compactSlots(group: DroneGroup): void {
    group.slots.clear();
    let slot = 0;
    for (const member of group.members) {
      member.marker.swarmSlot = slot;
      group.slots.add(slot);
      slot++;
    }
  }

  private assignMembers(drones: EnemyRef[]): void {
    for (const drone of drones) {
      const current = this.groups.get(drone.marker.swarmGroupId);
      if (current && current.members.has(drone)) continue;

      let target: DroneGroup | null = null;
      for (const group of this.groups.values()) {
        if (group.members.size >= MAX_GROUP_SIZE) continue;
        if (!target || group.members.size < target.members.size) target = group;
      }
      if (!target) target = this.createGroup();

      target.members.add(drone);
      const slot = this.firstFreeSlot(target);
      target.slots.add(slot);
      drone.marker.swarmGroupId = target.id;
      drone.marker.swarmSlot = slot;
      if (drone.marker.swarmState !== "returning") {
        drone.marker.swarmState = "formation";
      }
    }
  }

  private firstFreeSlot(group: DroneGroup): number {
    let slot = 0;
    while (group.slots.has(slot)) slot++;
    return slot;
  }

  private updateGroups(dt: number): void {
    for (const group of this.groups.values()) {
      group.age += dt;
      group.omega = PATROL_OMEGA * this.speedMultFor(group.members.size, group.age);
      group.phase += group.dir * group.omega * dt;
      group.cooldown = Math.max(0, group.cooldown - dt);
    }
  }

  /**
   * Множитель скорости кольца.
   *
   * Линейный рост по числу участников с потолком (большой рой быстрее, но не
   * бесконечно) и разгон по возрасту группы: только что собранная группа
   * идёт на PATROL_START_SPEED_MULT и за PATROL_RAMP_TIME выходит на полную.
   */
  private speedMultFor(memberCount: number, age: number): number {
    const raw = GROUP_SPEED_MIN + GROUP_SPEED_PER_MEMBER * memberCount;
    const size = Math.max(GROUP_SPEED_MIN, Math.min(GROUP_SPEED_MAX, raw));
    const ramp = Math.min(1, age / PATROL_RAMP_TIME);
    return size * (PATROL_START_SPEED_MULT + (1 - PATROL_START_SPEED_MULT) * ramp);
  }

  /**
   * Массовый срыв роя: если игрок неподвижен достаточно долго и в строю
   * набралось достаточно дронов, все они одновременно срываются в атаку.
   */
  private tryMassAttack(drones: EnemyRef[]): void {
    if (this.massAttackCooldown > 0) return;
    if (this.stationaryTimer < DRONE_MASS_ATTACK_DELAY) return;
    const ready = drones.filter(
      (d) => !d.marker.dead && d.marker.swarmState === "formation",
    );
    if (ready.length < DRONE_MASS_ATTACK_MIN_COUNT) return;

    let detached = 0;
    for (const drone of ready) {
      drone.marker.swarmState = "detached";
      drone.marker.detachT = DETACH_TIME;
      detached++;
    }
    if (detached > 0) {
      this.massAttackCooldown = DRONE_MASS_ATTACK_COOLDOWN;
      this.stationaryTimer = 0;
    }
  }

  private detachAttackers(drones: EnemyRef[], context: GameContext): void {
    const range = Math.max(DETACH_MIN_RANGE, context.zoneRadius * DETACH_RANGE_R);

    for (const group of this.groups.values()) {
      if (group.cooldown > 0) continue;
      const radius = this.patrolRadius(group, context);
      const anchorX = context.zoneX + Math.cos(group.phase) * radius;
      const anchorY = context.zoneY + Math.sin(group.phase) * radius;
      if (Math.hypot(anchorX - context.playerX, anchorY - context.playerY) > range) continue;

      const ready = Array.from(group.members).filter(
        (m) =>
          !m.marker.dead &&
          m.marker.swarmState === "formation" &&
          // Отделяются только дроны с жетоном атаки (см. ThreatDirector):
          // одновременно на игрока идёт ограниченное число целей.
          m.marker.attackAllowed,
      );
      if (ready.length < 4) continue;

      ready.sort(
        (a, b) =>
          Math.hypot(a.position.x - context.playerX, a.position.y - context.playerY) -
          Math.hypot(b.position.x - context.playerX, b.position.y - context.playerY),
      );
      const count = context.rng.next() < 0.3 ? 2 : 1;
      for (let i = 0; i < count && i < ready.length; i++) {
        const drone = ready[i];
        drone.marker.swarmState = "detached";
        drone.marker.detachT = DETACH_TIME;
      }
      group.cooldown = context.rng.range(DETACH_COOLDOWN_MIN, DETACH_COOLDOWN_MAX);
    }
  }

  private updateAttackers(drones: EnemyRef[], context: GameContext, dt: number): void {
    for (const drone of drones) {
      const marker = drone.marker;
      if (marker.swarmState === "formation") continue;

      if (marker.swarmState === "detached") {
        marker.detachT -= dt;
        const dx = context.playerX - drone.position.x;
        const dy = context.playerY - drone.position.y;
        const dist = Math.hypot(dx, dy) || 1;
        const closing = dx * drone.velocity.vx + dy * drone.velocity.vy;
        const missed = closing < 0 && dist > 80;
        if (marker.detachT <= 0 || dist > DETACH_LEASH || missed) {
          this.returnToGroup(drone, context);
        }
        continue;
      }

      if (marker.swarmState === "returning") {
        const target = { x: 0, y: 0, vx: 0, vy: 0, speedMult: 1 };
        if (this.formationTarget(drone, context, target)) {
          const dist = Math.hypot(target.x - drone.position.x, target.y - drone.position.y);
          if (dist < 40) marker.swarmState = "formation";
        }
      }
    }
  }

  private returnToGroup(drone: EnemyRef, context: GameContext): void {
    let best: DroneGroup | null = null;
    let bestDist = Infinity;
    for (const group of this.groups.values()) {
      if (group.members.size >= MAX_GROUP_SIZE) continue;
      // Близость считаем по якорю группы, а не по случайному первому
      // участнику: иначе дрон может уйти в дальнюю группу.
      const radius = this.patrolRadius(group, context);
      const anchorX = context.zoneX + Math.cos(group.phase) * radius;
      const anchorY = context.zoneY + Math.sin(group.phase) * radius;
      const d = Math.hypot(drone.position.x - anchorX, drone.position.y - anchorY);
      if (d < bestDist) {
        bestDist = d;
        best = group;
      }
    }
    if (!best) best = this.groups.values().next().value ?? this.createGroup();

    if (!best.members.has(drone)) {
      // Убираем из прежней группы, если уходим в другую.
      const previous = this.groups.get(drone.marker.swarmGroupId);
      if (previous && previous !== best) {
        previous.members.delete(drone);
        this.compactSlots(previous);
      }
      best.members.add(drone);
      const slot = this.firstFreeSlot(best);
      best.slots.add(slot);
      drone.marker.swarmGroupId = best.id;
      drone.marker.swarmSlot = slot;
    }
    drone.marker.swarmState = "returning";
  }
}
