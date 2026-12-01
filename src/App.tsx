import { useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { drawCycle } from "./exploreCards";
import { gameData } from "./gameData";
import {
  cloneState,
  createFreshState,
  LAST_ROOM_KEY,
  loadLocalState,
  needsExploreDeckMigration,
  normalizeState,
  recordActivity,
  saveLocalState,
} from "./gameState";
import { getSupabaseClient, toJson } from "./supabase";
import type {
  City,
  ConnectionStatus,
  DevelopProject,
  EmergencyState,
  ExploreCard,
  GamePhase,
  GameState,
  Resource,
  RoomRole,
  RoomSnapshot,
} from "./types";

const POLL_INTERVAL = 5_000;
const EMPTY_DRAW_MESSAGE =
  "Cards rotate through Brain Challenge, Fun Task, Resource, Brain Challenge, Fun Task, then a random Blank or Deduct card.";

function tradingIsOpen(phase: GamePhase): boolean {
  return phase.startsWith("clear") || phase === "final";
}

function getEmergencyState(state: GameState): EmergencyState {
  return state.emergencies ?? {
    floodActive: false,
    floodApplied: false,
    floodLosses: [],
    endOfWorldActive: false,
  };
}

const tabs = [
  ["dashboard", "City overview"],
  ["explore", "Explore cards"],
  ["trade", "Trade resources"],
  ["crisis", "Final crisis"],
  ["history", "Activity log"],
] as const;

const exploreCardSections = [
  ["Resource", "Resource Cards"],
  ["Deduct", "Deduct Cards"],
  ["Blank", "Blank Cards"],
  ["Brain Challenge", "Brain Challenge Cards"],
  ["Fun Task", "Fun Task Cards"],
  ["Custom", "Custom Cards"],
] as const;

type TabKey = (typeof tabs)[number][0];
type DrawView =
  | { type: "empty" }
  | { type: "question"; city: number; card: ExploreCard }
  | { type: "answer"; city: number; card: ExploreCard }
  | { type: "saving" }
  | { type: "message"; text: string };

interface RoomSession {
  code: string;
  clientToken: string;
  role: RoomRole;
  city: number | null;
  state: GameState;
  version: number;
  live: boolean;
  channel: RealtimeChannel | null;
  exploreDeckReady: boolean;
}

type StateChange = (draft: GameState) => void | false;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readResource(value: string): Resource {
  return gameData.R.find((resource) => resource === value) ?? gameData.R[0];
}

function getRoomClientToken(code: string): string {
  const key = `eco-city-room-token:${code}`;
  const existing = localStorage.getItem(key);
  if (existing && /^[0-9a-f]{64}$/.test(existing)) return existing;

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  localStorage.setItem(key, token);
  return token;
}

function statusForRoom(room: RoomSession | null): ConnectionStatus {
  if (!room) {
    return {
      kind: "off",
      message: "Not in a room · changes stay on this device only",
    };
  }

  if (room.live) {
    return {
      kind: "live",
      message: `Live · ${room.role === "facilitator" ? "Facilitator" : `Group leader · ${room.state.cities[room.city ?? 0]?.name ?? "assigned city"}`} · room "${room.code}"${room.exploreDeckReady ? "" : " · waiting for facilitator to update Explore cards"}`,
    };
  }

  return {
    kind: "warn",
    message: `${room.role === "facilitator" ? "Facilitator" : `Group leader · ${room.state.cities[room.city ?? 0]?.name ?? "assigned city"}`} · room "${room.code}" · reconnecting${room.exploreDeckReady ? "" : " · waiting for facilitator to update Explore cards"}`,
  };
}

function cityOptions(cities: City[]) {
  return cities.map((city, index) => (
    <option value={index} key={city.id}>
      {city.name}
    </option>
  ));
}

function pickNextExploreCard(cards: ExploreCard[], drawCount: number): ExploreCard | null {
  const position = drawCount % 6;
  const category =
    position === 5
      ? Math.random() < 0.5
        ? "Blank"
        : "Deduct"
      : drawCycle[position];
  const categoryCards = cards.filter((card) => card.category === category);
  if (!categoryCards.length) return null;
  return categoryCards[Math.floor(Math.random() * categoryCards.length)];
}

function cardRewardDescription(card: ExploreCard): string {
  if (card.category === "Resource") {
    return `Awarded: ${card.qty} ${card.resource}.`;
  }
  if (card.rewardMode === "lowest") {
    return "Gain 1 card for a resource with the lowest current amount (random if tied).";
  }
  if (card.rewardMode === "random") return "Gain 1 card for a random resource.";
  if (card.qty < 0) return `Lose up to ${Math.abs(card.qty)} ${card.resource}.`;
  if (card.qty === 0) return "No reward this time.";
  return `Gain ${card.qty} ${card.resource}${card.qty === 1 ? " card" : " cards"}.`;
}

function resourceSummary(amounts: Partial<Record<Resource, number>>): string {
  return (
    gameData.R.flatMap((resource) => {
      const amount = amounts[resource];
      if (!amount) return [];
      const name =
        resource === "Eco Coins" && amount === 1 ? "Eco Coin" : resource;
      return [`${amount} ${name}`];
    }).join(" + ") || "None"
  );
}

function projectsForCity(cityIndex: number): DevelopProject[] {
  const projectIds =
    gameData.projectOffersByCity[cityIndex] ?? gameData.projectOffersByCity[0];
  return projectIds.flatMap((projectId) => {
    const project = gameData.projects.find((item) => item.id === projectId);
    return project ? [project] : [];
  });
}

function splitQuestionChoices(task: string): { prompt: string; choices: string[] } {
  const promptLines: string[] = [];
  const choices: string[] = [];

  for (const line of task.split(/\r?\n/)) {
    const match = line.match(/^\s*[a-d]\)\s*(.+?)\s*$/i);
    if (match) choices.push(match[1]);
    else promptLines.push(line);
  }

  return choices.length > 1
    ? { prompt: promptLines.join("\n").trim(), choices }
    : { prompt: task, choices: [] };
}

function parseMultipleChoiceAnswer(answer?: string): { letter: string; explanation: string } | null {
  const match = answer?.match(
    /^\s*(?:(?:correct\s+)?answer\s*:\s*)?\(?([a-d])\)?[.)]\s*(.*)$/i,
  );
  return match
    ? { letter: match[1].toUpperCase(), explanation: match[2].trim() }
    : null;
}

