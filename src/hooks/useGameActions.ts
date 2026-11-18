/**
 * useGameActions — команды UI к игре и навигация по экранам.
 *
 * Собирает обработчики, которые раньше жили прямо в `App.tsx`: старт/выход
 * из забега, настройки, отладка, переходы между меню и обработку ESC.
 */

import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject } from "react";
import { t } from "../i18n";
import { resetGameState } from "../game/resetGameState";
import { resetMetaProgress } from "../game/meta/MetaStorage";
import type { Game } from "../game/game";
import type { PersistencePort } from "../game/core/PersistencePort";
import type { PersistentSettings } from "./usePersistentSettings";
import type { AppAction, Screen } from "../ui/appState";
import type { PickupKind } from "../game/balance";
import { ENEMY_KINDS, type EnemyKind } from "../game/balance/enemies";
import { ALL_PICKUP_KINDS } from "../game/balance/drops";
import type { MenuTrackId, CombatTrackId } from "../game/audio/tracks";
import type { PhysicsEngineId } from "../game/physics";
import type { DroneOrder } from "../game/ecs/components/AllyDroneComponent";
import type { DebugTuning } from "../ui/debugTuning";

export interface GameActions {
  startGame(): void;
  /** Запустить выбранный в отладке уровень с отладочным списком врагов. */
  startTestLevel(): void;
  /** Вернуть тестовый уровень в меню отладки после зачистки/смерти. */
  finishTestLevel(): void;
  toMenu(): void;
  /** Начать/остановить запись забега (`?record`). */
  toggleRecording(): void;
  /** Отладка: записать следующий тестовый уровень. */
  armTestRecording(): void;
  /** Отладка: скачать готовую запись тестового уровня. */
  downloadTestRecording(): void;
  /** Войти в тактический режим или выйти из него. */
  toggleTactical(): void;
  /** Приказ рою дронов в тактическом режиме. */
  setDroneOrder(order: DroneOrder): void;
  changeVols(v: { master: number; sfx: number; music: number }): void;
  changeMenuTrack(id: MenuTrackId): void;
  changeCombatTrack(id: CombatTrackId): void;
  changePhysicsEngine(id: PhysicsEngineId): void;
  previewTrack(id: MenuTrackId | CombatTrackId): void;
  testSound(): void;
  resetProgress(): void;
  openMenu(): void;
  openHelp(): void;
  openDebug(): void;
  openSettings(from: "menu" | "pause"): void;
  closeSettings(): void;
  /** Открыть ангар выбора корабля из главного меню. */
  openShipHangar(): void;
  /** Закрыть ангар выбора корабля. */
  closeShipHangar(): void;
  /** Открыть мастерскую между волнами (игрок сейчас в забеге). */
  openWorkshop(): void;
  /** Закрыть мастерскую и продолжить забег. */
  closeWorkshop(): void;
  /** Открыть мастерскую тестового профиля из меню отладки. */
  openTestWorkshop(): void;
  /** Закрыть тестовую мастерскую: покупки станут стартовым набором теста. */
  closeTestWorkshop(): void;
  /** Сбросить тестовый профиль к базовому кораблю. */
  resetTestProfile(): void;
  openMeta(): void;
  closeMeta(): void;
  toggleEnemy(kind: EnemyKind): void;
  /** Включить всех врагов (мина — боеприпас, в список не входит). */
  selectAllEnemies(): void;
  /** Снять всех врагов. */
  clearAllEnemies(): void;
  togglePickup(kind: PickupKind): void;
  toggleDebugFps(): void;
  toggleDebugGod(): void;
  toggleDebugInfiniteParts(): void;
  toggleDebugInfiniteCredits(): void;
  toggleDebugFireToggle(): void;
  changeDebugWave(n: number): void;
  /** Отладочная скорость игрока в процентах (−50…+50), только тестовые уровни. */
  changeDebugTuning(next: DebugTuning): void;
}

export interface GameActionsOptions {
  screen: Screen;
  gameRef: MutableRefObject<Game | null>;
  storage: PersistencePort;
  settings: PersistentSettings;
  setBest: (value: number) => void;
  dispatch: Dispatch<AppAction>;
}

