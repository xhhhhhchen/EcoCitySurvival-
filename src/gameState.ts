import { gameData } from "./gameData";
import { exploreCards } from "./exploreCards";
import type {
  ActivityEntry,
  City,
  EmergencyState,
  ExploreCard,
  GamePhase,
  GameState,
  Resource,
} from "./types";

export const LOCAL_STATE_KEY = "eco-city-canva-cards-v1";
export const LAST_ROOM_KEY = "eco-city-last-room";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isResource = (value: unknown): value is Resource =>
  gameData.R.some((resource) => resource === value);

const isGamePhase = (value: unknown): value is GamePhase =>
  typeof value === "string" && Object.hasOwn(gameData.phases, value);

export function needsExploreDeckMigration(value: unknown): boolean {
  if (!isRecord(value) || !Array.isArray(value.cards)) return true;

  const rawCards = value.cards.filter(isRecord);
  const cardsById = new Map(
    rawCards.flatMap((rawCard) =>
      typeof rawCard.id === "string" ? [[rawCard.id, rawCard] as const] : [],
    ),
  );
  const canonicalIds = new Set(exploreCards.map((card) => card.id));

  for (const card of exploreCards) {
    const rawCard = cardsById.get(card.id);
    if (!rawCard) return true;
    for (const field of ["name", "task", "hint", "answer", "category", "resource", "qty", "rewardMode"] as const) {
      if (rawCard[field] !== card[field]) return true;
    }
  }

  return value.cards.some(
    (rawCard) =>
      !isRecord(rawCard) ||
      typeof rawCard.id !== "string" ||
      (!canonicalIds.has(rawCard.id) && rawCard.category !== "Custom"),
  );
}

function normalizeCard(value: unknown, index: number): ExploreCard | null {
  if (!isRecord(value)) return null;

  const task = typeof value.task === "string" ? value.task : "";
  let answer = typeof value.answer === "string" ? value.answer : "";
  let normalizedTask = task;
  const rawCategory = typeof value.category === "string" ? value.category : "Explore";
  const category = rawCategory === "Fun Tasks"
    ? "Fun Task"
    : rawCategory.startsWith("Additional Brain")
      ? "Brain Challenge"
      : rawCategory.startsWith("Additional Fun")
        ? "Fun Task"
        : rawCategory;
  const hint = typeof value.hint === "string" ? value.hint : undefined;
  const rewardMode =
    value.rewardMode === "lowest" || value.rewardMode === "random"
      ? value.rewardMode
      : undefined;

  if (!answer) {
    const match = task.match(
      /(?:\s+Answer:|\s+Possible answers:|\s+Possible answer:|\s+Effect:|\s+Reward:)(.*)$/i,
    );
    if (match && match.index !== undefined) {
      answer = match[0].trim();
      normalizedTask = task.slice(0, match.index).trim();
    } else if (category === "Resource") {
      answer = "Resource event: supervisor confirms the card effect.";
    } else if (category === "Fun Task") {
      answer = "Supervisor checks that the team completed the task.";
    } else {
      answer = "Supervisor checks the response.";
    }
  }

  const resource = isResource(value.resource) ? value.resource : gameData.R[0];
  const qty = typeof value.qty === "number" && Number.isFinite(value.qty) ? value.qty : 0;

  return {
    id: typeof value.id === "string" ? value.id : `E${String(index + 1).padStart(2, "0")}`,
    name: typeof value.name === "string" ? value.name : `Explore Card ${index + 1}`,
    task: normalizedTask,
    hint,
    answer,
    resource,
    qty,
    category,
    rewardMode,
  };
}

function normalizeCity(value: unknown, index: number): City {
  const city = isRecord(value) ? value : {};
  const crisis = gameData.canvaCrises[index] ?? gameData.canvaCrises[0];
  const rawStock = isRecord(city.stock) ? city.stock : {};
  const rawNeeds = isRecord(city.needs) ? city.needs : {};
  const stock = Object.fromEntries(
    gameData.R.map((resource) => [
      resource,
      typeof rawStock[resource] === "number" && Number.isFinite(rawStock[resource])
        ? rawStock[resource]
        : 0,
    ]),
  ) as Record<Resource, number>;
  const needs: Partial<Record<Resource, number>> = {};

  for (const resource of gameData.R) {
    const amount = rawNeeds[resource];
    if (typeof amount === "number" && Number.isFinite(amount) && amount > 0) {
      needs[resource] = amount;
    }
  }

  return {
    id: typeof city.id === "number" ? city.id : index,
    name: typeof city.name === "string" ? city.name : `City ${"ABCDE"[index] ?? index + 1}`,
    stock,
    developed: city.developed === true,
    ...(typeof city.developedProject === "string"
      ? { developedProject: city.developedProject }
      : {}),
    ...(typeof city.pendingExploreBonus === "boolean"
      ? { pendingExploreBonus: city.pendingExploreBonus }
      : {}),
    ...(typeof city.pendingForcedTrade === "boolean"
      ? { pendingForcedTrade: city.pendingForcedTrade }
      : {}),
    approved: city.approved === true,
    crisisName: typeof city.crisisName === "string" ? city.crisisName : crisis[0],
    needs,
  };
}

