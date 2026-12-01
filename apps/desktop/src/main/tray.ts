import { readFileSync } from 'node:fs';

import { Menu, Tray, nativeImage, nativeTheme } from 'electron';

import type { AppState } from '@toph/desktop-contracts';

import trayIconDark from '../../../../assets/tray-icon-dark.png?asset';
import trayIconDark2x from '../../../../assets/tray-icon-dark@2x.png?asset';
import trayIconLight from '../../../../assets/tray-icon-light.png?asset';
import trayIconLight2x from '../../../../assets/tray-icon-light@2x.png?asset';
import trayIconTemplate from '../../../../assets/tray-iconTemplate.png?asset';
import trayIconTemplate2x from '../../../../assets/tray-iconTemplate@2x.png?asset';
import {
  createStatusNotifierTray,
  type StatusNotifierMenuItem,
  type StatusNotifierTray,
} from './platform/linux/status-notifier-tray';

function isTophReady(state: AppState) {
  return state.providers.ready && state.permissions.ready && state.shortcut.registered;
}

function getTrayIconPaths(): { icon1x: string; icon2x: string } {
  if (process.platform === 'darwin') {
    return { icon1x: trayIconTemplate, icon2x: trayIconTemplate2x };
  }

  // Windows and Linux: manual check
  if (nativeTheme.shouldUseDarkColors) {
    return { icon1x: trayIconDark, icon2x: trayIconDark2x };
  } else {
    return { icon1x: trayIconLight, icon2x: trayIconLight2x };
  }
}

function createTrayIcon() {
  const { icon1x, icon2x } = getTrayIconPaths();
  const image = nativeImage.createFromPath(icon1x);

  if (image.isEmpty()) {
    throw new Error(`Failed to load tray icon asset: ${icon1x}`);
  }

  // Vite emits hashed asset names, so do not rely on Electron discovering
  // @2x siblings by filename. Add the high-DPI representation explicitly.
  image.addRepresentation({
    scaleFactor: 2,
    buffer: readFileSync(icon2x),
  });

  // Vite also mangles the Template suffix, so force template rendering.
  if (process.platform === 'darwin') {
    image.setTemplateImage(true);
  }

  return image;
}

/**
 * The tray as each platform shows it. Linux publishes its own StatusNotifierItem
 * because Electron's Linux tray icon races GNOME's AppIndicator extension (see
 * status-notifier-tray.ts); macOS and Windows use Electron's Tray.
 */
interface PlatformTray {
  setIcon: () => void;
  setMenu: (items: StatusNotifierMenuItem[]) => void;
  dispose: () => void;
}

function createLinuxTray(options: {
  appName: string;
  menu: StatusNotifierMenuItem[];
  openToph: () => void;
}): PlatformTray {
  const tray: StatusNotifierTray = createStatusNotifierTray({
    id: 'toph',
    title: options.appName,
    icon: createTrayIcon(),
    menu: options.menu,
    onActivate: options.openToph,
  });

  return {
    setIcon: () => tray.setIcon(createTrayIcon()),
    setMenu: tray.setMenu,
    dispose: tray.dispose,
  };
}

function createElectronTray(options: {
  appName: string;
  menu: StatusNotifierMenuItem[];
  openToph: () => void;
}): PlatformTray {
  const tray = new Tray(createTrayIcon());
  tray.setToolTip(options.appName);
  let contextMenu = Menu.buildFromTemplate(options.menu);
  const showContextMenu = () => tray.popUpContextMenu(contextMenu);

  if (process.platform === 'darwin') {
    tray.on('click', showContextMenu);
  } else {
    tray.on('click', options.openToph);
  }
  tray.on('right-click', showContextMenu);

  return {
    setIcon: () => tray.setImage(createTrayIcon()),
    setMenu: (items) => {
      contextMenu = Menu.buildFromTemplate(items);
    },
    dispose: () => tray.destroy(),
  };
}

export interface DesktopTrayController {
  create: () => void;
  refresh: () => void;
  dispose: () => void;
}

export function createDesktopTrayController(options: {
  appName: string;
  getState: () => AppState;
  showSettings: () => void;
  quit: () => void;
}): DesktopTrayController {
  let tray: PlatformTray | null = null;
  let nativeThemeUpdated: (() => void) | null = null;
  let menuStatusLabel: string | null = null;

  const getStatusLabel = () =>
    `Status: ${isTophReady(options.getState()) ? 'Ready' : 'Needs setup'}`;

  const buildMenu = (statusLabel: string): StatusNotifierMenuItem[] => [
    {
      label: statusLabel,
      enabled: false,
    },
    {
      label: 'Open Toph',
      click: options.showSettings,
    },
    {
      type: 'separator',
    },
    {
      label: 'Quit Toph',
      click: options.quit,
    },
  ];

  // The app state changes far more often than the menu's text does, and each menu
  // update makes the tray host reload the menu.
  const refresh = () => {
    const statusLabel = getStatusLabel();
    if (!tray || statusLabel === menuStatusLabel) {
      return;
    }

    menuStatusLabel = statusLabel;
    tray.setMenu(buildMenu(statusLabel));
  };

  return {
    create() {
      if (tray) {
        return;
      }

      const createPlatformTray = process.platform === 'linux' ? createLinuxTray : createElectronTray;
      menuStatusLabel = getStatusLabel();
      tray = createPlatformTray({
        appName: options.appName,
        menu: buildMenu(menuStatusLabel),
        openToph: options.showSettings,
      });

      if (process.platform !== 'darwin') {
        nativeThemeUpdated = () => {
          tray?.setIcon();
        };
        nativeTheme.on('updated', nativeThemeUpdated);
      }
    },
    refresh,
    dispose() {
      if (nativeThemeUpdated) {
        nativeTheme.off('updated', nativeThemeUpdated);
        nativeThemeUpdated = null;
      }

      tray?.dispose();
      tray = null;
      menuStatusLabel = null;
    },
  };
}
