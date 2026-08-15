/**
 * Windows Toast notifications, ported verbatim from pi-subagents-win
 * `notify-windows.ts`. Zero extra deps, uses the built-in WinRT Toast API via
 * PowerShell. Non-Windows platforms silently no-op.
 */

import { execFile } from "node:child_process";

const IS_WINDOWS = process.platform === "win32";
/** System built-in AppID — needs no registration before sending a toast. */
const SYSTEM_APP_ID = "Microsoft.Windows.Shell.RunDialog";

function escXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface NotifyOptions {
  title: string;
  body: string;
  duration?: "short" | "long";
}

export function sendWindowsToast(opts: NotifyOptions): void {
  if (!IS_WINDOWS) return;

  const { title, body, duration = "short" } = opts;
  const psScript = [
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]",
    "$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]",
    "$xml = [Windows.Data.Xml.Dom.XmlDocument]::New()",
    '$xml.LoadXml(\'<toast duration="' + escXml(duration) + '"><visual><binding template="ToastGeneric"><text>' +
      escXml(title) + "</text><text>" + escXml(body) +
      "</text></binding></visual></toast>')",
    '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("' + SYSTEM_APP_ID + '").Show(' +
      "[Windows.UI.Notifications.ToastNotification]::New($xml))",
  ].join("; ");

  execFile(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", psScript],
    { timeout: 15000, windowsHide: true },
    (err) => {
      if (err && !err.killed) console.error("[tab-orchestrator] notify failed:", err.message);
    },
  );
}
