import { createRequire } from 'node:module';

import type { NativeImage } from 'electron';

/**
 * A Linux tray icon published as a StatusNotifierItem (with a com.canonical.dbusmenu
 * menu) over the session bus, used instead of Electron's `Tray` on Linux.
 *
 * Electron 38+ writes the tray icon to a temp file on a background thread and only
 * then sets `IconName`/`IconThemePath`, while registering the item with the
 * StatusNotifierWatcher in parallel. GNOME's AppIndicator extension reads the item's
 * properties once, as soon as it is registered, and afterwards only refreshes the
 * properties that first read returned. When the registration wins the race, the icon
 * properties are missing from that read and the extension never shows the icon.
 *
 * This item exports every property, with the icon as in-memory pixmaps, before it
 * registers, so the first read the host makes is always complete. It re-registers when
 * the watcher restarts (for example when GNOME Shell restarts).
 */

export interface StatusNotifierMenuItem {
  type?: 'normal' | 'separator';
  label?: string;
  enabled?: boolean;
  click?: () => void;
}

export interface StatusNotifierTray {
  setIcon: (image: NativeImage) => void;
  setMenu: (items: StatusNotifierMenuItem[]) => void;
  dispose: () => void;
}

const itemObjectPath = '/StatusNotifierItem';
const menuObjectPath = '/StatusNotifierMenu';
const itemInterfaceName = 'org.kde.StatusNotifierItem';
const menuInterfaceName = 'com.canonical.dbusmenu';
const watcherBusName = 'org.kde.StatusNotifierWatcher';
const watcherObjectPath = '/StatusNotifierWatcher';
const busDaemonName = 'org.freedesktop.DBus';
const busDaemonPath = '/org/freedesktop/DBus';
const requestNameDoNotQueue = 4;
const requestNamePrimaryOwner = 1;
const rootMenuItemId = 0;

// The subset of @homebridge/dbus-native this module relies on. The package's own
// typings do not cover the session bus or exported interfaces.
type DbusCallback = (error: { name?: string; message?: string } | null | undefined, ...body: unknown[]) => void;

interface DbusMessage {
  destination: string;
  path: string;
  interface: string;
  member: string;
  signature?: string;
  body?: unknown[];
}

interface DbusInterfaceDescription {
  name: string;
  methods: Record<string, [inSignature: string, outSignature: string, inNames: string[], outNames: string[]]>;
  properties: Record<string, string>;
  signals: Record<string, string[]>;
}

interface DbusSessionBus {
  connection: { on: (event: 'error' | 'end', listener: (error?: unknown) => void) => void; end: () => void };
  signals: { on: (key: string, listener: (body: unknown[]) => void) => void };
  invoke: (message: DbusMessage, callback?: DbusCallback) => void;
  requestName: (name: string, flags: number, callback: DbusCallback) => void;
  addMatch: (rule: string, callback?: DbusCallback) => void;
  exportInterface: (implementation: object, path: string, description: DbusInterfaceDescription) => void;
  sendSignal: (path: string, interfaceName: string, member: string, signature: string, body: unknown[]) => void;
  mangle: (path: string, interfaceName: string, member: string) => string;
}

const dbusNative = createRequire(import.meta.url)('@homebridge/dbus-native') as {
  sessionBus: () => DbusSessionBus;
};

type Pixmap = [width: number, height: number, argb: Buffer];
type Variant = [signature: string, value: unknown];
type MenuProperties = Array<[name: string, value: Variant]>;
type MenuLayout = [id: number, properties: MenuProperties, children: Variant[]];

/**
 * Converts every scale representation of `image` to the StatusNotifierItem pixmap
 * format: ARGB32 in network byte order. Electron bitmaps are BGRA.
 */
function toPixmaps(image: NativeImage): Pixmap[] {
  const size = image.getSize();
  return image.getScaleFactors().flatMap((scaleFactor): Pixmap[] => {
    const bgra = image.toBitmap({ scaleFactor });
    const width = Math.round(size.width * scaleFactor);
    const height = Math.round(size.height * scaleFactor);
    if (bgra.length !== width * height * 4) {
      return [];
    }

    // Electron bitmaps carry premultiplied alpha; StatusNotifierItem pixmaps do not.
    const argb = Buffer.alloc(bgra.length);
    for (let offset = 0; offset < bgra.length; offset += 4) {
      const alpha = bgra[offset + 3];
      const unpremultiply = (channel: number) =>
        alpha === 0 ? 0 : Math.min(255, Math.round((channel * 255) / alpha));
      argb[offset] = alpha;
      argb[offset + 1] = unpremultiply(bgra[offset + 2]);
      argb[offset + 2] = unpremultiply(bgra[offset + 1]);
      argb[offset + 3] = unpremultiply(bgra[offset]);
    }
    return [[width, height, argb]];
  });
}

