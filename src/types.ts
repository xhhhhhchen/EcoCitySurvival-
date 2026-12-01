import { gameData } from "./gameData";

export type Resource = (typeof gameData.R)[number];
export type GamePhase = keyof typeof gameData.phases;

export interface ExploreCard {
  id: string;
  name: string;
  task: string;
  hint?: string;
  answer?: string;
  resource: Resource;
  qty: number;
  category?: string;
  rewardMode?: "lowest" | "random";
}

export interface City {
  id: number;
  name: string;
  stock: Record<Resource, number>;
  developed: boolean;
  developedProject?: string;
  pendingExploreBonus?: boolean;
  pendingForcedTrade?: boolean;
  approved: boolean;
  crisisName: string;
  needs: Partial<Record<Resource, number>>;
}

export type ProjectBonus =
  | { type: "resource"; resource: Resource; amount: number }
  | { type: "randomResource" }
  | { type: "nextExploreRandom" }
  | { type: "forcedTradeNextClear" };

export interface DevelopProject {
  id: string;
  name: string;
  cost: Partial<Record<Resource, number>>;
  reward: Partial<Record<Resource, number>>;
  collaborationBonus: string;
  bonus: ProjectBonus;
  task: string;
  suggestedAnswers?: string;
  climateConnection?: string;
}

export interface ActivityEntry {
  msg: string;
  time: string;
}

export interface EmergencyLoss {
  city: number;
  resource: Resource;
  amount: number;
}

export interface EmergencyState {
  floodActive: boolean;
  floodApplied: boolean;
  floodLosses: EmergencyLoss[];
  endOfWorldActive: boolean;
}

export interface GameState {
  phase: GamePhase;
  cities: City[];
  cards: ExploreCard[];
  log: ActivityEntry[];
  draws: Array<{ city: number; card: string }>;
  extrasAdded: boolean;
  emergencies?: EmergencyState;
}

export type ConnectionKind = "off" | "live" | "warn" | "err";
export type RoomRole = "facilitator" | "group_leader";

export interface ConnectionStatus {
  kind: ConnectionKind;
  message: string;
}

export interface RoomSnapshot {
  state: unknown;
  version: number;
  role: RoomRole;
  city: number | null;
}

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];
