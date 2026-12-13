/**
 * UnlockSystem — какие оружие и дроны открыты достижениями.
 *
 * Состояния не хранятся отдельно: список выводится из карьерной статистики
 * и лучшей волны. Поэтому достижение нельзя потерять или получить дважды,
 * а сброс прогресса честно закрывает награды.
 *
 * Прогресс можно обновлять по ходу забега (`refresh`): достижение «дойти до
 * N-й волны» срабатывает сразу, как только волна началась, а не после смерти.
 */

import type { PersistencePort } from "../core/PersistencePort";
import type { DroneId } from "../drones/Drone";
import { loadBestWave } from "../upgrades";
import {
  ACHIEVEMENTS,
  achievementMet,
  type Achievement,
  type AchievementProgress,
} from "./achievements";
import { loadCareerStats } from "./PlayerStats";

/** Оружие и дрон, доступные без достижений. Награды за них не бывает. */
const BASE_WEAPONS = new Set(["cannon", "laser"]);
const BASE_DRONE: DroneId = "scout";

/** Привести прогресс к целым неотрицательным числам. */
function normalizeProgress(progress: AchievementProgress): AchievementProgress {
  return {
    bestWave: Math.max(1, Math.floor(progress.bestWave)),
    kills: Math.max(0, Math.floor(progress.kills)),
    bossKills: Math.max(0, Math.floor(progress.bossKills)),
  };
}

export class UnlockSystem {
  private progress: AchievementProgress;
  /** Уже выполненные достижения: по ним ищутся новые награды. */
  private readonly met = new Set<string>();

  constructor(progress: AchievementProgress) {
    this.progress = normalizeProgress(progress);
    for (const achievement of ACHIEVEMENTS) {
      if (this.isMet(achievement)) this.met.add(achievement.id);
    }
  }

  /** Собрать прогресс из хранилища: карьера + рекорд волны. */
  static load(storage: PersistencePort): UnlockSystem {
    const stats = loadCareerStats(storage);
    return new UnlockSystem({
      bestWave: Math.max(stats.bestWave, loadBestWave(storage)),
      kills: stats.kills,
      bossKills: stats.bossKills,
    });
  }

  /** Текущий прогресс карьеры (база для расчёта по ходу забега). */
  get progressSnapshot(): AchievementProgress {
    return { ...this.progress };
  }

  /** Выполнено ли достижение. */
  isMet(achievement: Achievement): boolean {
    return achievementMet(achievement, this.progress);
  }

  /**
   * Обновить прогресс и вернуть достижения, выполненные впервые.
   *
   * Используется и при загрузке, и в бою: мир добавляет к карьере текущие
   * убийства и волну и получает список новых наград для тоста.
   */
  refresh(progress: AchievementProgress): Achievement[] {
    this.progress = normalizeProgress(progress);
    const gained: Achievement[] = [];
    for (const achievement of ACHIEVEMENTS) {
      if (this.met.has(achievement.id)) continue;
      if (!this.isMet(achievement)) continue;
      this.met.add(achievement.id);
      gained.push(achievement);
    }
    return gained;
  }

  /** Открытые виды оружия арсенала. */
  weaponIds(): Set<string> {
    const result = new Set(BASE_WEAPONS);
    for (const achievement of ACHIEVEMENTS) {
      if (achievement.reward.kind !== "weapon") continue;
      if (this.isMet(achievement)) result.add(achievement.reward.id);
    }
    return result;
  }

  /** Открытые виды дронов. */
  droneIds(): Set<DroneId> {
    const result = new Set<DroneId>([BASE_DRONE]);
    for (const achievement of ACHIEVEMENTS) {
      if (achievement.reward.kind !== "drone") continue;
      if (this.isMet(achievement)) result.add(achievement.reward.id);
    }
    return result;
  }

  isWeaponUnlocked(id: string): boolean {
    return this.weaponIds().has(id);
  }

  isDroneUnlocked(id: DroneId): boolean {
    return this.droneIds().has(id);
  }
}
