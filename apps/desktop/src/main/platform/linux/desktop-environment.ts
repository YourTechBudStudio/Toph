// Electron rewrites XDG_CURRENT_DESKTOP (for example to "Unity" on GNOME, for tray
// support) and keeps the session's real value in ORIGINAL_XDG_CURRENT_DESKTOP.
// Read the original first so desktop detection sees the actual compositor.
//
// Electron copies the original even when XDG_CURRENT_DESKTOP was unset, and
// process.env stringifies that to "undefined"; treat it as absent so the
// DESKTOP_SESSION fallback still applies.
export function readLinuxCurrentDesktop(env: NodeJS.ProcessEnv = process.env): string | null {
  return (
    presentValue(env.ORIGINAL_XDG_CURRENT_DESKTOP) ??
    presentValue(env.XDG_CURRENT_DESKTOP) ??
    presentValue(env.DESKTOP_SESSION)
  );
}

function presentValue(value: string | undefined): string | null {
  return value && value !== 'undefined' ? value : null;
}
