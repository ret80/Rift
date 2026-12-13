/**
 * SpawnSystem — спавн врагов через разломы.
 *
 * Собственное состояние системы — только счётчики волны. Правила состава
 * волны, геометрия разломов и тосты новых видов вынесены в `waves/`:
 *   • WaveComposition  — сколько и каких врагов;
 *   • RiftPlacement    — где размещать разломы;
 *   • WaveAnnouncements — когда показывать тост о новом виде.
 */

import { PhasedSystem, Phase } from "../SystemSchedule";
import { EnemyKind, isBossWave } from "../../balance";
import type { WaveCompositionOverride } from "../../balance/waves";
import type { RandomSource } from "../../math";
import type { RiftField } from "../../rifts";
import {
  WAVE_RIFT_THRESHOLD,
  buildWaveQueue,
  killThreshold,
  reinforcementCount,
  isPincerWave,
  riftCountFor,
  startSpawnCount,
  waveTotal,
  zoneRadius,
} from "../../waves/WaveComposition";
import { MIN_RIFT_DIST, placePincerPoints, placeRiftPoints } from "../../waves/RiftPlacement";
import type { ArenaShape } from "../../waves/ArenaShape";
import { WaveAnnouncements } from "../../waves/WaveAnnouncements";

/** Dependencies injected to avoid tight coupling with Game. */
export interface SpawnDependencies {
  countdownSystem: { isCountdownActive?(): boolean };
  zoneState: {
    radius: number;
    active: boolean;
    x: number;
    y: number;
    targetRadius?: number;
    shape?: ArenaShape;
  } | null;
  riftField: RiftField;
  hooks: { onToast?(data: { text: string; color?: string }): void };
  wave: number;
  killedWave: number;
  playerX: number;
  playerY: number;
  /** Скорость игрока: задаёт направление обхода для клещей. */
  playerVx?: number;
  playerVy?: number;
  /** Интервал волн босса: 10 — базовый, 5 — модификатор Асценсии. */
  bossInterval?: number;
  /** Асценсия «Клещи»: каждое второе подкрепление — пара впереди игрока. */
  pincer?: boolean;
}

/** Источник зависимостей спавна (из GameContext) для engine.run(dt). */
export type SpawnDepsSource = () => SpawnDependencies;

export class SpawnSystem extends PhasedSystem {
  private riftField: RiftField;
  private getDeps: SpawnDepsSource;
  private readonly announcements = new WaveAnnouncements();
  private readonly random: RandomSource;
  private enabledEnemies: EnemyKind[] | null = null;
  /** Тестовая волна: точный состав вместо случайных весов. */
  private composition: WaveCompositionOverride | null = null;
  /** Остаток тестового состава, который ещё не разошёлся по разломам. */
  private compositionLeft: EnemyKind[] = [];

  /** Общее количество врагов на текущей волне */
  private total = 0;
  /** Сколько врагов уже заспавнено (передано в разломы) */
  private spawned = 0;
  /** Сколько врагов убито на текущей волне */
  private killed = 0;
  /** Следующий порог убитых для создания нового разлома */
  private nextThreshold = 0;
  /** Сколько врагов было убито при последнем созданном разломе */
  private lastTriggeredKills = 0;
  /** Количество стартовых разломов для текущей волны */
  private startRifts = 0;
  /** Сколько подкреплений уже открыто на текущей волне (для чётности клещей) */
  private reinforcements = 0;

  get allocated(): number {
    return this.spawned;
  }

  constructor(config: {
    riftField: RiftField;
    getDeps: SpawnDepsSource;
    /** Seeded поток спавна; глобальная случайность недопустима. */
    random: RandomSource;
  }) {
    super(Phase.Spawn);
    this.riftField = config.riftField;
    this.getDeps = config.getDeps;
    this.random = config.random;
  }

  /** Тик спавна внутри engine.run(dt). */
  process(_dt: number): void {
    this.update(this.getDeps());
  }

  /**
   * Set which enemy kinds are allowed to spawn.
   * Null means all enemies enabled (default).
   */
  setEnabledEnemies(enemies: EnemyKind[] | null): void {
    this.enabledEnemies = enemies;
  }

  /**
   * Можно ли спавнить этот вид.
   *
   * Пустой список и `null` означают «все виды разрешены» — так же, как их
   * понимает выбор весов в `buildWaveQueue`.
   */
  isEnemyEnabled(kind: EnemyKind): boolean {
    const list = this.enabledEnemies;
    if (!list || list.length === 0) return true;
    return list.includes(kind);
  }

