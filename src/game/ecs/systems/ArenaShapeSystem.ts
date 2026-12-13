/**
 * ArenaShapeSystem — телесные правила модификаторов арены.
 *
 * Модификаторы меняют не только рисунок: «Кольцо» закрывает центр арены, а
 * «Порталы» переносят тела с одного края на другой. Обе механики работают с
 * позициями, поэтому живут в ECS-системе после физики (Phase.ZonePull):
 * скорость меняется в конце кадра, позиция — тоже, без двойного шага.
 *
 * Радиус и форма арены приходят из `ZoneData`; порталы — отдельный объект,
 * который оркестратор волны держит только на своей волне.
 */

import { Aspect } from "@trixt0r/ecs";
import { PhasedSystem, Phase } from "../SystemSchedule";
import { EnemyComponent } from "../components/EnemyComponent";
import { PositionComponent } from "../components/PositionComponent";
import { VelocityComponent } from "../components/VelocityComponent";
import type { EcsEngine } from "../EcsEngine";
import type { PlayerRef } from "..";
import {
  arenaInnerRadius,
  arenaMetric,
  circleShape,
  portalExit,
  type ArenaPortals,
} from "../../waves/ArenaShape";
import type { ZoneData } from "../../core/ZoneTypes";

/** Источник живой связки компонентов игрока. */
export type ArenaPlayerSource = () => PlayerRef | null;

export class ArenaShapeSystem extends PhasedSystem {
  private aspect: Aspect | null = null;

  constructor(
    private readonly ecs: EcsEngine,
    private readonly getPlayer: ArenaPlayerSource,
    private readonly getZone: () => ZoneData,
    private readonly getPortals: () => ArenaPortals | null,
  ) {
    super(Phase.ZonePull);
  }

  process(_dt: number): void {
    const zone = this.getZone();
    if (!zone.active || zone.radius <= 0) return;

    const portals = this.getPortals();
    this.applyPlayer(zone, portals);
    if (portals) this.applyEnemyPortals(portals);
  }

  /** Кольцо выталкивает корабль из центра, порталы переносят его. */
  private applyPlayer(zone: ZoneData, portals: ArenaPortals | null): void {
    const player = this.getPlayer();
    if (!player) return;
    const { position, velocity } = player;

    const shape = zone.shape ?? circleShape();
    const inner = arenaInnerRadius(shape, zone.radius);
    if (inner > 0) {
      const dx = position.x - zone.x;
      const dy = position.y - zone.y;
      const dist = Math.hypot(dx, dy);
      const minDist = inner + (player.radius?.r ?? 0);
      if (dist < minDist) {
        // Направление радиальное: кольцо круглое, точной обратной проекции
        // достаточно. В самом центре берём фиксированное направление.
        const len = dist > 0.001 ? dist : 0;
        const nx = len > 0 ? dx / len : 1;
        const ny = len > 0 ? dy / len : 0;
        position.x = zone.x + nx * minDist;
        position.y = zone.y + ny * minDist;
        const radial = velocity.vx * nx + velocity.vy * ny;
        if (radial < 0) {
          velocity.vx -= radial * nx;
          velocity.vy -= radial * ny;
        }
      }
    }

    if (!portals) return;
    const exit = portalExit(portals, position.x, position.y);
    if (!exit) return;
    position.x = exit.x;
    position.y = exit.y;
    velocity.vx = 0;
    velocity.vy = 0;
  }

  /** Порталы переносят врагов: они тоже часть арены, а не только игрок. */
  private applyEnemyPortals(portals: ArenaPortals): void {
    if (!this.aspect) this.aspect = Aspect.for(this.ecs.engine).all(EnemyComponent);
    for (const entity of [...this.aspect.entities]) {
      const marker = entity.components.get(EnemyComponent);
      if (!marker || marker.dead) continue;
      const position = entity.components.get(PositionComponent);
      const velocity = entity.components.get(VelocityComponent);
      if (!position || !velocity) continue;
      const exit = portalExit(portals, position.x, position.y);
      if (!exit) continue;
      position.x = exit.x;
      position.y = exit.y;
      velocity.vx = 0;
      velocity.vy = 0;
    }
  }
}