function menuItemProperties(item: StatusNotifierMenuItem): MenuProperties {
  if (item.type === 'separator') {
    return [['type', ['s', 'separator']]];
  }

  return [
    ['label', ['s', item.label ?? '']],
    ['enabled', ['b', item.enabled ?? true]],
    ['visible', ['b', true]],
  ];
}

export function createStatusNotifierTray(options: {
  id: string;
  title: string;
  icon: NativeImage;
  menu: StatusNotifierMenuItem[];
  onActivate: () => void;
}): StatusNotifierTray {
  const busName = `org.kde.StatusNotifierItem-${process.pid}-1`;
  let pixmaps = toPixmaps(options.icon);
  let menuItems = options.menu;
  let menuRevision = 1;
  let disposed = false;

  const bus = dbusNative.sessionBus();
  bus.connection.on('error', (error) => {
    // After dispose() the host may still send a request (an Introspect, say) that the
    // closed connection cannot answer; that is expected, not a failure.
    if (!disposed) {
      console.warn('[tray] Session bus connection failed; the tray icon is unavailable.', error);
    }
  });

  const item = {
    get Category() {
      return 'ApplicationStatus';
    },
    get Id() {
      return options.id;
    },
    get Title() {
      return options.title;
    },
    get Status() {
      return 'Active';
    },
    get WindowId() {
      return 0;
    },
    get IconThemePath() {
      return '';
    },
    get IconName() {
      return '';
    },
    get IconPixmap() {
      return pixmaps;
    },
    get OverlayIconName() {
      return '';
    },
    get OverlayIconPixmap() {
      return [];
    },
    get AttentionIconName() {
      return '';
    },
    get AttentionIconPixmap() {
      return [];
    },
    get AttentionMovieName() {
      return '';
    },
    get ToolTip() {
      return ['', [], options.title, ''];
    },
    get ItemIsMenu() {
      return false;
    },
    get Menu() {
      return menuObjectPath;
    },
    Activate() {
      options.onActivate();
    },
    SecondaryActivate() {},
    ContextMenu() {},
    Scroll() {},
  };

  const layoutFor = (id: number): MenuLayout => {
    if (id !== rootMenuItemId) {
      const entry = menuItems[id - 1];
      return [id, entry ? menuItemProperties(entry) : [], []];
    }

    return [
      rootMenuItemId,
      [['children-display', ['s', 'submenu']]],
      menuItems.map((entry, index): Variant => ['(ia{sv}av)', [index + 1, menuItemProperties(entry), []]]),
    ];
  };

  const menu = {
    get Version() {
      return 3;
    },
    get TextDirection() {
      return 'ltr';
    },
    get Status() {
      return 'normal';
    },
    get IconThemePath() {
      return [];
    },
    GetLayout(parentId: number) {
      return [menuRevision, layoutFor(parentId)];
    },
    GetGroupProperties(ids: number[]) {
      const requested = ids.length > 0 ? ids : menuItems.map((_entry, index) => index + 1);
      return requested.map((id) => [id, layoutFor(id)[1]]);
    },
    GetProperty(id: number, name: string): Variant {
      const property = layoutFor(id)[1].find(([propertyName]) => propertyName === name);
      return property ? property[1] : ['s', ''];
    },
    Event(id: number, eventId: string) {
      if (eventId === 'clicked') {
        menuItems[id - 1]?.click?.();
      }
    },
    EventGroup(events: Array<[id: number, eventId: string]>) {
      for (const [id, eventId] of events) {
        menu.Event(id, eventId);
      }
      return [];
    },
    AboutToShow() {
      return false;
    },
    AboutToShowGroup() {
      return [[], []];
    },
  };

  bus.exportInterface(item, itemObjectPath, {
    name: itemInterfaceName,
    methods: {
      Activate: ['ii', '', ['x', 'y'], []],
      SecondaryActivate: ['ii', '', ['x', 'y'], []],
      ContextMenu: ['ii', '', ['x', 'y'], []],
      Scroll: ['is', '', ['delta', 'orientation'], []],
    },
    properties: {
      Category: 's',
      Id: 's',
      Title: 's',
      Status: 's',
      WindowId: 'i',
      IconThemePath: 's',
      IconName: 's',
      IconPixmap: 'a(iiay)',
      OverlayIconName: 's',
      OverlayIconPixmap: 'a(iiay)',
      AttentionIconName: 's',
      AttentionIconPixmap: 'a(iiay)',
      AttentionMovieName: 's',
      ToolTip: '(sa(iiay)ss)',
      ItemIsMenu: 'b',
      Menu: 'o',
    },
    signals: {
      NewTitle: [''],
      NewIcon: [''],
      NewAttentionIcon: [''],
      NewOverlayIcon: [''],
      NewToolTip: [''],
      NewStatus: ['s', 'status'],
    },
  });

  bus.exportInterface(menu, menuObjectPath, {
    name: menuInterfaceName,
    methods: {
      GetLayout: ['iias', 'u(ia{sv}av)', ['parentId', 'recursionDepth', 'propertyNames'], ['revision', 'layout']],
      GetGroupProperties: ['aias', 'a(ia{sv})', ['ids', 'propertyNames'], ['properties']],
      GetProperty: ['is', 'v', ['id', 'name'], ['value']],
      Event: ['isvu', '', ['id', 'eventId', 'data', 'timestamp'], []],
      EventGroup: ['a(isvu)', 'ai', ['events'], ['idErrors']],
      AboutToShow: ['i', 'b', ['id'], ['needUpdate']],
      AboutToShowGroup: ['ai', 'aiai', ['ids'], ['updatesNeeded', 'idErrors']],
    },
    properties: {
      Version: 'u',
      TextDirection: 's',
      Status: 's',
      IconThemePath: 'as',
    },
    signals: {
      ItemsPropertiesUpdated: ['a(ia{sv})a(ias)', 'updatedProps', 'removedProps'],
      LayoutUpdated: ['ui', 'revision', 'parent'],
      ItemActivationRequested: ['iu', 'id', 'timestamp'],
    },
  });

  const registerWithWatcher = () => {
    if (disposed) {
      return;
    }

    bus.invoke(
      {
        destination: watcherBusName,
        path: watcherObjectPath,
        interface: watcherBusName,
        member: 'RegisterStatusNotifierItem',
        signature: 's',
        body: [busName],
      },
      (error) => {
        // No watcher means no tray host is running yet; the NameOwnerChanged handler
        // registers the item once one starts.
        if (error && error.name !== 'org.freedesktop.DBus.Error.ServiceUnknown') {
          console.warn('[tray] Could not register the tray icon with the StatusNotifierWatcher.', error);
        }
      },
    );
  };

  // Re-register whenever a watcher appears, since a restarted host starts empty.
  bus.addMatch(
    `type='signal',sender='${busDaemonName}',interface='${busDaemonName}',member='NameOwnerChanged',arg0='${watcherBusName}'`,
  );
  bus.signals.on(bus.mangle(busDaemonPath, busDaemonName, 'NameOwnerChanged'), (body) => {
    const [name, , newOwner] = body as [string, string, string];
    if (name === watcherBusName && newOwner) {
      registerWithWatcher();
    }
  });

  // Every property is exported above, so the host's first read is already complete.
  bus.requestName(busName, requestNameDoNotQueue, (error, result) => {
    if (error || result !== requestNamePrimaryOwner) {
      console.warn(`[tray] Could not own ${busName}; the tray icon is unavailable.`, error ?? result);
      return;
    }

    registerWithWatcher();
  });

  return {
    setIcon(image) {
      pixmaps = toPixmaps(image);
      if (!disposed) {
        bus.sendSignal(itemObjectPath, itemInterfaceName, 'NewIcon', '', []);
      }
    },
    setMenu(items) {
      menuItems = items;
      menuRevision += 1;
      if (!disposed) {
        bus.sendSignal(menuObjectPath, menuInterfaceName, 'LayoutUpdated', 'ui', [menuRevision, rootMenuItemId]);
      }
    },
    dispose() {
      if (disposed) {
        return;
      }

      // Closing the connection drops the bus name, which the watcher treats as the
      // item going away.
      disposed = true;
      bus.connection.end();
    },
  };
}