function normalizeLog(value: unknown): ActivityEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): ActivityEntry[] => {
    if (!isRecord(entry) || typeof entry.msg !== "string") return [];
    return [{
      msg: entry.msg,
      time: typeof entry.time === "string" ? entry.time : "",
    }];
  });
}

function normalizeEmergencyState(value: unknown): EmergencyState | undefined {
  if (!isRecord(value)) return undefined;

  const floodLosses = Array.isArray(value.floodLosses)
    ? value.floodLosses.flatMap((loss) => {
        if (
          !isRecord(loss) ||
          typeof loss.city !== "number" ||
          !Number.isInteger(loss.city) ||
          !isResource(loss.resource) ||
          typeof loss.amount !== "number" ||
          !Number.isInteger(loss.amount) ||
          loss.amount < 0
        ) {
          return [];
        }
        return [{ city: loss.city, resource: loss.resource, amount: loss.amount }];
      })
    : [];

  return {
    floodActive: value.floodActive === true,
    floodApplied: value.floodApplied === true,
    floodLosses,
    endOfWorldActive: value.endOfWorldActive === true,
  };
}

export function createFreshState(): GameState {
  return normalizeState({
    phase: "haze1",
    cities: gameData.canvaCrises.map(([crisisName, needs], id) => ({
      id,
      name: `City ${"ABCDE"[id]}`,
      stock: Object.fromEntries(gameData.R.map((resource) => [resource, 0])),
      developed: false,
      approved: false,
      crisisName,
      needs: { ...needs },
    })),
    cards: exploreCards,
    log: [],
    draws: [],
    extrasAdded: false,
    emergencies: {
      floodActive: false,
      floodApplied: false,
      floodLosses: [],
      endOfWorldActive: false,
    },
  });
}

export function normalizeState(value: unknown): GameState {
  if (!isRecord(value) || !Array.isArray(value.cities) || value.cities.length === 0) {
    return createFreshState();
  }

  const canonicalIds = new Set(exploreCards.map((card) => card.id));
  const customCards = Array.isArray(value.cards)
    ? value.cards.flatMap((rawCard, index) => {
        const normalized = normalizeCard(rawCard, index);
        return normalized?.category === "Custom" && !canonicalIds.has(normalized.id)
          ? [normalized]
          : [];
      })
    : [];
  const cards = [...exploreCards, ...customCards];

  const draws = Array.isArray(value.draws)
    ? value.draws.flatMap((draw): GameState["draws"] => {
        if (!isRecord(draw) || typeof draw.city !== "number" || typeof draw.card !== "string") {
          return [];
        }
        return [{ city: draw.city, card: draw.card }];
      })
    : [];

  const emergencies = normalizeEmergencyState(value.emergencies);
  return {
    phase: isGamePhase(value.phase) ? value.phase : "haze1",
    cities: value.cities.map(normalizeCity),
    cards,
    log: normalizeLog(value.log),
    draws,
    extrasAdded: true,
    ...(emergencies ? { emergencies } : {}),
  };
}

export function loadLocalState(): GameState {
  try {
    const serialized = localStorage.getItem(LOCAL_STATE_KEY);
    if (!serialized) return createFreshState();
    const savedValue = JSON.parse(serialized) as unknown;
    const deckNeedsMigration = needsExploreDeckMigration(savedValue);
    const state = normalizeState(savedValue);
    if (deckNeedsMigration) {
      state.draws = [];
      recordActivity(state, "Explore deck updated to Appendix 9.1");
    }
    return state;
  } catch {
    return createFreshState();
  }
}

export function saveLocalState(state: GameState): boolean {
  try {
    localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function recordActivity(state: GameState, msg: string): void {
  state.log.unshift({ msg, time: new Date().toLocaleString() });
  state.log = state.log.slice(0, 200);
}

export function cloneState(state: GameState): GameState {
  return JSON.parse(JSON.stringify(state)) as GameState;
}
