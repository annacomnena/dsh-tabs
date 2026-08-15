/**
 * Orchestration dashboard + progress report.
 *
 * `/schedule` is the main session's "调度台": it joins the tab ledger with the
 * tab-timer ledger and prints a status-ordered view (running / waiting / done /
 * failed), so the main session can see the whole batch at a glance without
 * digging into per-tab files. `--report <path>` writes a durable Markdown
 * progress report a resumed main session can read to continue a long-running
 * run across days; `--json` and `--summary` are machine-friendly.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { defaultTabsDir, listTabs, bucketTabs, type TabDispatchRecord } from "./tab-runs.js";
import { listAllTabTimersForReport, type TabTimerRecord } from "./tab-timers.js";

/** Elapsed minutes between two ISO timestamps (rounded, non-negative). */
function elapsedMin(fromIso: string | undefined, toIso?: string): string {
  if (!fromIso) return "-";
  const end = toIso ? new Date(toIso).getTime() : Date.now();
  const ms = Math.max(0, end - new Date(fromIso).getTime());
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60}m`;
}

/** Pending timers for a tab (joined). */
function timersForTab(timers: TabTimerRecord[], tabId: string): TabTimerRecord[] {
  return timers.filter((t) => t.tabId === tabId && t.status === "pending");
}

/** One dashboard row for a tab. */
function row(rec: TabDispatchRecord, timers: TabTimerRecord[]): string {
  const t = timersForTab(timers, rec.id);
  const timer = t.length ? ` ⏱${t.length}(${t[0].dueAt.slice(11, 19)})` : "";
  const model = rec.requestedModel ? ` · ${rec.requestedModel}` : "";
  const title = rec.title ? ` "(${rec.title})"` : "";
  return `  ${rec.id} [${rec.mode}:${rec.taskId}] ${rec.phase}${model}${title} · ${elapsedMin(
    rec.dispatchedAt,
    rec.completedAt,
  )}${timer}`;
}

const ORDER: Record<string, number> = {
  working: 0,
  waiting: 1,
  attached: 2,
  dispatched: 3,
  completed: 4,
  failed: 5,
  cancelled: 6,
  orphaned: 7,
  launch_failed: 8,
};

function dashboard(tabs: TabDispatchRecord[], timers: TabTimerRecord[]): string {
  if (tabs.length === 0) return "No tabs dispatched.";
  const sorted = [...tabs].sort(
    (a, b) => (ORDER[a.phase] ?? 9) - (ORDER[b.phase] ?? 9) || a.dispatchedAt.localeCompare(b.dispatchedAt),
  );
  return sorted.map((r) => row(r, timers)).join("\n");
}

function summaryLine(tabs: TabDispatchRecord[], timers: TabTimerRecord[]): string {
  if (tabs.length === 0) return "schedule: no tabs";
  const done = tabs.filter((t) => t.phase === "completed").length;
  const running = tabs.filter((t) => ["working", "waiting", "attached", "dispatched"].includes(t.phase)).length;
  const failed = tabs.filter((t) => ["failed", "launch_failed"].includes(t.phase)).length;
  const pendingTimers = timers.filter((t) => t.status === "pending").length;
  return `schedule: ${tabs.length} tabs — ${done} done, ${running} running/waiting, ${failed} failed · ${pendingTimers} timers pending`;
}

/** Write a durable markdown progress report (for cross-day resume). */
function writeReport(tabs: TabDispatchRecord[], timers: TabTimerRecord[], path: string, cwdLabel?: string): string {
  const b = bucketTabs(tabs);
  const sec = (title: string, arr: TabDispatchRecord[]) =>
    arr.length ? `## ${title}\n${arr.map((r) => `- ${row(r, timers)}${r.resultSummary ? `\n  - 结果: ${r.resultSummary.slice(0, 200)}` : ""}${r.error ? `\n  - 错误: ${r.error.slice(0, 200)}` : ""}`).join("\n")}\n` : "";
  const md = [
    `# 调度进度报告 — ${new Date().toISOString().slice(0, 16).replace("T", " ")}`,
    cwdLabel ? `\n工作区: \`${cwdLabel}\`` : "",
    `\n${summaryLine(tabs, timers)}\n`,
    sec("已完成 (ready)", b.ready),
    sec("进行中/等待 (working/waiting/attached/dispatched)", [
      ...b.pending.filter((t) => !["failed", "launch_failed"].includes(t.phase)),
    ]),
    sec("失败/取消", [...b.failed, ...b.cancelled, ...tabs.filter((t) => t.phase === "launch_failed")]),
    "\n> 主会话可据此继续/回收/推进下一步。",
  ].join("\n");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, md, "utf8");
  return path;
}

export function registerScheduleCommand(ctx: Context): () => void {
  return ctx.commands.register({
    name: "schedule",
    description:
      "Orchestration dashboard: join tab ledger + timers, show a status-ordered view. " +
      "`--report <path>` writes a durable Markdown progress report (default plans/schedule_<date>.md); " +
      "`--json` prints compact JSON; `--summary` prints one line.",
    input: {
      hint: "[--report <path> | --json | --summary]",
    },
    handler: (invocation: { rawInput: string }) => {
      const raw = invocation.rawInput.trim();
      const tabsDir = defaultTabsDir();
      const tabs = listTabs(tabsDir);
      const timers = listAllTabTimersForReport();

      if (/--json\b/.test(raw)) {
        return { kind: "success", text: JSON.stringify({ summary: summaryLine(tabs, timers), tabs, timers }) };
      }
      if (/--summary\b/.test(raw)) {
        return { kind: "success", text: summaryLine(tabs, timers) };
      }
      const reportFlag = raw.match(/--report\s+("([^"]+)"|'([^']+)'|(\S+))/);
      if (reportFlag) {
        const p = reportFlag[2] || reportFlag[3] || reportFlag[4] || `plans/schedule_${new Date().toISOString().slice(0, 10)}.md`;
        const path = resolve(process.cwd(), p);
        const written = writeReport(tabs, timers, path, process.cwd());
        return { kind: "success", text: `进度报告已写入: ${written}\n\n${dashboard(tabs, timers)}` };
      }
      return { kind: "success", text: `# 调度台\n${summaryLine(tabs, timers)}\n${dashboard(tabs, timers)}` };
    },
  });
}
