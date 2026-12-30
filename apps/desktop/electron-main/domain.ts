import type { GrowthRank } from "./growth.js";

export type CodexConnectionStatus =
  | "not_running"
  | "connection_failed"
  | "connected";

export type CodexStatus =
  | "idle"
  | "thinking"
  | "working"
  | "waiting"
  | "completed"
  | "failed";

export type InteractionType = "double_click" | "pick_up" | "drag_drop";

export type UserProfileSnapshot = {
  petName: string;
  ownerName: string;
  avatarUrl: string | null;
};

export type CodexMonitorSnapshot = {
  connectionStatus: CodexConnectionStatus;
  codexStatus: CodexStatus;
  tokenDataAvailable: boolean;
  updatedAt: string;
};

export type DailyTokenUsage = {
  localDate: string;
  totalTokens: number;
};

export type AnnualShareDetails = {
  year: string;
  throughDate: string;
  usageThroughDate: string | null;
  tokenSource: "local" | "account";
  nickname: string;
  annualTokens: number | null;
  completedTasks: number;
  totalTokens: number | null;
};

export type StatsPanelSnapshot = {
  profile: UserProfileSnapshot;
  connectionStatus: CodexConnectionStatus;
  codexStatus: CodexStatus;
  todayTokens: number | null;
  tokenSource: "local" | "account";
  accountUsageLoading?: boolean;
  totalTokens: number | null;
  dailyTokenUsage: DailyTokenUsage[];
  completedTasksToday: number;
  totalXp: number;
  level: number;
  currentXp: number;
  requiredXp: number;
  rank: GrowthRank;
  interactionsToday: number;
  interactionLimit: number;
  updatedAt: string;
};

export const defaultMonitorSnapshot: CodexMonitorSnapshot = {
  connectionStatus: "not_running",
  codexStatus: "idle",
  tokenDataAvailable: false,
  updatedAt: new Date(0).toISOString()
};