  /**
   * Задать точный состав волны (тестовый режим, `?test=...`).
   * Состав действует на каждую волну, пока не будет сброшен.
   */
  setWaveComposition(composition: WaveCompositionOverride | null): void {
    this.composition = composition;
    this.reset();
  }

  /** Сумма тестового состава или null в обычной волне. */
  get compositionTotal(): number | null {
    if (!this.composition) return null;
    let total = 0;
    for (const kind of Object.keys(this.composition) as EnemyKind[]) {
      total += Math.max(0, Math.floor(this.composition[kind] ?? 0));
    }
    return total;
  }

  /**
   * Clear announced classes.
   */
  clearAnnounced(): void {
    this.announcements.clear();
  }

  /**
   * Сброс состояния для новой волны.
   * Сбрасывает все счётчики, чтобы initWave() вызвался при следующем update().
   */
  reset(): void {
    this.total = 0;
    this.spawned = 0;
    this.killed = 0;
    this.nextThreshold = 0;
    this.lastTriggeredKills = 0;
    this.startRifts = 0;
    this.reinforcements = 0;
    this.compositionLeft = [];
  }

  update(deps: SpawnDependencies): void {
    const { countdownSystem, zoneState, hooks } = deps;

    const inCountdown = countdownSystem?.isCountdownActive?.();
    const zoneOn = zoneState?.active ?? false;

    if (inCountdown || !zoneOn) {
      return;
    }

    const killedWave = deps.killedWave;

    // Инициализация волны: ждём пока зона расширится достаточно
    if (this.total <= 0) {
      const zoneR = zoneState?.radius ?? 0;
      const zoneTarget = zoneState?.targetRadius ?? 0;
      if (zoneTarget > 0 && zoneR < zoneTarget * WAVE_RIFT_THRESHOLD) return;
      this.initWave(deps);
      // Анонсируем типы врагов из стартовых разломов
      this.announce(deps, hooks);
      return;
    }

    // Обновляем счётчик убитых
    this.killed = killedWave;

    // Проверяем, нужно ли создать подкрепление
    this.trySpawnReinforcements(killedWave, deps);

    // Анонсируем новые типы врагов
    this.announce(deps, hooks);
  }

  /**
   * Инициализация волны: создаёт стартовые разломы с 30% врагов.
   * Все стартовые разломы размещаются разом, разведённые друг от друга.
   */
  private initWave(deps: SpawnDependencies): void {
    const override = this.composition ? this.expandComposition(this.composition) : null;
    // Босс — отдельная цель события: он входит в total, но не в случайный
    // состав и не размазывается по подкреплениям. Отладочный список врагов
    // босса отменяет: если в тесте оставлены только дроны, волна 10 не должна
    // приносить Стража.
    const bossWave =
      isBossWave(deps.wave, deps.bossInterval) && this.isEnemyEnabled(EnemyKind.Boss);
    this.total = override
      ? override.length + (bossWave ? 1 : 0)
      : waveTotal(deps.wave, deps.bossInterval);
    const normalTotal = this.total - (bossWave ? 1 : 0);
    this.spawned = 0;
    this.killed = 0;
    this.nextThreshold = killThreshold(this.total);
    this.lastTriggeredKills = 0;
    this.reinforcements = 0;
    this.startRifts = isPincerWave(deps.wave) ? 2 : riftCountFor(deps.wave, this.random);

    const zone = deps.zoneState;
    const zoneX = zone?.x ?? 0;
    const zoneY = zone?.y ?? 0;
    const zoneR = zone?.radius ?? zoneRadius(deps.wave);

    // Размещаем все стартовые точки разом (разводим друг от друга).
    // На волне босса добавляем отдельный разлом, чтобы событие читалось.
    const points = placeRiftPoints(
      this.startRifts + (bossWave ? 1 : 0),
      zoneX,
      zoneY,
      zoneR,
      deps.playerX,
      deps.playerY,
      this.existingRiftPoints(),
      MIN_RIFT_DIST,
      zone?.shape,
    );

    let pointOffset = 0;
    if (bossWave) {
      this.spawnRiftAt(deps, [EnemyKind.Boss], points[0]!);
      this.spawned++;
      pointOffset = 1;
    }

    const startCount = startSpawnCount(normalTotal);
    const perRift = Math.floor(startCount / this.startRifts);
    const remainder = startCount % this.startRifts;

    this.compositionLeft = override ? override.slice(startCount) : [];

    for (let i = 0; i < this.startRifts; i++) {
      const count = perRift + (i < remainder ? 1 : 0);
      const queue = override
        ? override.splice(0, count)
        : buildWaveQueue(count, deps.wave, this.enabledEnemies, this.random);
      this.spawnRiftAt(deps, queue, points[pointOffset + i]!);
      this.spawned += count;
    }
  }