export function useGameActions(options: GameActionsOptions): GameActions {
  const { screen, gameRef, storage, settings, setBest, dispatch } = options;
  const settingsFromRef = useRef<"menu" | "pause">("menu");

  const closeSettings = () => dispatch({
    type: "SET_SCREEN",
    screen: settingsFromRef.current === "pause" ? "game" : "menu",
  });

  const openShipHangar = useCallback(() => {
    dispatch({ type: "SET_SCREEN", screen: "ships" });
  }, [dispatch]);

  const closeShipHangar = useCallback(() => {
    dispatch({ type: "SET_SCREEN", screen: "menu" });
  }, [dispatch]);

  const openWorkshop = useCallback(() => {
    gameRef.current?.openWorkshop();
    dispatch({ type: "SET_SCREEN", screen: "workshop" });
  }, [gameRef, dispatch]);

  const closeWorkshop = useCallback(() => {
    gameRef.current?.closeWorkshop();
    dispatch({ type: "SET_SCREEN", screen: "game" });
  }, [gameRef, dispatch]);

  const openTestWorkshop = useCallback(() => {
    // Детали в мастерской — оценка реального забега до выбранной волны.
    gameRef.current?.openTestWorkshop(settings.debugWave);
    dispatch({ type: "SET_SCREEN", screen: "debugWorkshop" });
  }, [gameRef, dispatch, settings.debugWave]);

  const closeTestWorkshop = useCallback(() => {
    gameRef.current?.closeTestWorkshop();
    // После мастерской игрок продолжает настройку теста — показываем «ТЕСТ».
    dispatch({ type: "SET_DEBUG_TAB", tab: "test" });
    dispatch({ type: "SET_SCREEN", screen: "debug" });
  }, [gameRef, dispatch]);

  const resetTestProfile = useCallback(() => {
    gameRef.current?.resetTestProfile();
  }, [gameRef]);

  const resetOverlays = () => resetGameState({
    setStats: (s) => dispatch({ type: "SET_STATS", stats: s }),
    setBanner: (b) => dispatch({ type: "SET_BANNER", banner: b }),
    setToast: (toast) => dispatch({ type: "SET_TOAST", toast }),
    setCountdown: (c) => dispatch({ type: "SET_COUNTDOWN", countdown: c }),
  });

  const startGame = () => {
    const game = gameRef.current;
    if (!game) return;
    game.audio.init();
    game.audio.startMusic();
    // Обычный забег всегда начинает с доступной волны и со всеми врагами:
    // отладочный список не должен влиять на реальную игру.
    game.setStartWave(1);
    game.setTestMode(false);
    game.setDebugUnlocks(false);
    game.setEnabledEnemies(null);
    // Обычный забег всегда идёт на базовом профиле: выбор в отладке
    // не должен влиять на рекорды.
    game.setParamProfile("default");
    game.setPlayerFireEnabled(true);
    resetOverlays();
    dispatch({ type: "SET_SCREEN", screen: "game" });
    game.startRun();
  };

  const startTestLevel = () => {
    const game = gameRef.current;
    if (!game) return;
    game.audio.init();
    game.audio.startMusic();
    game.setTestSpeed(settings.tuning.speed);
    game.setTestZone(settings.tuning.zone);
    game.setParamProfile(settings.tuning.profile);
    game.setPlayerFireEnabled(true);
    game.startTestLevel(settings.debugWave, settings.enabledEnemies);
    resetOverlays();
    dispatch({ type: "SET_SCREEN", screen: "game" });
  };

  const finishTestLevel = () => {
    gameRef.current?.toMenu();
    resetOverlays();
    // Возврат из тестовой волны открывает ту вкладку, где ведётся тест.
    dispatch({ type: "SET_DEBUG_TAB", tab: "test" });
    dispatch({ type: "SET_SCREEN", screen: "debug" });
  };

  const toMenu = () => {
    gameRef.current?.toMenu();
    resetOverlays();
    dispatch({ type: "SET_SCREEN", screen: "menu" });
  };

  // При открытии отладки применяем актуальные наборы врагов/пикапов.
  useEffect(() => {
    if (screen !== "debug") return;
    gameRef.current?.setEnabledEnemies(settings.enabledEnemies);
    gameRef.current?.setEnabledPickups(
      settings.enabledPickups.length === ALL_PICKUP_KINDS.length
        ? null
        : settings.enabledPickups
    );
  }, [screen, gameRef, settings.enabledEnemies, settings.enabledPickups]);

  // ESC закрывает меню с кнопкой «Назад», не снимая паузу. Ловим на фазе
  // capture — раньше игрового слушателя.
  useEffect(() => {
    const isMenuWithBack =
      screen === "settings" || screen === "help" || screen === "debug" ||
      screen === "debugWorkshop" || screen === "meta" || screen === "workshop" ||
      screen === "ships";
    if (!isMenuWithBack) return;

    const handler = (e: KeyboardEvent) => {
      if (e.code !== "Escape") return;
      e.stopPropagation();
      if (screen === "settings") {
        dispatch({
          type: "SET_SCREEN",
          screen: settingsFromRef.current === "pause" ? "game" : "menu",
        });
      } else if (screen === "workshop") {
        // Esc в мастерской = «продолжить»: забег не прерывается.
        closeWorkshop();
      } else if (screen === "debugWorkshop") {
        // Esc закрывает тестовую мастерскую так же, как кнопка: покупки сохраняются.
        closeTestWorkshop();
      } else {
        dispatch({ type: "SET_SCREEN", screen: "menu" });
      }
    };
    window.addEventListener("keydown", handler, { capture: true });
    return () => window.removeEventListener("keydown", handler, { capture: true });
  }, [screen, dispatch, closeWorkshop, closeTestWorkshop]);

  return {
    startGame,
    startTestLevel,
    finishTestLevel,
    toMenu,
    changeVols: (v) => {
      settings.setVols(v);
      gameRef.current?.setVolumes(v);
    },
    changeMenuTrack: (id) => {
      settings.setMenuTrack(id);
      gameRef.current?.audio.setMenuTrack(id);
    },
    changeCombatTrack: (id) => {
      settings.setCombatTrack(id);
      gameRef.current?.audio.setCombatTrack(id);
    },
    changePhysicsEngine: (id) => {
      settings.setPhysicsEngine(id);
      gameRef.current?.setPhysicsEngine(id);
    },
    previewTrack: (id) => {
      const game = gameRef.current;
      if (!game) return;
      game.audio.init();
      game.audio.previewTrack(id);
    },
    testSound: () => {
      const game = gameRef.current;
      if (!game) return;
      game.audio.init();
      game.audio.playWaveClear();
    },
    resetProgress: () => {
      if (!window.confirm(t("settings.resetConfirm"))) return;
      resetMetaProgress(storage);
      gameRef.current?.refreshUpgrades();
      setBest(0);
    },
    openMenu: () => dispatch({ type: "SET_SCREEN", screen: "menu" }),
    openHelp: () => dispatch({ type: "SET_SCREEN", screen: "help" }),
    openDebug: () => {
      // Из главного меню панель всегда открывается на общих настройках.
      dispatch({ type: "SET_DEBUG_TAB", tab: "general" });
      dispatch({ type: "SET_SCREEN", screen: "debug" });
    },
    openSettings: (from) => {
      settingsFromRef.current = from;
      dispatch({ type: "SET_SCREEN", screen: "settings" });
    },
    closeSettings,
    openShipHangar,
    closeShipHangar,
    openWorkshop,
    closeWorkshop,
    openTestWorkshop,
    closeTestWorkshop,
    resetTestProfile,
    openMeta: () => dispatch({ type: "SET_SCREEN", screen: "meta" }),
    closeMeta: () => {
      // Эхо Разлома открывается из меню или с экрана смерти: после него
      // забег уже завершён, поэтому возвращаемся в меню.
      gameRef.current?.toMenu();
      resetOverlays();
      dispatch({ type: "SET_SCREEN", screen: "menu" });
    },
    toggleEnemy: (kind) => {
      settings.setEnabledEnemies((prev) => {
        const next = prev.includes(kind)
          ? prev.filter((k) => k !== kind)
          : [...prev, kind];
        gameRef.current?.setEnabledEnemies(next);
        return next;
      });
    },
    selectAllEnemies: () => {
      const all = [...ENEMY_KINDS];
      settings.setEnabledEnemies(all);
      gameRef.current?.setEnabledEnemies(all);
    },
    clearAllEnemies: () => {
      settings.setEnabledEnemies([]);
      gameRef.current?.setEnabledEnemies([]);
    },
    togglePickup: (kind) => {
      settings.setEnabledPickups((prev) => {
        const next = prev.includes(kind)
          ? prev.filter((k) => k !== kind)
          : [...prev, kind];
        gameRef.current?.setEnabledPickups(
          next.length === ALL_PICKUP_KINDS.length ? null : next
        );
        return next;
      });
    },
    toggleDebugFps: () => settings.setDebugFps(!settings.debugFps),
    toggleDebugGod: () => {
      const next = !settings.debugGod;
      settings.setDebugGod(next);
      gameRef.current?.setDebugGod(next);
    },
    toggleDebugInfiniteParts: () => {
      const next = !settings.debugInfiniteParts;
      settings.setDebugInfiniteParts(next);
      gameRef.current?.setInfiniteParts(next);
    },
    toggleDebugInfiniteCredits: () => {
      const next = !settings.debugInfiniteCredits;
      settings.setDebugInfiniteCredits(next);
      gameRef.current?.setInfiniteCredits(next);
    },
    toggleDebugFireToggle: () => {
      settings.setDebugFireToggle(!settings.debugFireToggle);
    },
    changeDebugWave: (n) => {
      settings.setDebugWave(n);
      gameRef.current?.setStartWave(n);
    },
    changeDebugTuning: (next) => {
      settings.setTuning(next);
      gameRef.current?.setParamProfile(next.profile);
      gameRef.current?.setTestSpeed(next.speed);
      gameRef.current?.setTestZone(next.zone);
    },
    toggleRecording: () => gameRef.current?.toggleRecording(),
    armTestRecording: () => gameRef.current?.armTestRecording(),
    downloadTestRecording: () => {
      gameRef.current?.downloadTestRecording();
    },
    toggleTactical: () => gameRef.current?.toggleTactical(),
    setDroneOrder: (order) => gameRef.current?.setDroneOrder(order),
  };
}
