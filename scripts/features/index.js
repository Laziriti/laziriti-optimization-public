import { PerceptionThrottle } from "./optimization/perception-throttle.js";
import { LazySidebar } from "./optimization/lazy-sidebar/index.js";
import { DragResize } from "./optimization/drag-resize.js";
import { LazyChat } from "./optimization/lazy-chat.js";
import { NoBlur } from "./optimization/no-blur.js";
import { NoAnimations } from "./optimization/no-animations.js";
import { SceneArchive } from "./optimization/scene-archive/index.js";
import { AdaptiveFps } from "./optimization/adaptive-fps.js";
import { SmoothPanZoom } from "./optimization/smooth-pan-zoom/index.js";
import { WebpUpload } from "./optimization/webp-upload.js";
import { WallOptimizer } from "./optimization/wall-optimizer/index.js";
import { WallGapRepair } from "./convenience/wall-gap-repair/index.js";
import { SelectDoors } from "./convenience/select-doors.js";
import { TokenLight } from "./convenience/token-light.js";
import { CompactWallTools, CompactRegionTools } from "./convenience/compact-scene-tools.js";
import { RegionShapeEditor } from "./convenience/region-shape-editor/index.js";
import { EscCloseTop } from "./convenience/esc-close-top.js";
import { SidebarAutofocus } from "./convenience/sidebar-autofocus.js";
import { GlobalSearch } from "./convenience/global-search/index.js";
import { CompendiumPermissions } from "./convenience/compendium-permissions/index.js";
import { CompactSidebar } from "./convenience/compact-sidebar.js";
import { SidebarWidth } from "./convenience/sidebar-width.js";
import { CustomCss } from "./convenience/custom-css.js";
import { NotificationControls } from "./convenience/notification-controls.js";
import { SceneClick } from "./convenience/scene-click.js";
import { TableRules } from "./convenience/table-rules.js";
import { GmSpotlight } from "./convenience/gm-spotlight/index.js";
import { GmVision } from "./convenience/gm-vision.js";
import { ClearTargets } from "./convenience/clear-targets.js";
import { TokenDistance } from "./convenience/token-distance.js";
import { ChatImagePaste } from "./convenience/chat-image-paste.js";
import { ImageViewer } from "./convenience/image-viewer.js";
import { ImageContextMenu } from "./convenience/image-context-menu.js";
import { ChatCleanup } from "./convenience/chat-cleanup.js";
import { DiceTray } from "./convenience/dice-tray.js";
import { DiceGenerators } from "./convenience/dice-generators.js";
import { RollControl } from "./convenience/roll-control/index.js";
import { FavoriteModules } from "./convenience/favorite-modules.js";
import { HotbarWheel } from "./convenience/hotbar-wheel.js";
import { HotbarManager } from "./convenience/hotbar-manager/index.js";
import { MacroSets } from "./convenience/macro-sets/index.js";
import { StartupMacros } from "./convenience/startup-macros/index.js";
import { TeachingMode } from "./convenience/teaching-mode.js";
import { Taskbar } from "./convenience/taskbar.js";
import { PrivateMessages } from "./convenience/private-messages.js";
import { WindowLayouts } from "./convenience/window-layouts/index.js";
import { SharedTimer } from "./convenience/shared-timer/index.js";
import { MusicControl } from "./convenience/music-control/index.js";
import { MusicSeek } from "./convenience/music-seek.js";
import { SceneImport } from "./convenience/scene-import/index.js";
import { BulkSceneEditor } from "./convenience/bulk-scene-editor/index.js";
import { CardDeckImport } from "./convenience/card-deck-import/index.js";
import { AudioImport } from "./convenience/audio-import/index.js";
import { BulkVolume } from "./convenience/bulk-volume/index.js";
import { DoorPermissions } from "./convenience/door-permissions/index.js";
import { CameraBounds } from "./convenience/camera-bounds/index.js";

/** Общие оптимизации ядра Foundry (не зависят от игровой системы). */
export const CORE_FEATURES = [
    PerceptionThrottle,
    LazySidebar,
    DragResize,
    LazyChat,
    NoBlur,
    NoAnimations,
    AdaptiveFps,
    SmoothPanZoom,
    CameraBounds,
    WallOptimizer,
    WallGapRepair,
    SelectDoors,
    TokenLight,
    CompactWallTools,
    CompactRegionTools,
    RegionShapeEditor,
    WebpUpload,
    EscCloseTop,
    SidebarAutofocus,
    GlobalSearch,
    CompendiumPermissions,
    CompactSidebar,
    SidebarWidth,
    CustomCss,
    NotificationControls,
    SceneClick,
    TableRules,
    GmSpotlight,
    GmVision,
    FavoriteModules,
    ClearTargets,
    TokenDistance,
    ChatImagePaste,
    ImageViewer,
    ImageContextMenu,
    ChatCleanup,
    DiceTray,
    DiceGenerators,
    RollControl,
    HotbarWheel,
    HotbarManager,
    MacroSets,
    StartupMacros,
    TeachingMode,
    Taskbar,
    PrivateMessages,
    WindowLayouts,
    SharedTimer,
    MusicControl,
    MusicSeek,
    AudioImport,
    BulkVolume,
    SceneImport,
    BulkSceneEditor,
    CardDeckImport,
    DoorPermissions,
    SceneArchive
];