function QuestionPrompt({
  task,
  answer,
  revealAnswer = false,
}: {
  task: string;
  answer?: string;
  revealAnswer?: boolean;
}) {
  const { prompt, choices } = splitQuestionChoices(task);
  const correctAnswer = revealAnswer ? parseMultipleChoiceAnswer(answer) : null;

  return (
    <>
      <p style={{ whiteSpace: "pre-wrap" }}>{prompt}</p>
      {choices.length > 0 && (
        <div className="mcq-choices" aria-label="Multiple-choice options">
          {choices.map((choice, index) => (
            <div
              className={`mcq-choice${correctAnswer?.letter === String.fromCharCode(65 + index) ? " is-correct" : ""}`}
              key={`${index}-${choice}`}
            >
              <span className="mcq-choice-letter">{String.fromCharCode(65 + index)}</span>
              <span>{choice}</span>
              {correctAnswer?.letter === String.fromCharCode(65 + index) && (
                <span className="mcq-correct-label">Correct</span>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function App() {
  const [game, setGame] = useState<GameState>(loadLocalState);
  const gameRef = useRef(game);
  const [room, setRoom] = useState<RoomSession | null>(null);
  const roomRef = useRef<RoomSession | null>(null);
  const [connection, setConnection] = useState<ConnectionStatus>({
    kind: "off",
    message: "Not in a room · changes stay on this device only",
  });
  const [roomCode, setRoomCode] = useState("");
  const [joinCity, setJoinCity] = useState(0);
  const [activeTab, setActiveTab] = useState<TabKey>("dashboard");
  const [drawView, setDrawView] = useState<DrawView>({ type: "empty" });
  const [toast, setToast] = useState("");
  const toastTimer = useRef<number | undefined>(undefined);
  const pollTimer = useRef<number | undefined>(undefined);
  const inFlight = useRef(0);
  const updateQueue = useRef<Promise<void>>(Promise.resolve());
  const syncRef = useRef<() => Promise<void>>(async () => {});

  const [adjustCity, setAdjustCity] = useState(0);
  const [adjustResource, setAdjustResource] = useState<Resource>(gameData.R[0]);
  const [adjustAmount, setAdjustAmount] = useState("1");
  const [adjustReason, setAdjustReason] = useState("");
  const [exploreCity, setExploreCity] = useState(0);
  const [newCardName, setNewCardName] = useState("");
  const [newCardTask, setNewCardTask] = useState("");
  const [newCardAnswer, setNewCardAnswer] = useState("");
  const [newCardResource, setNewCardResource] = useState<Resource>(gameData.R[0]);
  const [newCardQty, setNewCardQty] = useState("1");
  const [tradeFrom, setTradeFrom] = useState(0);
  const [tradeTo, setTradeTo] = useState(1);
  const [tradeResource, setTradeResource] = useState<Resource>(gameData.R[0]);
  const [tradeQty, setTradeQty] = useState("1");
  const [tradeAgreed, setTradeAgreed] = useState(false);
  const [crisisCity, setCrisisCity] = useState(0);
  const [crisisResource, setCrisisResource] = useState<Resource>(gameData.R[0]);
  const [crisisQty, setCrisisQty] = useState("0");
  const [dismissedEmergencySignature, setDismissedEmergencySignature] = useState("");

  function publishGame(next: GameState) {
    gameRef.current = next;
    setGame(next);
  }

  function publishRoom(next: RoomSession | null) {
    roomRef.current = next;
    setRoom(next);
  }

  function notify(message: string) {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 3_500);
  }

  function setRoomStatus(nextRoom: RoomSession | null) {
    setConnection(statusForRoom(nextRoom));
  }

  async function pullRoom(activeRoom: RoomSession): Promise<void> {
    const { data, error } = await getSupabaseClient().rpc("get_room", {
      p_code: activeRoom.code,
      p_client_token: activeRoom.clientToken,
    });
    if (error) throw new Error(error.message);
    if (!data) throw new Error("The room no longer exists.");

    const snapshot = data as RoomSnapshot;
    if (snapshot.version >= activeRoom.version) {
      activeRoom.state = normalizeState(snapshot.state);
      activeRoom.version = snapshot.version;
      activeRoom.exploreDeckReady = !needsExploreDeckMigration(snapshot.state);
      setRoom({ ...activeRoom });
    }
  }

  async function syncFromServer(): Promise<void> {
    const activeRoom = roomRef.current;
    if (!activeRoom) return;

    try {
      await pullRoom(activeRoom);
      if (roomRef.current !== activeRoom) return;
      if (!inFlight.current) publishGame(cloneState(activeRoom.state));
      setRoomStatus(activeRoom);
    } catch (error) {
      if (roomRef.current === activeRoom) {
        setConnection({
          kind: "err",
          message: `Sync problem: ${errorMessage(error)} · retrying`,
        });
      }
    }
  }

  syncRef.current = syncFromServer;

  function changeGame(change: StateChange): Promise<boolean> {
    const operation = updateQueue.current.then(async () => {
      const activeRoom = roomRef.current;

      if (!activeRoom) {
        const draft = cloneState(gameRef.current);
        if (change(draft) === false) return false;
        if (!saveLocalState(draft)) {
          notify("Could not save on this device. Check browser storage permissions.");
          return false;
        }
        publishGame(draft);
        return true;
      }

      if (activeRoom.role === "group_leader" && !activeRoom.exploreDeckReady) {
        notify("Wait for the facilitator to reconnect and update the room's Explore cards.");
        return false;
      }

      inFlight.current += 1;
      try {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          if (roomRef.current !== activeRoom) return false;

          const draft = cloneState(activeRoom.state);
          if (change(draft) === false) return false;
          publishGame(draft);

          const { data, error } = await getSupabaseClient().rpc("save_room", {
            p_code: activeRoom.code,
            p_client_token: activeRoom.clientToken,
            p_expected_version: activeRoom.version,
            p_state: toJson(draft),
          });
          if (error) throw new Error(error.message);
          if (roomRef.current !== activeRoom) return false;

          if (data !== null && data !== undefined) {
            activeRoom.state = draft;
            activeRoom.version = data;
            if (activeRoom.channel) {
              void activeRoom.channel
                .send({
                  type: "broadcast",
                  event: "changed",
                  payload: { version: data },
                })
                .catch((error: unknown) => notify(`Room update broadcast failed: ${errorMessage(error)}`));
            }
            setRoom({ ...activeRoom });
            setRoomStatus(activeRoom);
            return true;
          }

          await pullRoom(activeRoom);
          await new Promise((resolve) =>
            window.setTimeout(resolve, 60 + Math.random() * 200),
          );
        }

        throw new Error("Too many devices changed the game at once. Please try again.");
      } catch (error) {
        notify(`Not saved: ${errorMessage(error)}`);
        return false;
      } finally {
        inFlight.current -= 1;
        if (roomRef.current === activeRoom && !inFlight.current) {
          publishGame(cloneState(activeRoom.state));
        }
      }
    });

    updateQueue.current = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async function leaveRoom(silent = false): Promise<void> {
    window.clearInterval(pollTimer.current);
    pollTimer.current = undefined;

    const activeRoom = roomRef.current;
    publishRoom(null);

    if (activeRoom?.channel) {
      try {
        await getSupabaseClient().removeChannel(activeRoom.channel);
      } catch (error) {
        notify(`Could not disconnect from the room: ${errorMessage(error)}`);
      }
    }

    if (silent) return;

    try {
      localStorage.removeItem(LAST_ROOM_KEY);
    } catch {
      notify("Could not clear the saved room from browser storage.");
    }

    window.history.replaceState(null, "", window.location.pathname);
    publishGame(loadLocalState());
    setDrawView({ type: "empty" });
    setRoomStatus(null);
  }

  async function joinRoom(rawCode: string): Promise<void> {
    const code = rawCode.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(code)) {
      notify("Room code: 3–40 characters, lowercase letters, digits or hyphens (e.g. session-a).");
      return;
    }

    let client;
    try {
      client = getSupabaseClient();
    } catch (error) {
      setConnection({ kind: "err", message: errorMessage(error) });
      return;
    }

    await leaveRoom(true);
    setConnection({ kind: "warn", message: `Connecting to room "${code}"…` });

    try {
      const clientToken = getRoomClientToken(code);
      const { data, error } = await client.rpc("join_room", {
        p_code: code,
        p_initial: toJson(createFreshState()),
        p_client_token: clientToken,
        p_city: joinCity,
      });
      if (error) throw new Error(error.message);
      if (data.role !== "facilitator" && data.role !== "group_leader") {
        throw new Error("The room returned an invalid role. Check the Supabase role setup.");
      }
      if (
        (data.role === "group_leader" &&
          (!Number.isInteger(data.city) || data.city === null || data.city < 0 || data.city >= 5)) ||
        (data.role === "facilitator" && data.city !== null)
      ) {
        throw new Error("The room returned an invalid city assignment.");
      }

      let joinedState = normalizeState(data.state);
      let joinedVersion = data.version;
      let exploreDeckReady = !needsExploreDeckMigration(data.state);

      if (data.role === "facilitator" && !exploreDeckReady) {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          const migratedState = cloneState(joinedState);
          migratedState.draws = [];
          recordActivity(migratedState, "Explore deck updated to Appendix 9.1");

          const { data: savedVersion, error: saveError } = await client.rpc("save_room", {
            p_code: code,
            p_client_token: clientToken,
            p_expected_version: joinedVersion,
            p_state: toJson(migratedState),
          });
          if (saveError) throw new Error(`Could not update the room's Explore deck: ${saveError.message}`);

          if (savedVersion !== null && savedVersion !== undefined) {
            joinedState = migratedState;
            joinedVersion = savedVersion;
            exploreDeckReady = true;
            break;
          }

          const { data: latest, error: pullError } = await client.rpc("get_room", {
            p_code: code,
            p_client_token: clientToken,
          });
          if (pullError) throw new Error(pullError.message);
          if (!latest) throw new Error("The room no longer exists.");

          joinedState = normalizeState(latest.state);
          joinedVersion = latest.version;
          exploreDeckReady = !needsExploreDeckMigration(latest.state);
          if (exploreDeckReady) break;
        }

        if (!exploreDeckReady) {
          throw new Error("The room changed while updating its Explore deck. Please join again.");
        }
      }

      const joinedRoom: RoomSession = {
        code,
        clientToken,
        role: data.role,
        city: data.city,
        state: joinedState,
        version: joinedVersion,
        live: false,
        channel: null,
        exploreDeckReady,
      };
      publishRoom(joinedRoom);
      publishGame(cloneState(joinedRoom.state));
      if (joinedRoom.city !== null) {
        setJoinCity(joinedRoom.city);
        setAdjustCity(joinedRoom.city);
        setExploreCity(joinedRoom.city);
        setCrisisCity(joinedRoom.city);
      }
      setRoomCode(code);
      setDrawView({ type: "empty" });
      setRoomStatus(joinedRoom);

      joinedRoom.channel = client
        .channel(`eco-city:${code}`, { config: { broadcast: { self: false } } })
        .on("broadcast", { event: "changed" }, ({ payload }) => {
          if (
            roomRef.current === joinedRoom &&
            payload &&
            typeof payload.version === "number" &&
            payload.version > joinedRoom.version
          ) {
            void syncRef.current();
          }
        })
        .subscribe((status) => {
          if (roomRef.current !== joinedRoom) return;
          joinedRoom.live = status === "SUBSCRIBED";
          setRoom({ ...joinedRoom });
          setRoomStatus(joinedRoom);
          if (joinedRoom.live) void syncRef.current();
        });
      setRoom({ ...joinedRoom });

      pollTimer.current = window.setInterval(async () => {
        if (roomRef.current !== joinedRoom || document.hidden) return;
        try {
          const { data: version, error: versionError } = await client.rpc(
            "get_room_version",
            { p_code: code, p_client_token: clientToken },
          );
          if (versionError) throw new Error(versionError.message);
          if (roomRef.current === joinedRoom && version > joinedRoom.version) {
            await syncRef.current();
          }
        } catch (error) {
          if (roomRef.current === joinedRoom) {
            setConnection({
              kind: "err",
              message: `Sync problem: ${errorMessage(error)} · retrying`,
            });
          }
        }
      }, POLL_INTERVAL);

      try {
        localStorage.setItem(LAST_ROOM_KEY, code);
      } catch {
        notify("Room joined, but the code could not be saved in browser storage.");
      }
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}?room=${encodeURIComponent(code)}`,
      );
    } catch (error) {
      publishRoom(null);
      setConnection({ kind: "err", message: `Could not join: ${errorMessage(error)}` });
    }
  }

  function copyJoinLink() {
    const code = (roomRef.current?.code ?? roomCode).trim().toLowerCase();
    if (!code) {
      notify("Type a room code first.");
      return;
    }

    const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(code)}`;
    if (!navigator.clipboard) {
      window.prompt("Copy this join link:", url);
      return;
    }

    void navigator.clipboard
      .writeText(url)
      .then(() => notify(`Join link copied: ${url}`))
      .catch(() => window.prompt("Copy this join link:", url));
  }

  function handleReset() {
    if (roomRef.current) {
      const activeRoom = roomRef.current;
      if (activeRoom.role !== "facilitator") {
        notify("Only the facilitator can reset the shared game.");
        return;
      }
      if (
        !window.confirm(
          `Reset room "${activeRoom.code}" for EVERY device in it? All cities go back to zero.`,
        )
      ) {
        return;
      }

      void changeGame((draft) => {
        Object.assign(draft, createFreshState());
        recordActivity(draft, "Game reset by a supervisor");
      }).then((saved) => {
        if (saved) {
          setDrawView({ type: "empty" });
          notify("Room reset");
        }
      });
      return;
    }

    if (!window.confirm("Delete all saved local game data and start again with ZERO resources?")) {
      return;
    }

    const freshState = createFreshState();
    publishGame(freshState);
    if (!saveLocalState(freshState)) {
      notify("Could not save on this device. Check browser storage permissions.");
    }
    setDrawView({ type: "empty" });
  }

  async function drawCard() {
    if (!game.phase.startsWith("haze")) return;
    if (roomRef.current && !roomRef.current.exploreDeckReady) {
      notify("The facilitator needs to reconnect once to update the room's Explore deck.");
      return;
    }

    const city = roomRef.current?.role === "group_leader"
      ? roomRef.current.city ?? exploreCity
      : exploreCity;
    let selectedCard: ExploreCard | null = null;
    setDrawView({ type: "saving" });
    const saved = await changeGame((draft) => {
      const card = pickNextExploreCard(draft.cards, draft.draws.length);
      if (!card) return false;

      selectedCard = card;
      draft.draws.push({ city, card: card.id });
      recordActivity(
        draft,
        `${draft.cities[city].name} drew ${card.category}: ${card.name}`,
      );
    });

    if (!saved || !selectedCard) {
      setDrawView({
        type: "message",
        text: "The card was not drawn. Check the room connection and try again.",
      });
      return;
    }
    setDrawView({ type: "question", city, card: selectedCard });
  }

  async function claimReward() {
    if (drawView.type !== "answer") return;
    const { city, card } = drawView;
    if (roomRef.current?.role === "group_leader" && roomRef.current.city !== city) {
      notify("Group leaders can only claim rewards for their assigned city.");
      return;
    }
    setDrawView({ type: "saving" });
    let rewardMessage = "";
    let rewardRecipient = "";
    const exploreBonusResource = gameData.R[Math.floor(Math.random() * gameData.R.length)];
    const saved = await changeGame((draft) => {
      const target = draft.cities[city];
      rewardRecipient = target.name;

      if (card.rewardMode === "lowest") {
        const lowestAmount = Math.min(...gameData.R.map((resource) => target.stock[resource]));
        const lowestResources = gameData.R.filter(
          (resource) => target.stock[resource] === lowestAmount,
        );
        const resource = lowestResources[Math.floor(Math.random() * lowestResources.length)];
        target.stock[resource] += 1;
        rewardMessage = `+1 ${resource}`;
      } else if (card.rewardMode === "random") {
        const resource = gameData.R[Math.floor(Math.random() * gameData.R.length)];
        target.stock[resource] += 1;
        rewardMessage = `+1 ${resource}`;
      } else if (card.qty < 0) {
        const deducted = Math.min(Math.abs(card.qty), target.stock[card.resource]);
        target.stock[card.resource] -= deducted;
        rewardMessage = deducted ? `-${deducted} ${card.resource}` : `no ${card.resource} to deduct`;
      } else if (card.qty > 0) {
        target.stock[card.resource] += card.qty;
        rewardMessage = `+${card.qty} ${card.resource}`;
      } else {
        rewardMessage = "no resources awarded";
      }

      if (
        target.pendingExploreBonus &&
        (card.category === "Brain Challenge" || card.category === "Fun Task")
      ) {
        target.stock[exploreBonusResource] += 1;
        target.pendingExploreBonus = false;
        rewardMessage += `, +1 ${exploreBonusResource} Zero-Waste bonus`;
      }

      recordActivity(draft, `${target.name}: ${rewardMessage} (${card.name})`);
    });
    setDrawView({
      type: "message",
      text: saved
        ? card.category === "Resource"
          ? `${rewardRecipient} was awarded ${card.qty} ${card.resource}.`
          : `Card resolved: ${rewardMessage}.`
        : "Card effect was not saved. Check room sync or browser storage, then retry.",
    });
  }

  function completeDevelopProject(
    cityIndex: number,
    project: DevelopProject,
    collaborationTaskCompleted: boolean,
  ) {
    if (roomRef.current?.role === "facilitator") {
      notify("Group leaders complete projects for their assigned city.");
      return;
    }
    if (
      roomRef.current?.role === "group_leader" &&
      roomRef.current.city !== cityIndex
    ) {
      notify("Group leaders can only develop a project for their assigned city.");
      return;
    }

    const city = gameRef.current.cities[cityIndex];
    if (city.developed) {
      notify("Each city can complete only one Develop Card.");
      return;
    }
    if (!projectsForCity(cityIndex).some((offer) => offer.id === project.id)) {
      notify("That project is not offered to this city.");
      return;
    }
    const canAfford = gameData.R.every(
      (resource) => city.stock[resource] >= (project.cost[resource] ?? 0),
    );
    if (!canAfford) {
      notify("This city does not have enough resources for the project cost.");
      return;
    }

    const randomBonusResource = gameData.R[Math.floor(Math.random() * gameData.R.length)];
    void changeGame((draft) => {
      const target = draft.cities[cityIndex];
      if (target.developed || !projectsForCity(cityIndex).some((offer) => offer.id === project.id)) {
        return false;
      }
      if (
        !gameData.R.every(
          (resource) => target.stock[resource] >= (project.cost[resource] ?? 0),
        )
      ) {
        return false;
      }

      for (const resource of gameData.R) {
        target.stock[resource] -= project.cost[resource] ?? 0;
        target.stock[resource] += project.reward[resource] ?? 0;
      }

      let immediateBonus = "";
      if (collaborationTaskCompleted && project.bonus.type === "resource") {
        target.stock[project.bonus.resource] += project.bonus.amount;
        immediateBonus = ` +${project.bonus.amount} ${project.bonus.resource}`;
      } else if (collaborationTaskCompleted && project.bonus.type === "randomResource") {
        target.stock[randomBonusResource] += 1;
        immediateBonus = ` +1 random resource (${randomBonusResource})`;
      }

      target.developed = true;
      target.developedProject = project.id;
      target.pendingExploreBonus =
        collaborationTaskCompleted && project.bonus.type === "nextExploreRandom";
      target.pendingForcedTrade =
        collaborationTaskCompleted && project.bonus.type === "forcedTradeNextClear";
      const deferredBonus =
        collaborationTaskCompleted && project.bonus.type === "nextExploreRandom"
          ? " · +1 random resource on the next successful Explore challenge"
          : collaborationTaskCompleted && project.bonus.type === "forcedTradeNextClear"
            ? " · non-refusable 1-for-1 trade available next Clear Sky"
            : "";
      recordActivity(
        draft,
        `${target.name} completed ${project.name}: paid ${resourceSummary(project.cost)}, gained ${resourceSummary(project.reward)}${immediateBonus}${deferredBonus}${collaborationTaskCompleted ? " · collaboration task completed" : ""}`,
      );
    }).then((saved) => {
      notify(
        saved
          ? `${project.name} completed. The project costs and rewards were applied.`
          : "Project not completed. It may already be used or the city may no longer afford it.",
      );
    });
  }

  function addExploreCard() {
    if (roomRef.current?.role === "group_leader") {
      notify("Only the facilitator can manage shared Explore Cards.");
      return;
    }
    const name = newCardName.trim();
    const task = newCardTask.trim();
    const answer = newCardAnswer.trim();
    const qty = Number(newCardQty);
    if (!name || !task || !Number.isInteger(qty) || qty < 0) {
      notify("Enter a card name, challenge and valid reward.");
      return;
    }

    const id = `E${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    void changeGame((draft) => {
      if (draft.cards.some((card) => card.id === id)) return false;
      draft.cards.push({
        id,
        name,
        task,
        answer,
        resource: newCardResource,
        qty,
        category: "Custom",
      });
      recordActivity(draft, `Explore card added: ${name}`);
    }).then((saved) => {
      if (!saved) return;
      setNewCardName("");
      setNewCardTask("");
      setNewCardAnswer("");
      notify("Explore card added");
    });
  }

  function removeExploreCard(card: ExploreCard) {
    if (roomRef.current?.role === "group_leader") {
      notify("Only the facilitator can manage shared Explore Cards.");
      return;
    }
    if (!window.confirm(`Remove Explore Card: ${card.name}?`)) return;
    void changeGame((draft) => {
      const count = draft.cards.length;
      draft.cards = draft.cards.filter((item) => item.id !== card.id);
      if (draft.cards.length === count) return false;
      recordActivity(draft, `Explore card removed: ${card.name}`);
    });
  }

  function applyResourceAdjustment() {
    const cityIndex = roomRef.current?.role === "group_leader"
      ? roomRef.current.city ?? adjustCity
      : adjustCity;
    const amount = Number(adjustAmount);
    if (!Number.isInteger(amount) || amount === 0) {
      notify("Enter a non-zero whole number.");
      return;
    }

    const city = game.cities[cityIndex];
    if (city.stock[adjustResource] + amount < 0) {
      notify("Not enough resources.");
      return;
    }

    void changeGame((draft) => {
      const target = draft.cities[cityIndex];
      if (target.stock[adjustResource] + amount < 0) return false;
      target.stock[adjustResource] += amount;
      const reason = adjustReason.trim() || "Manual adjustment";
      recordActivity(
        draft,
        `${target.name}: ${amount > 0 ? "+" : ""}${amount} ${adjustResource} (${reason})`,
      );
    }).then((saved) => {
      if (saved) setAdjustReason("");
      else notify("Not applied: not enough resources.");
    });
  }

  function transferResources() {
    if (roomRef.current?.role === "group_leader") {
      notify("Only the facilitator can manage shared trades.");
      return;
    }
    if (!tradingIsOpen(game.phase)) return;
    const amount = Number(tradeQty);
    if (tradeFrom === tradeTo || !Number.isInteger(amount) || amount < 1) {
      notify("Choose two different cities and a valid quantity.");
      return;
    }
    if (!tradeAgreed) {
      notify("Both teams must agree.");
      return;
    }
    if (game.cities[tradeFrom].stock[tradeResource] < amount) {
      notify("Sending city does not have enough cards.");
      return;
    }

    void changeGame((draft) => {
      const from = draft.cities[tradeFrom];
      const to = draft.cities[tradeTo];
      if (!tradingIsOpen(draft.phase) || from.stock[tradeResource] < amount) {
        return false;
      }
      from.stock[tradeResource] -= amount;
      to.stock[tradeResource] += amount;
      recordActivity(draft, `${from.name} → ${to.name}: ${amount} ${tradeResource}`);
    }).then((saved) => {
      if (saved) {
        setTradeAgreed(false);
        notify("Trade recorded");
      } else {
        notify("Trade not recorded: the sending city no longer has enough, or trading is closed.");
      }
    });
  }

  function recordForcedProjectTrade(
    sourceIndex: number,
    targetIndex: number,
    receivedResource: Resource,
    givenResource: Resource,
  ) {
    if (roomRef.current?.role === "group_leader") {
      notify("Only the overall supervisor can record project trades.");
      return;
    }
    if (!tradingIsOpen(game.phase)) {
      notify("This collaboration trade is available during Clear Sky.");
      return;
    }
    if (
      sourceIndex === targetIndex ||
      receivedResource === givenResource ||
      !game.cities[sourceIndex]?.pendingForcedTrade
    ) {
      notify("Choose a different team and two different resource types.");
      return;
    }
    if (
      game.cities[targetIndex].stock[receivedResource] < 1 ||
      game.cities[sourceIndex].stock[givenResource] < 1
    ) {
      notify("The teams no longer have the selected resources available.");
      return;
    }

    void changeGame((draft) => {
      const source = draft.cities[sourceIndex];
      const target = draft.cities[targetIndex];
      if (
        !tradingIsOpen(draft.phase) ||
        !source.pendingForcedTrade ||
        sourceIndex === targetIndex ||
        receivedResource === givenResource ||
        target.stock[receivedResource] < 1 ||
        source.stock[givenResource] < 1
      ) {
        return false;
      }

      target.stock[receivedResource] -= 1;
      source.stock[receivedResource] += 1;
      source.stock[givenResource] -= 1;
      target.stock[givenResource] += 1;
      source.pendingForcedTrade = false;
      recordActivity(
        draft,
        `${source.name} used Better Public Transport bonus: received 1 ${receivedResource} from ${target.name} and gave 1 ${givenResource}`,
      );
    }).then((saved) => {
      notify(
        saved
          ? "Non-refusable project trade recorded."
          : "Project trade not recorded; check the phase, bonus status, and resource amounts.",
      );
    });
  }

  function saveCrisisRequirement() {
    if (roomRef.current?.role === "group_leader") {
      notify("Only the facilitator can change final crisis requirements.");
      return;
    }
    const amount = Number(crisisQty);
    if (!Number.isInteger(amount) || amount < 0) {
      notify("Enter a valid quantity.");
      return;
    }

    void changeGame((draft) => {
      const city = draft.cities[crisisCity];
      if (amount === 0) delete city.needs[crisisResource];
      else city.needs[crisisResource] = amount;
      recordActivity(draft, `${city.name} crisis requirement: ${crisisResource} ${amount}`);
    }).then((saved) => saved && notify("Requirement saved"));
  }

  function setFloodEmergency(active: boolean) {
    if (roomRef.current?.role === "group_leader") {
      notify("Only the overall supervisor can manage emergencies.");
      return;
    }

    void changeGame((draft) => {
      const emergencies = getEmergencyState(draft);
      if (emergencies.floodActive === active) return false;

      if (active && !emergencies.floodApplied) {
        emergencies.floodLosses = draft.cities.flatMap((city, cityIndex) => {
          const losses: Array<{ city: number; resource: Resource; amount: number }> = [];
          if (city.stock.Water >= 2) {
            city.stock.Water -= 2;
            losses.push({ city: cityIndex, resource: "Water", amount: 2 });
          } else {
            let remaining = 2;
            const resourcesByStock = gameData.R
              .map((resource, order) => ({
                resource,
                amount: city.stock[resource],
                order,
              }))
              .filter((entry) => entry.amount > 0)
              .sort((first, second) => second.amount - first.amount || first.order - second.order);

            for (const entry of resourcesByStock) {
              const amount = Math.min(remaining, entry.amount);
              city.stock[entry.resource] -= amount;
              losses.push({ city: cityIndex, resource: entry.resource, amount });
              remaining -= amount;
              if (remaining === 0) break;
            }
          }

          const lossSummary = losses.map(({ amount, resource }) => `${amount} ${resource}`).join(" + ");
          recordActivity(
            draft,
            lossSummary
              ? `Flood Emergency: ${city.name} lost ${lossSummary}`
              : `Flood Emergency: ${city.name} had no resources to lose`,
          );
          return losses;
        });
        emergencies.floodApplied = true;
      }

      emergencies.floodActive = active;
      draft.emergencies = emergencies;
      recordActivity(draft, `Flood Emergency ${active ? "activated" : "deactivated"}`);
    }).then((saved) => {
      if (saved) notify(`Flood Emergency ${active ? "activated" : "deactivated"}`);
    });
  }

  function setEndOfWorldEmergency(active: boolean) {
    if (roomRef.current?.role === "group_leader") {
      notify("Only the overall supervisor can manage emergencies.");
      return;
    }

    void changeGame((draft) => {
      const emergencies = getEmergencyState(draft);
      if (emergencies.endOfWorldActive === active) return false;
      emergencies.endOfWorldActive = active;
      draft.emergencies = emergencies;
      if (active) {
        draft.cities.forEach((city) => {
          city.approved = false;
        });
      }
      recordActivity(draft, `The End of the World ${active ? "activated" : "deactivated"}`);
    }).then((saved) => {
      if (saved) notify(`The End of the World ${active ? "activated" : "deactivated"}`);
    });
  }

  function changePhase(phase: GamePhase) {
    if (roomRef.current?.role === "group_leader") {
      notify("Only the facilitator can change the game phase.");
      return;
    }
    void changeGame((draft) => {
      if (draft.phase === phase) return false;
      draft.phase = phase;
      recordActivity(draft, `Phase: ${gameData.phases[phase][0]}`);
    }).then((saved) => saved && notify("Phase changed"));
  }

  function approveExplanation(cityIndex: number, approved: boolean) {
    if (
      roomRef.current?.role === "group_leader" &&
      roomRef.current.city !== cityIndex
    ) {
      notify("Group leaders can only verify their assigned city's explanation.");
      return;
    }
    void changeGame((draft) => {
      const city = draft.cities[cityIndex];
      city.approved = approved;
      recordActivity(
        draft,
        `${city.name} explanation ${approved ? "approved" : "unapproved"}`,
      );
    });
  }

  function changeCityResource(cityIndex: number, resource: Resource, amount: number) {
    if (
      roomRef.current?.role === "group_leader" &&
      roomRef.current.city !== cityIndex
    ) {
      notify("Group leaders can only edit their assigned city's resources.");
      return;
    }
    void changeGame((draft) => {
      const city = draft.cities[cityIndex];
      if (city.stock[resource] + amount < 0) return false;
      city.stock[resource] += amount;
      recordActivity(
        draft,
        `${city.name}: ${amount > 0 ? "+" : ""}${amount} ${resource} (manual button)`,
      );
    });
  }

  useEffect(() => {
    const onVisibilityChange = () => {
      if (!document.hidden) void syncRef.current();
    };
    const onOnline = () => void syncRef.current();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  useEffect(() => {
    let savedRoom = "";
    try {
      savedRoom =
        new URLSearchParams(window.location.search).get("room") ??
        localStorage.getItem(LAST_ROOM_KEY) ??
        "";
    } catch {
      savedRoom = new URLSearchParams(window.location.search).get("room") ?? "";
    }

    if (savedRoom) {
      setRoomCode(savedRoom);
      void joinRoom(savedRoom);
    }
  }, []);

  useEffect(
    () => () => {
      window.clearTimeout(toastTimer.current);
      window.clearInterval(pollTimer.current);
      const activeRoom = roomRef.current;
      if (activeRoom?.channel) {
        try {
          void getSupabaseClient().removeChannel(activeRoom.channel);
        } catch {
          // The client may not have been initialized if no room was joined.
        }
      }
    },
    [],
  );

  const phaseInfo = gameData.phases[game.phase];
  const emergencies = getEmergencyState(game);
  const activeEmergencyKeys = [
    ...(emergencies.floodActive ? ["flood"] : []),
    ...(emergencies.endOfWorldActive ? ["end-of-world"] : []),
  ];
  const activeEmergencySignature = activeEmergencyKeys.join("|");
  const developCityIndex =
    room?.role === "group_leader" && room.city !== null ? room.city : exploreCity;
  const leaderCity =
    room?.role === "group_leader" && room.city !== null
      ? game.cities[room.city]
      : undefined;
  const leaderFloodLosses =
    room?.role === "group_leader" && room.city !== null
      ? emergencies.floodLosses.filter((loss) => loss.city === room.city)
      : [];
  const isEmergencyPopupVisible =
    room?.role === "group_leader" &&
    activeEmergencySignature !== "" &&
    activeEmergencySignature !== dismissedEmergencySignature;

  useEffect(() => {
    if (!activeEmergencySignature) setDismissedEmergencySignature("");
  }, [activeEmergencySignature]);

  return (
    <>
      <header>
        <div className="brand">
          <span className="mark">✳</span>
          <div>
            <strong>ECO CITY SURVIVAL</strong>
            <small>EARTHLINK NTU · EARTH HOUR</small>
          </div>
        </div>
        <div className="header-right">
          <span id="connection" className="status">
            {room?.live ? `LIVE · ${room.code.toUpperCase()}` : connection.kind === "err" ? "SYNC PROBLEM" : connection.kind === "warn" ? "RECONNECTING…" : "LOCAL · THIS DEVICE"}
          </span>
          <button
            className="ghost small"
            disabled={room?.role === "group_leader"}
            onClick={handleReset}
          >
            Reset all data
          </button>
        </div>
      </header>

      <main>
        <RoomBar
          connection={connection}
          room={room}
          cities={game.cities}
          joinCity={joinCity}
          onJoinCityChange={setJoinCity}
          roomCode={roomCode}
          onRoomCodeChange={setRoomCode}
          onJoin={() => void joinRoom(roomCode)}
          onCopy={copyJoinLink}
          onLeave={() => {
            if (window.confirm("Leave this room? The shared game keeps running for everyone else.")) {
              void leaveRoom();
            }
          }}
        />

        {room?.role === "group_leader" && activeEmergencySignature && (
          <div className="emergency-active-banner" role="status">
            <strong>Active emergency:</strong>{" "}
            {activeEmergencyKeys
              .map((key) => key === "flood" ? "Flood Emergency" : "The End of the World")
              .join(" · ")}
            <button className="ghost" onClick={() => setDismissedEmergencySignature("")}>
              View alert
            </button>
          </div>
        )}

        {leaderCity && (
          <section className="card leader-resources" aria-label="Your city's available resources">
            <div className="section-head">
              <div>
                <p className="eyebrow">YOUR ASSIGNED CITY</p>
                <h2>{leaderCity.name} · Available resources</h2>
              </div>
              <p className="muted">Current totals update as the room syncs.</p>
            </div>
            <div className="leader-resource-grid">
              {gameData.R.map((resource, index) => (
                <div className="leader-resource" key={resource}>
                  <span>
                    {gameData.ICON[index]} {resource}
                  </span>
                  <strong>{leaderCity.stock[resource]}</strong>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="intro">
          <div>
            <p className="eyebrow">SUPERVISOR CONTROL CENTRE</p>
            <h1>
              Build a city.
              <br />
              <em>Protect its future.</em>
            </h1>
            <p>
              Manage resources, explore opportunities and help five cities survive their
              environmental crises.
            </p>
          </div>
          <div className="phase-box">
            <div className="eyebrow">CURRENT GAME PHASE</div>
            <h2>{phaseInfo[0]}</h2>
            <p>{phaseInfo[1]}</p>
            <div className="phase-actions">
              {(Object.keys(gameData.phases) as GamePhase[]).map((phase) => (
                <button
                  aria-pressed={game.phase === phase}
                  className={game.phase === phase ? "selected" : ""}
                  disabled={room?.role === "group_leader"}
                  key={phase}
                  onClick={() => changePhase(phase)}
                >
                  {phase === "haze1"
                    ? "Haze 1"
                    : phase === "clear1"
                      ? "Clear 1"
                      : phase === "haze2"
                        ? "Haze 2"
                        : "Final"}
                </button>
              ))}
            </div>
            <small>
              {room?.role === "group_leader"
                ? "The facilitator controls the game phase."
                : "Only the overall facilitator should change phases."}
            </small>
          </div>
        </section>

        <nav className="tabs" aria-label="Sections">
          {tabs.map(([key, label]) => (
            <button
              className={activeTab === key ? "active" : ""}
              key={key}
              onClick={() => setActiveTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>

        {activeTab === "dashboard" && (
          <section className="panel active">
            <div className="section-head">
              <div>
                <p className="eyebrow">ALL FIVE CITIES</p>
                <h2>Resource overview</h2>
              </div>
              <p className="muted">
                {room?.role === "group_leader"
                  ? `You manage ${game.cities[room.city ?? 0]?.name ?? "your assigned city"}. Other cities are view-only.`
                  : "All cities start with 0. Tap + or − to adjust cards."}
              </p>
            </div>
            <div className="city-grid">
              {game.cities.map((city, cityIndex) => (
                <article className="city-card" key={city.id}>
                  <p className="eyebrow">GROUP {city.id + 1}</p>
                  <h3>{city.name}</h3>
                  {gameData.R.map((resource, resourceIndex) => (
                    <div className="resource" key={resource}>
                      <span>
                        {gameData.ICON[resourceIndex]} {resource}
                      </span>
                      <span className="counter">
                        <button
                          aria-label={`Remove one ${resource} from ${city.name}`}
                          disabled={
                            city.stock[resource] === 0 ||
                            (room?.role === "group_leader" && room.city !== cityIndex)
                          }
                          onClick={() => changeCityResource(cityIndex, resource, -1)}
                        >
                          −
                        </button>
                        <b>{city.stock[resource]}</b>
                        <button
                          aria-label={`Add one ${resource} to ${city.name}`}
                          disabled={room?.role === "group_leader" && room.city !== cityIndex}
                          onClick={() => changeCityResource(cityIndex, resource, 1)}
                        >
                          +
                        </button>
                      </span>
                    </div>
                  ))}
                </article>
              ))}
            </div>
            <p className="muted">
              {room
                ? "Room changes are saved and synchronized for everyone."
                : "Tap + / − directly on each city card. All changes are saved in this browser."}
            </p>
            <div className="card editor">
              <div>
                <h3>Update resources</h3>
                <p className="muted">Use after a completed challenge or to correct a count.</p>
              </div>
              <div className="form-grid">
                <label>
                  City
                  <select
                    value={room?.role === "group_leader" ? room.city ?? 0 : adjustCity}
                    disabled={room?.role === "group_leader"}
                    onChange={(event) => setAdjustCity(Number(event.target.value))}
                  >
                    {cityOptions(game.cities)}
                  </select>
                </label>
                <label>
                  Resource
                  <select
                    value={adjustResource}
                    onChange={(event) => setAdjustResource(readResource(event.target.value))}
                  >
                    {gameData.R.map((resource) => (
                      <option key={resource}>{resource}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Change (+ / −)
                  <input
                    type="number"
                    step="1"
                    value={adjustAmount}
                    onChange={(event) => setAdjustAmount(event.target.value)}
                  />
                </label>
                <label>
                  Reason
                  <input
                    value={adjustReason}
                    placeholder="e.g. Completed challenge"
                    onChange={(event) => setAdjustReason(event.target.value)}
                  />
                </label>
              </div>
              <button className="primary" onClick={applyResourceAdjustment}>
                Apply change
              </button>
            </div>
          </section>
        )}

        {activeTab === "explore" && (
          <section className="panel active">
            <ExplorePanel
              game={game}
              cityIndex={exploreCity}
              setCityIndex={setExploreCity}
              drawView={drawView}
              onDraw={drawCard}
              onContinue={() => {
                if (drawView.type === "question") {
                  setDrawView({ ...drawView, type: "answer" });
                }
              }}
              onDiscard={() => setDrawView({ type: "message", text: "Card closed without reward." })}
              onClaim={() => void claimReward()}
              cardName={newCardName}
              setCardName={setNewCardName}
              cardTask={newCardTask}
              setCardTask={setNewCardTask}
              cardAnswer={newCardAnswer}
              setCardAnswer={setNewCardAnswer}
              cardResource={newCardResource}
              setCardResource={setNewCardResource}
              cardQty={newCardQty}
              setCardQty={setNewCardQty}
              onAddCard={addExploreCard}
              onRemoveCard={removeExploreCard}
              isGroupLeader={room?.role === "group_leader"}
              exploreDeckReady={room?.exploreDeckReady ?? true}
            />
            <DevelopCards
              city={game.cities[developCityIndex] ?? game.cities[0]}
              cityIndex={developCityIndex}
              canComplete={room === null || room?.role === "group_leader"}
              onComplete={(project, taskCompleted) =>
                completeDevelopProject(developCityIndex, project, taskCompleted)
              }
            />
          </section>
        )}

        {activeTab === "trade" && (
          <section className="panel active">
            <div className="section-head">
              <div>
                <p className="eyebrow">CLEAR SKY PHASE</p>
                <h2>Exchange resources</h2>
              </div>
              <p className="muted">Both cities must agree to the trade.</p>
            </div>
            <div className="card">
              {room?.role === "group_leader" ? (
                <>
                  <div className="notice">
                    Only the facilitator can manage shared trades between cities.
                  </div>
                  {room.city !== null && game.cities[room.city]?.pendingForcedTrade && (
                    <p className="notice">
                      Your Better Public Transport bonus is ready. During the next Clear Sky,
                      ask the overall supervisor to record your non-refusable 1-for-1 trade.
                    </p>
                  )}
                </>
              ) : (
                <>
                  <ForcedProjectTrades
                    game={game}
                    phase={game.phase}
                    onTrade={recordForcedProjectTrade}
                  />
                  <div className="notice">
                    {tradingIsOpen(game.phase)
                      ? "Trading is open. Both supervisors can check city resources above."
                      : "Trading is locked outside Clear Sky and Final Crisis phases."}
                  </div>
                  <div className="form-grid">
                    <label>
                      From city
                      <select value={tradeFrom} onChange={(event) => setTradeFrom(Number(event.target.value))}>
                        {cityOptions(game.cities)}
                      </select>
                    </label>
                    <label>
                      To city
                      <select value={tradeTo} onChange={(event) => setTradeTo(Number(event.target.value))}>
                        {cityOptions(game.cities)}
                      </select>
                    </label>
                    <label>
                      Resource
                      <select
                        value={tradeResource}
                        onChange={(event) => setTradeResource(readResource(event.target.value))}
                      >
                        {gameData.R.map((resource) => (
                          <option key={resource}>{resource}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Quantity
                      <input
                        type="number"
                        min="1"
                        value={tradeQty}
                        onChange={(event) => setTradeQty(event.target.value)}
                      />
                    </label>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={tradeAgreed}
                      onChange={(event) => setTradeAgreed(event.target.checked)}
                    />
                    Both teams have agreed to this transfer.
                  </label>
                  <button
                    className="primary"
                    disabled={!tradingIsOpen(game.phase)}
                    onClick={transferResources}
                  >
                    Confirm resource transfer
                  </button>
                </>
              )}
            </div>
          </section>
        )}

        {activeTab === "crisis" && (
          <section className="panel active">
            <div className="section-head">
              <div>
                <p className="eyebrow">FINAL ROUND</p>
                <h2>Can your city survive?</h2>
              </div>
              <p className="muted">
                Check required resources and listen to each team's explanation.
              </p>
            </div>
            {room?.role !== "group_leader" && (
              <div className="card emergency-controls">
                <h3>Global emergency controls</h3>
                <p className="muted">
                  Only the overall supervisor can activate or deactivate these emergencies.
                </p>
                <label className="emergency-toggle">
                  <input
                    type="checkbox"
                    checked={emergencies.floodActive}
                    onChange={(event) => setFloodEmergency(event.target.checked)}
                  />
                  <span>
                    <strong>Emergency 1: Flood Emergency</strong>
                    <small>
                      Apply the flood resource loss to every city once when activated.
                    </small>
                  </span>
                </label>
                {emergencies.floodApplied && (
                  <p className="muted">
                    Flood losses have already been applied and will not be repeated.
                  </p>
                )}
                <label className="emergency-toggle">
                  <input
                    type="checkbox"
                    checked={emergencies.endOfWorldActive}
                    onChange={(event) => setEndOfWorldEmergency(event.target.checked)}
                  />
                  <span>
                    <strong>Emergency 2: The End of the World</strong>
                    <small>
                      Require every city to have at least 1 card of each resource.
                    </small>
                  </span>
                </label>
              </div>
            )}
            <div className="crisis-grid">
              {game.cities.map((city, cityIndex) => {
                const required = gameData.R.flatMap((resource) => {
                  const amount = Math.max(
                    city.needs[resource] ?? 0,
                    emergencies.endOfWorldActive ? 1 : 0,
                  );
                  return amount > 0 ? [[resource, amount] as const] : [];
                });
                const met = required.every(([resource, amount]) => city.stock[resource] >= amount);

                return (
                  <article className="card" key={city.id}>
                    <p className="eyebrow">{city.name} · CRISIS</p>
                    <h3>{city.crisisName}</h3>
                    {required.length ? (
                      required.map(([resource, amount]) => (
                        <div className="req" key={resource}>
                          <span>
                            {resource}: {amount} needed
                          </span>
                          <b className={city.stock[resource] >= amount ? "pass" : "fail"}>
                            {city.stock[resource]} / {amount}
                          </b>
                        </div>
                      ))
                    ) : (
                      <p className="muted">No requirements set yet.</p>
                    )}
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={city.approved}
                        disabled={
                          game.phase !== "final" ||
                          required.length === 0 ||
                          !met ||
                          (room?.role === "group_leader" && room.city !== cityIndex)
                        }
                        onChange={(event) =>
                          approveExplanation(cityIndex, event.target.checked)
                        }
                      />
                      Supervisor verified explanation
                    </label>
                  </article>
                );
              })}
            </div>
            {room?.role === "group_leader" ? (
              <div className="card notice">Only the facilitator can set final crisis requirements.</div>
            ) : (
              <div className="card editor">
                <h3>Set final crisis requirements</h3>
                <p className="muted">
                  The organiser can enter the required amount for each city when the Crisis Cards
                  are finalised.
                </p>
                <div className="form-grid">
                  <label>
                    City
                    <select
                      value={crisisCity}
                      onChange={(event) => setCrisisCity(Number(event.target.value))}
                    >
                      {cityOptions(game.cities)}
                    </select>
                  </label>
                  <label>
                    Resource
                    <select
                      value={crisisResource}
                      onChange={(event) => setCrisisResource(readResource(event.target.value))}
                    >
                      {gameData.R.map((resource) => (
                        <option key={resource}>{resource}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Required amount
                    <input
                      type="number"
                      min="0"
                      value={crisisQty}
                      onChange={(event) => setCrisisQty(event.target.value)}
                    />
                  </label>
                </div>
                <button className="primary" onClick={saveCrisisRequirement}>
                  Save requirement
                </button>
              </div>
            )}
          </section>
        )}

        {activeTab === "history" && (
          <section className="panel active">
            <div className="section-head">
              <div>
                <p className="eyebrow">TRANSPARENCY</p>
                <h2>Activity log</h2>
              </div>
            </div>
            <div className="card">
              {game.log.length ? (
                game.log.map((entry, index) => (
                  <div className="log-row" key={`${entry.time}-${index}`}>
                    {entry.msg}
                    <small>{entry.time}</small>
                  </div>
                ))
              ) : (
                <p className="muted">No activity yet. All resources start at zero.</p>
              )}
            </div>
          </section>
        )}

        <footer>
          Earthlink NTU · Eco City Survival
          <span>
            Designed for supervisors · Each room code is one live session shared by every device
            that joins it.
          </span>
        </footer>
      </main>

      {isEmergencyPopupVisible && leaderCity && (
        <div className="emergency-overlay">
          <section
            className="emergency-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="emergency-dialog-title"
          >
            <p className="eyebrow">SUPERVISOR ANNOUNCEMENT</p>
            <h2 id="emergency-dialog-title">Emergency update</h2>
            {emergencies.floodActive && (
              <article className="emergency-message">
                <h3>Emergency 1: Flood Emergency</h3>
                <p>
                  Severe flooding has put water resources at risk. Cities lose 2 Water. If
                  they have less than 2 Water, cards are deducted from the highest-stock
                  resource categories until exactly 2 cards are removed, if available.
                </p>
                {emergencies.floodApplied && (
                  <p className="notice">
                    {leaderFloodLosses.length > 0
                      ? `${leaderCity.name} lost ${leaderFloodLosses
                          .map((loss) => `${loss.amount} ${loss.resource}`)
                          .join(" + ")}${
                          leaderFloodLosses.reduce((total, loss) => total + loss.amount, 0) < 2
                            ? " because fewer than 2 cards were available."
                            : "."
                        }`
                      : `${leaderCity.name} had no resource cards available to lose.`}
                  </p>
                )}
              </article>
            )}
            {emergencies.endOfWorldActive && (
              <article className="emergency-message">
                <h3>Emergency 2: The End of the World</h3>
                <p>
                  To survive, your city needs at least 1 card of each of the 7 resource types.
                </p>
                <ul className="emergency-resource-list">
                  {gameData.R.map((resource) => {
                    const amount = leaderCity.stock[resource];
                    return (
                      <li key={resource}>
                        <span>{resource} ×1</span>
                        <strong className={amount >= 1 ? "pass" : "fail"}>
                          {amount >= 1 ? `${amount} · met` : `${amount} · missing`}
                        </strong>
                      </li>
                    );
                  })}
                </ul>
              </article>
            )}
            <button
              className="primary"
              onClick={() => setDismissedEmergencySignature(activeEmergencySignature)}
            >
              Close alert
            </button>
          </section>
        </div>
      )}

      <div id="toast" role="status" className={toast ? "visible" : ""}>
        {toast}
      </div>
    </>
  );
}

interface RoomBarProps {
  connection: ConnectionStatus;
  room: RoomSession | null;
  cities: City[];
  joinCity: number;
  onJoinCityChange: (index: number) => void;
  roomCode: string;
  onRoomCodeChange: (value: string) => void;
  onJoin: () => void;
  onCopy: () => void;
  onLeave: () => void;
}

function RoomBar({
  connection,
  room,
  cities,
  joinCity,
  onJoinCityChange,
  roomCode,
  onRoomCodeChange,
  onJoin,
  onCopy,
  onLeave,
}: RoomBarProps) {
  return (
    <section className="card room-bar" aria-label="Game room">
      <div className="room-status">
        <span className={`dot ${connection.kind}`} />
        <span>{connection.message}</span>
      </div>
      {!room && (
        <label className="room-city">
          Leader city (ignored for facilitator)
          <select
            value={joinCity}
            onChange={(event) => onJoinCityChange(Number(event.target.value))}
          >
            {cityOptions(cities)}
          </select>
        </label>
      )}
      <input
        value={roomCode}
        placeholder="Room code, e.g. session-a"
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        maxLength={40}
        onChange={(event) => onRoomCodeChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onJoin();
        }}
      />
      <button className="primary" onClick={onJoin}>
        Join room
      </button>
      <button onClick={onCopy}>Copy join link</button>
      {room && (
        <button className="ghost" onClick={onLeave}>
          Leave room
        </button>
      )}
    </section>
  );
}

interface ExplorePanelProps {
  game: GameState;
  cityIndex: number;
  setCityIndex: (index: number) => void;
  drawView: DrawView;
  onDraw: () => void;
  onContinue: () => void;
  onDiscard: () => void;
  onClaim: () => void;
  cardName: string;
  setCardName: (value: string) => void;
  cardTask: string;
  setCardTask: (value: string) => void;
  cardAnswer: string;
  setCardAnswer: (value: string) => void;
  cardResource: Resource;
  setCardResource: (value: Resource) => void;
  cardQty: string;
  setCardQty: (value: string) => void;
  onAddCard: () => void;
  onRemoveCard: (card: ExploreCard) => void;
  isGroupLeader: boolean;
  exploreDeckReady: boolean;
}

function ExplorePanel(props: ExplorePanelProps) {
  const {
    game,
    cityIndex,
    setCityIndex,
    drawView,
    onDraw,
    onContinue,
    onDiscard,
    onClaim,
    cardName,
    setCardName,
    cardTask,
    setCardTask,
    cardAnswer,
    setCardAnswer,
    cardResource,
    setCardResource,
    cardQty,
    setCardQty,
    onAddCard,
    onRemoveCard,
    isGroupLeader,
    exploreDeckReady,
  } = props;

  return (
    <>
      <div className="section-head">
        <div>
          <p className="eyebrow">HAZE PHASE</p>
          <h2>Explore a mystery card</h2>
        </div>
      </div>
      <div className="two-col explore-draw">
        <div className="card">
          <label>
            Exploring city
            <select
              value={cityIndex}
              disabled={isGroupLeader}
              onChange={(event) => setCityIndex(Number(event.target.value))}
            >
              {cityOptions(game.cities)}
            </select>
          </label>
          <p className="muted">
            Draw a random card. Ask the question first, press Continue to reveal the answer, then
            approve the reward.
          </p>
          <button
            className="primary"
            disabled={!game.phase.startsWith("haze") || !exploreDeckReady}
            onClick={onDraw}
          >
            Draw mystery card
          </button>
          {!exploreDeckReady && (
            <p className="notice">
              The facilitator needs to reconnect once to update the shared Explore deck.
            </p>
          )}
          {isGroupLeader && !game.phase.startsWith("haze") && (
            <p className="muted">Explore cards are available during Haze phases.</p>
          )}
        </div>
        <div className="card card-reveal">
          {drawView.type === "empty" && <span className="empty">{EMPTY_DRAW_MESSAGE}</span>}
          {drawView.type === "message" && <span className="empty">{drawView.text}</span>}
          {drawView.type === "saving" && <span className="empty">Drawing or resolving card…</span>}
          {drawView.type === "question" && (
            <div className="drawn">
              <span className="tag">{drawView.card.category ?? "EXPLORE"} · MYSTERY CARD</span>
              <h3>{drawView.card.name}</h3>
              <QuestionPrompt task={drawView.card.task} />
              {drawView.card.hint && (
                <p className="muted">
                  <b>Hint:</b> {drawView.card.hint}
                </p>
              )}
              <p className="muted">Ask the students first. The answer and reward are hidden.</p>
              <button className="primary" onClick={onContinue}>
                Continue · Show answer
              </button>
              <button className="ghost" onClick={onDiscard}>
                Close card
              </button>
            </div>
          )}
          {drawView.type === "answer" && (
            <div className="drawn">
              <span className="tag">SUPERVISOR · ANSWER</span>
              <h3>{drawView.card.name}</h3>
              <QuestionPrompt
                task={drawView.card.task}
                answer={drawView.card.answer}
                revealAnswer
              />
              {(() => {
                const multipleChoiceAnswer = parseMultipleChoiceAnswer(drawView.card.answer);
                return multipleChoiceAnswer ? (
                  multipleChoiceAnswer.explanation && (
                    <p style={{ whiteSpace: "pre-wrap" }}>
                      <b>Explanation:</b> {multipleChoiceAnswer.explanation}
                    </p>
                  )
                ) : (
                  <p style={{ whiteSpace: "pre-wrap" }}>
                    <b>Answer / notes:</b>{" "}
                    {drawView.card.answer ?? "Supervisor checks the response."}
                  </p>
                );
              })()}
              <p>
                <b>Reward:</b>{" "}
                {cardRewardDescription(drawView.card)}
              </p>
              <button className="primary" onClick={onClaim}>
                {drawView.card.category === "Blank" ? "Record blank card" : "Approve & apply effect"}
              </button>
              <button className="ghost" onClick={onDiscard}>
                Close without reward
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="card editor">
        <h3>Manage Explore Cards</h3>
        {isGroupLeader ? (
          <p className="notice">Only the facilitator can add or remove shared Explore Cards.</p>
        ) : (
          <>
            <div className="form-grid">
          <label>
            Card title
            <input
              placeholder="e.g. Save Water"
              value={cardName}
              onChange={(event) => setCardName(event.target.value)}
            />
          </label>
          <label>
            Challenge
            <input
              placeholder="Challenge instructions"
              value={cardTask}
              onChange={(event) => setCardTask(event.target.value)}
            />
          </label>
          <label>
            Answer / supervisor notes
            <input
              placeholder="Hidden until Continue"
              value={cardAnswer}
              onChange={(event) => setCardAnswer(event.target.value)}
            />
          </label>
          <label>
            Reward resource
            <select
              value={cardResource}
              onChange={(event) => setCardResource(readResource(event.target.value))}
            >
              {gameData.R.map((resource) => (
                <option key={resource}>{resource}</option>
              ))}
            </select>
          </label>
          <label>
            Reward amount
            <input
              type="number"
              min="0"
              value={cardQty}
              onChange={(event) => setCardQty(event.target.value)}
            />
          </label>
            </div>
            <button className="primary" onClick={onAddCard}>
              Add Explore Card
            </button>
          </>
        )}
        <div>
          <h4>Available cards ({game.cards.length})</h4>
          {exploreCardSections.map(([category, title]) => {
            const cards = game.cards.filter((card) => card.category === category);
            if (!cards.length) return null;

            return (
              <details className="explore-card-section" key={category}>
                <summary>
                  <span>{title}</span>
                  <span className="explore-card-count">{cards.length}</span>
                </summary>
                <div className="explore-card-list">
                  {cards.map((card) => (
                    <div className="log-row" key={card.id}>
                      <b>{card.name}</b> · {card.task}
                      <small>
                        {cardRewardDescription(card)}{" "}
                        {!isGroupLeader && (
                          <button className="small" onClick={() => onRemoveCard(card)}>
                            Remove
                          </button>
                        )}
                      </small>
                    </div>
                  ))}
                </div>
              </details>
            );
          })}
          {!game.cards.length && (
            <p className="muted">No cards yet. Add your first Explore Card above.</p>
          )}
        </div>
      </div>
    </>
  );
}

interface DevelopCardsProps {
  city: City;
  cityIndex: number;
  canComplete: boolean;
  onComplete: (project: DevelopProject, taskCompleted: boolean) => void;
}

interface ForcedProjectTradesProps {
  game: GameState;
  phase: GamePhase;
  onTrade: (
    sourceIndex: number,
    targetIndex: number,
    receivedResource: Resource,
    givenResource: Resource,
  ) => void;
}

function ForcedProjectTrades({ game, phase, onTrade }: ForcedProjectTradesProps) {
  const pendingTrades = game.cities.flatMap((city, sourceIndex) =>
    city.pendingForcedTrade ? [{ city, sourceIndex }] : [],
  );
  if (!pendingTrades.length) return null;

  return (
    <section className="project-trades">
      <h3>Better Public Transport bonus</h3>
      <p className="muted">
        In a Clear Sky phase, each team with this bonus may take one resource card from another
        city and give one of its own in return. The trade cannot be refused.
      </p>
      {!tradingIsOpen(phase) && (
        <p className="notice">This bonus will be available when the next Clear Sky phase opens.</p>
      )}
      {pendingTrades.map(({ city, sourceIndex }) => (
        <ForcedProjectTradeCard
          key={city.id}
          cities={game.cities}
          sourceCity={city}
          sourceIndex={sourceIndex}
          phase={phase}
          onTrade={onTrade}
        />
      ))}
    </section>
  );
}

interface ForcedProjectTradeCardProps {
  cities: City[];
  sourceCity: City;
  sourceIndex: number;
  phase: GamePhase;
  onTrade: ForcedProjectTradesProps["onTrade"];
}

function ForcedProjectTradeCard({
  cities,
  sourceCity,
  sourceIndex,
  phase,
  onTrade,
}: ForcedProjectTradeCardProps) {
  const initialTargetIndex = cities.findIndex((_, index) => index !== sourceIndex);
  const initialTarget = cities[initialTargetIndex] ?? sourceCity;
  const [targetIndex, setTargetIndex] = useState(initialTargetIndex);
  const [receivedResource, setReceivedResource] = useState<Resource>(
    () => gameData.R.find((resource) => initialTarget.stock[resource] > 0) ?? gameData.R[0],
  );
  const [givenResource, setGivenResource] = useState<Resource>(
    () => gameData.R.find((resource) => sourceCity.stock[resource] > 0) ?? gameData.R[0],
  );
  const targetCity = cities[targetIndex];

  return (
    <div className="forced-project-trade">
      <strong>{sourceCity.name} · pending trade</strong>
      <div className="form-grid">
        <label>
          Take one resource from
          <select
            value={targetIndex}
            onChange={(event) => {
              const nextIndex = Number(event.target.value);
              setTargetIndex(nextIndex);
              const availableResource = gameData.R.find(
                (resource) => cities[nextIndex].stock[resource] > 0,
              );
              if (availableResource) setReceivedResource(availableResource);
            }}
          >
            {cities.map((city, index) =>
              index === sourceIndex ? null : (
                <option value={index} key={city.id}>
                  {city.name}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          Resource to receive
          <select
            value={receivedResource}
            onChange={(event) => setReceivedResource(readResource(event.target.value))}
          >
            {gameData.R.map((resource) => (
              <option value={resource} key={resource} disabled={!targetCity?.stock[resource]}>
                {resource} · {targetCity?.stock[resource] ?? 0}
              </option>
            ))}
          </select>
        </label>
        <label>
          Give one of your resources
          <select
            value={givenResource}
            onChange={(event) => setGivenResource(readResource(event.target.value))}
          >
            {gameData.R.map((resource) => (
              <option value={resource} key={resource} disabled={!sourceCity.stock[resource]}>
                {resource} · {sourceCity.stock[resource]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <button
        className="primary"
        disabled={
          !tradingIsOpen(phase) ||
          !targetCity ||
          targetCity.stock[receivedResource] < 1 ||
          sourceCity.stock[givenResource] < 1 ||
          receivedResource === givenResource
        }
        onClick={() =>
          onTrade(sourceIndex, targetIndex, receivedResource, givenResource)
        }
      >
        Record non-refusable trade
      </button>
    </div>
  );
}

function DevelopCards({
  city,
  cityIndex,
  canComplete,
  onComplete,
}: DevelopCardsProps) {
  const [completedTasks, setCompletedTasks] = useState<Record<string, boolean>>({});
  const projects = projectsForCity(cityIndex);

  return (
    <section className="card develop-section">
      <div className="section-head">
        <div>
          <p className="eyebrow">CITY DEVELOPMENT</p>
          <h2>Develop Cards</h2>
        </div>
        <p className="muted">
          {city.name} · {city.crisisName}. Choose one project; the other will be unavailable
          after completion.
        </p>
      </div>
      {city.developed && (
        <p className="notice">
          This city has completed {city.developedProject
            ? gameData.projects.find((project) => project.id === city.developedProject)?.name ??
              "one Develop Card"
            : "one Develop Card"}
          . It cannot complete another project.
        </p>
      )}
      {!canComplete && !city.developed && (
        <p className="notice">The assigned group leader completes projects for this city.</p>
      )}
      <div className="project-grid">
        {projects.map((project) => {
          const taskKey = `${city.id}-${project.id}`;
          const taskCompleted = completedTasks[taskKey] === true;
          const canAfford = gameData.R.every(
            (resource) => city.stock[resource] >= (project.cost[resource] ?? 0),
          );
          const completed = city.developed && city.developedProject === project.id;
          const unavailable = city.developed && !completed;

          return (
            <article className="card project-offer" key={project.id}>
              <p className="eyebrow">PROJECT {Number(project.id.slice(1))}</p>
              <h3>{project.name}</h3>
              <p><b>Cost:</b> {resourceSummary(project.cost)}</p>
              <p><b>Effect:</b> Gain {resourceSummary(project.reward)}.</p>
              <p><b>Collaboration bonus:</b> {project.collaborationBonus}</p>
              <p><b>Task:</b> {project.task}</p>
    

              {city.pendingExploreBonus && project.bonus.type === "nextExploreRandom" && (
                <p className="notice">
                  Bonus active: +1 random resource on the next successful Brain Challenge or Fun Task.
                </p>
              )}
              {city.pendingForcedTrade && project.bonus.type === "forcedTradeNextClear" && (
                <p className="notice">
                  Bonus active: a non-refusable 1-for-1 trade is ready for the next Clear Sky.
                </p>
              )}

              {canComplete && !city.developed && (
                <label className="check project-task-check">
                  <input
                    type="checkbox"
                    checked={taskCompleted}
                    onChange={(event) =>
                      setCompletedTasks((current) => ({
                        ...current,
                        [taskKey]: event.target.checked,
                      }))
                    }
                  />
                  Collaboration task completed (earns the collaboration bonus)
                </label>
              )}
              <button
                className="primary"
                disabled={!canComplete || city.developed || !canAfford}
                onClick={() => onComplete(project, taskCompleted)}
              >
                {completed
                  ? "Project completed"
                  : unavailable
                    ? "Another project was completed"
                    : !canComplete
                      ? "Group leader completes this project"
                      : !canAfford
                        ? "Not enough resources"
                        : "Complete project"}
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default App;