  /**
   * Проверка необходимости создания подкрепления.
   *
   * Обычно разлом открывается с дальней от игрока стороны. При Асценсии
   * «Клещи» каждое второе подкрепление приходит парой с двух сторон — на
   * дуге впереди игрока по направлению обхода (GDD §13.3).
   */
  private trySpawnReinforcements(killed: number, deps: SpawnDependencies): void {
    if (this.total <= 0) return;
    if (killed < this.nextThreshold) return;
    if (killed <= this.lastTriggeredKills) return;
    if (this.spawned >= this.total) return;

    const requested = reinforcementCount(this.total, this.spawned);
    const count = this.composition
      ? Math.min(requested, this.compositionLeft.length)
      : requested;
    if (count <= 0) return;

    const zone = deps.zoneState;
    const zoneX = zone?.x ?? 0;
    const zoneY = zone?.y ?? 0;
    const zoneR = zone?.radius ?? zoneRadius(deps.wave);

    const queue = this.composition
      ? this.compositionLeft.splice(0, count)
      : buildWaveQueue(count, deps.wave, this.enabledEnemies, this.random);

    // Клещи: пара точек впереди по курсу, очередь делится между разломами —
    // состав волны остаётся неизменным.
    const pincerPair = deps.pincer === true && this.reinforcements % 2 === 1;
    const pincerPoints = pincerPair
      ? placePincerPoints(
          Math.min(2, queue.length),
          zoneX,
          zoneY,
          zoneR,
          deps.playerX,
          deps.playerY,
          deps.playerVx ?? 0,
          deps.playerVy ?? 0,
          zone?.shape,
        )
      : null;

    if (pincerPoints) {
      const split = Math.ceil(queue.length / pincerPoints.length);
      for (let i = 0; i < pincerPoints.length; i++) {
        const part = queue.slice(i * split, (i + 1) * split);
        if (part.length > 0) this.spawnRiftAt(deps, part, pincerPoints[i]!);
      }
    } else {
      // Точка подкрепления разводится от существующих разломов и игрока
      const points = placeRiftPoints(
        1,
        zoneX,
        zoneY,
        zoneR,
        deps.playerX,
        deps.playerY,
        this.existingRiftPoints(),
        MIN_RIFT_DIST,
        zone?.shape,
      );
      this.spawnRiftAt(deps, queue, points[0]);
    }
    this.reinforcements++;
    this.spawned += count;

    this.lastTriggeredKills = killed;
    this.nextThreshold = killed + killThreshold(this.total);
  }

  /** Развернуть состав в массив видов и перемешать порядок выхода. */
  private expandComposition(composition: WaveCompositionOverride): EnemyKind[] {
    const queue: EnemyKind[] = [];
    for (const kind of Object.keys(composition) as EnemyKind[]) {
      const count = Math.max(0, Math.floor(composition[kind] ?? 0));
      for (let i = 0; i < count; i++) queue.push(kind);
    }
    for (let i = queue.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [queue[i], queue[j]] = [queue[j], queue[i]];
    }
    return queue;
  }

  /** Координаты уже активных разломов. */
  private existingRiftPoints(): Array<{ x: number; y: number }> {
    return this.riftField.riftList.map((r) => ({ x: r.x, y: r.y }));
  }

  /** Показать тосты для новых видов врагов из очередей разломов. */
  private announce(deps: SpawnDependencies, hooks: SpawnDependencies["hooks"]): void {
    const queue = this.riftField.riftList.flatMap((r) => r.queue);
    this.announcements.announce(queue, hooks, deps.wave);
  }

  /**
   * Создаёт разлом с указанной очередью врагов в готовой точке.
   */
  private spawnRiftAt(
    deps: SpawnDependencies,
    queue: EnemyKind[],
    point: { x: number; y: number },
  ): void {
    const size = 80 + this.random() * 40;
    deps.riftField.spawn(point.x, point.y, queue, 0, size);
  }
}
