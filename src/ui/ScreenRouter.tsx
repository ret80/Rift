/**
 * ScreenRouter — единственное место выбора активного экрана.
 *
 * Вместо цепочки `screen === ...` в `App.tsx` роутер получает состояние и
 * набор действий и рендерит ровно один экран. Игровой экран (`game`) здесь
 * отсутствует: HUD и оверлеи живут отдельно и рисуются поверх канваса.
 */

import type { MutableRefObject } from "react";
import type { Game } from "../game/game";
import type { GameActions } from "../hooks/useGameActions";
import type { PersistentSettings } from "../hooks/usePersistentSettings";
import type { DebugTab, Screen } from "./appState";
import DebugScreen from "./screens/DebugScreen";
import HangarScreen from "./screens/HangarScreen";
import HelpScreen from "./screens/HelpScreen";
import MainMenu from "./screens/MainMenu";
import MetaScreen from "./screens/MetaScreen";
import SettingsScreen from "./screens/SettingsScreen";
import { UpgradeScreen } from "./screens/upgrade/UpgradeScreen";

/**
 * Набор навигационных обработчиков, которые активный экран
 * регистрирует в общем ref для получения событий геймпада.
 */
export interface GamepadNavHandlers {
  up: () => void;
  down: () => void;
  left: () => void;
  right: () => void;
  /** Переключение вкладок L (LB/L1). */
  tabLeft?: () => void;
  /** Переключение вкладок R (RB/R1). */
  tabRight?: () => void;
  /** Подтверждение (A). Если null — App использует fallback-логику. */
  confirm: (() => void) | null;
  /**
   * Отмена (B). Если задано — экран перехватывает B (например, чтобы
   * закрыть выпадающий список вместо выхода с экрана).
   */
  cancel?: (() => void) | null;
}

export interface ScreenRouterProps {
  screen: Screen;
  /** Вкладка, с которой открыть панель разработчика. */
  debugTab: DebugTab;
  best: number;
  urlDebug: boolean;
  gameRef: MutableRefObject<Game | null>;
  settings: PersistentSettings;
  /** Зеркало бессмертия из игры (источник правды — игра). */
  godOn: boolean;
  actions: GameActions;
  /** Подключён ли геймпад. */
  isGamepad: boolean;
  /** Ref для регистрации навигационных обработчиков активного экрана. */
  gamepadNavRef: MutableRefObject<GamepadNavHandlers>;
}

export function ScreenRouter(props: ScreenRouterProps) {
  const {
    screen,
    debugTab,
    best,
    urlDebug,
    gameRef,
    settings,
    godOn,
    actions,
    isGamepad,
    gamepadNavRef,
  } = props;

  switch (screen) {
    case "menu":
      return (
        <MainMenu
          best={best}
          onPlay={actions.startGame}
          onHangar={actions.openShipHangar}
          onSettings={() => actions.openSettings("menu")}
          onHelp={actions.openHelp}
          onDebug={actions.openDebug}
          onMeta={() => actions.openMeta()}
          showDebug={urlDebug}
          isGamepad={isGamepad}
          gamepadNavRef={gamepadNavRef}
        />
      );

    case "settings":
      return (
        <SettingsScreen
          vols={settings.vols}
          onChange={actions.changeVols}
          menuTrack={settings.menuTrack}
          combatTrack={settings.combatTrack}
          onMenuTrackChange={actions.changeMenuTrack}
          onCombatTrackChange={actions.changeCombatTrack}
          onPreviewTrack={actions.previewTrack}
          onTest={actions.testSound}
          onReset={actions.resetProgress}
          onBack={actions.closeSettings}
          isGamepad={isGamepad}
          gamepadNavRef={gamepadNavRef}
        />
      );

    case "help":
      return (
        <HelpScreen
          onBack={actions.openMenu}
          isGamepad={isGamepad}
          gamepadNavRef={gamepadNavRef}
        />
      );

    case "debug":
      return (
        <DebugScreen
          fpsOn={settings.debugFps}
          godOn={godOn}
          startWave={settings.debugWave}
          tuning={settings.tuning}
          onChangeTuning={actions.changeDebugTuning}
          infiniteParts={settings.debugInfiniteParts}
          infiniteCredits={settings.debugInfiniteCredits}
          physicsEngine={settings.physicsEngine}
          onPhysicsEngineChange={actions.changePhysicsEngine}
          enabledEnemies={settings.enabledEnemies}
          onToggleEnemy={actions.toggleEnemy}
          onSelectAllEnemies={actions.selectAllEnemies}
          onClearAllEnemies={actions.clearAllEnemies}
          fireToggle={settings.debugFireToggle}
          onToggleFireToggle={actions.toggleDebugFireToggle}
          enabledPickups={settings.enabledPickups}
          onTogglePickup={actions.togglePickup}
          onToggleFps={actions.toggleDebugFps}
          onToggleGod={actions.toggleDebugGod}
          onChangeWave={actions.changeDebugWave}
          onToggleInfiniteParts={actions.toggleDebugInfiniteParts}
          onToggleInfiniteCredits={actions.toggleDebugInfiniteCredits}
          onOpenTestWorkshop={actions.openTestWorkshop}
          onResetTestProfile={actions.resetTestProfile}
          onTestLevel={actions.startTestLevel}
          recordingArmed={gameRef.current?.getTestRecordingState().armed ?? false}
          recordingReady={gameRef.current?.getTestRecordingState().ready ?? false}
          onArmRecording={actions.armTestRecording}
          onDownloadRecording={actions.downloadTestRecording}
          onBack={actions.openMenu}
          initialTab={debugTab}
        />
      );

    case "debugWorkshop":
      return (
        <UpgradeScreen
          game={gameRef.current}
          onBack={actions.closeTestWorkshop}
          isGamepad={isGamepad}
          gamepadNavRef={gamepadNavRef}
          variant="workshop"
        />
      );

    case "workshop":
      return (
        <UpgradeScreen
          game={gameRef.current}
          onBack={actions.closeWorkshop}
          isGamepad={isGamepad}
          gamepadNavRef={gamepadNavRef}
          variant="workshop"
        />
      );

    case "ships":
      return (
        <HangarScreen
          game={gameRef.current}
          onBack={actions.closeShipHangar}
          isGamepad={isGamepad}
          gamepadNavRef={gamepadNavRef}
        />
      );

    case "meta":
      return (
        <MetaScreen onBack={actions.closeMeta} gamepadNavRef={gamepadNavRef} />
      );


    default:
      return null;
  }
}
