import { createClient } from "@supabase/supabase-js";

const lobbyScreen = document.querySelector("#lobby-screen");
const gameScreen = document.querySelector("#game-screen");
const nameInput = document.querySelector("#player-name");
const roomInput = document.querySelector("#room-code");
const lobbyError = document.querySelector("#lobby-error");
const connectionLabel = document.querySelector("#connection-label");
const connectionDot = document.querySelector(".connection-dot");
const createRoomButton = document.querySelector("#create-room");
const joinRoomButton = document.querySelector("#join-room");
const colors = {
  coral: { name: "Brasa", symbol: "✹" },
  teal: { name: "Marea", symbol: "☾" },
  gold: { name: "Chispa", symbol: "✧" },
  violet: { name: "Niebla", symbol: "✦" },
  wild: { name: "Cometa", symbol: "✴" },
};
const symbols = { number: (card) => card.value, skip: "⏭", reverse: "↻", drawTwo: "+2", wild: "✴" };

let supabase;
let playerId;
let roomState;
let stateHasPrivateHand = false;
let roomChannel;
let privateChannel;
let activeRoomCode;
let subscribedRoomCode;
let toastTimer;
let renderedHandIds = new Set();
let discardCardId;

function showError(message) {
  if (lobbyScreen.classList.contains("hidden")) showToast(message);
  else lobbyError.textContent = message;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function cardSymbol(card) {
  return typeof symbols[card.type] === "function" ? symbols[card.type](card) : symbols[card.type];
}

function cardColor(card) {
  return card.type === "wild" ? "wild" : card.color;
}

function cardMarkup(card, playable, clickable = false, animate = false) {
  const suit = card.type === "wild" ? "COMODÍN" : colors[card.color].name.toUpperCase();
  const disabled = clickable && !playable ? "disabled" : "";
  const tag = clickable ? "button" : "div";
  const action = clickable && playable ? `data-card-id="${card.id}"` : "";
  const animationClass = animate ? " card-enter" : "";
  return `<${tag} class="game-card${animationClass} color-${cardColor(card)}" ${disabled} ${action} aria-label="${card.name}, ${suit}${card.value !== undefined ? `, ${card.value}` : ""}">
    <span class="card-corner">${suit}</span><span class="card-symbol">${cardSymbol(card)}</span><span class="card-name">${card.name}</span>
  </${tag}>`;
}

function renderPlayers() {
  const list = document.querySelector("#player-list");
  list.innerHTML = roomState.players.map((player, index) => {
    const isTurn = roomState.status === "playing" && player.id === roomState.currentPlayerId;
    const isMe = player.id === playerId;
    const avatarColors = ["#ff927e", "#64e3cd", "#ffdc78", "#c7a4ff"];
    return `<li class="player-item ${isTurn ? "active" : ""}">
      <span class="player-avatar" style="background:${avatarColors[index % avatarColors.length]}">${escapeHtml(player.name.slice(0, 1).toUpperCase())}</span>
      <span class="player-name">${escapeHtml(player.name)}${isMe ? " (tú)" : ""}</span>
      ${player.id === roomState.hostId ? '<span class="host-tag">★</span>' : ""}
      <span class="player-count">${player.cardCount} cartas</span>
    </li>`;
  }).join("");
  document.querySelector("#player-total").textContent = `${roomState.players.length}/50`;
}

function renderDiscard() {
  if (!roomState.topCard) return;
  const card = roomState.topCard;
  const element = document.querySelector("#discard-card");
  const changed = card.id !== discardCardId;
  element.className = `discard-card color-${cardColor(card)}${changed ? " card-flip" : ""}`;
  element.innerHTML = `<span class="card-corner">${card.type === "wild" ? "COMODÍN" : colors[card.color].name.toUpperCase()}</span>
    <span class="card-symbol">${cardSymbol(card)}</span><span class="card-name">${card.name}</span>`;
  discardCardId = card.id;
  document.querySelector("#direction-mark").textContent = roomState.direction === 1 ? "↻" : "↺";
}

function isPlayable(card) {
  const topCard = roomState.topCard;
  return card.type === "wild"
    || card.color === roomState.currentColor
    || (card.type === "number" && topCard?.type === "number" && card.value === topCard.value)
    || (card.type !== "number" && card.type === topCard?.type);
}

function renderHand() {
  const me = roomState.players.find((player) => player.id === playerId);
  const hand = me?.hand || [];
  const myTurn = roomState.status === "playing" && roomState.currentPlayerId === playerId;
  document.querySelector("#hand-title").textContent = `${hand.length} ${hand.length === 1 ? "carta" : "cartas"}`;
  document.querySelector("#hand-cards").innerHTML = hand.map((card) =>
    cardMarkup(card, myTurn && isPlayable(card), true, !renderedHandIds.has(card.id))
  ).join("");
  renderedHandIds = new Set(hand.map((card) => card.id));
  document.querySelector("#hand-actions").classList.toggle("hidden", roomState.status !== "playing");
  document.querySelector("#draw-card").disabled = !myTurn || me?.drew;
  document.querySelector("#draw-card").textContent = me?.drew ? "Ya has robado" : "Robar carta";
  document.querySelector("#end-turn").classList.toggle("hidden", !myTurn || !me?.drew);
  document.querySelector("#hand-cards").querySelectorAll("[data-card-id]").forEach((button) => {
    button.addEventListener("click", () => void playCard(button.dataset.cardId));
  });
}

function applyState(nextState, isPrivateState = false) {
  if (!nextState || !Array.isArray(nextState.players)) return;
  const nextRevision = Number(nextState.revision) || 0;
  const currentRevision = Number(roomState?.revision) || 0;
  if (roomState && nextRevision < currentRevision) return;
  if (roomState && nextRevision === currentRevision && stateHasPrivateHand && !isPrivateState) return;

  const previousHand = roomState?.players.find((player) => player.id === playerId)?.hand;
  const previousState = roomState;
  if (!isPrivateState && Array.isArray(previousHand)) {
    nextState = {
      ...nextState,
      players: nextState.players.map((player) =>
        player.id === playerId ? { ...player, hand: previousHand } : player
      ),
    };
  }
  roomState = nextState;
  stateHasPrivateHand = isPrivateState || nextState.players.some((player) =>
    player.id === playerId && Object.hasOwn(player, "hand")
  );
  activeRoomCode = nextState.roomCode;
  localStorage.setItem("mazo.roomCode", activeRoomCode);

  lobbyScreen.classList.add("hidden");
  gameScreen.classList.remove("hidden");
  document.querySelector("#room-code-label").textContent = roomState.roomCode;
  renderPlayers();

  const waiting = roomState.status === "waiting";
  const playing = roomState.status === "playing";
  const finished = roomState.status === "finished";
  const winnerName = roomState.players.find((player) => player.id === roomState.winnerId)?.name || "Alguien";
  gameScreen.classList.toggle("game-winner", finished && roomState.winnerId === playerId);
  gameScreen.classList.toggle("game-loser", finished && roomState.winnerId !== playerId);
  const actions = document.querySelector("#waiting-actions");
  actions.classList.toggle("hidden", !waiting || roomState.hostId !== playerId);
  document.querySelector("#waiting-note").textContent = roomState.players.length < 2
    ? "Comparte el código y espera a que se una alguien."
    : "Ya podéis empezar. ¡Que gane quien tenga más suerte!";
  document.querySelector("#start-game").disabled = roomState.players.length < 2;
  document.querySelector("#game-title").textContent = waiting
    ? "Esperando a tu equipo"
    : finished
      ? roomState.winnerId === playerId ? "¡Has ganado!" : `${winnerName} ha ganado la partida`
      : roomState.currentPlayerId === playerId
        ? "¡Tu turno!"
        : `Turno de ${roomState.players.find((player) => player.id === roomState.currentPlayerId)?.name || "…"}`;

  const banner = document.querySelector("#turn-banner");
  banner.classList.toggle("hidden", !playing);
  if (playing) {
    const color = colors[roomState.currentColor];
    const currentPlayer = roomState.players.find((player) => player.id === roomState.currentPlayerId);
    const isMyTurn = roomState.currentPlayerId === playerId;
    banner.classList.toggle("your-turn", isMyTurn);
    banner.textContent = `${isMyTurn ? "¡Tu turno!" : `Turno de ${currentPlayer?.name || "…"}`} · ${color.name} ${color.symbol}`;
  }
  document.querySelector("#table-hint").textContent = waiting
    ? "Las cartas aparecerán en la mesa cuando empiece la partida."
    : playing
      ? roomState.currentPlayerId === playerId ? "Juega una carta que coincida o roba del mazo." : "La partida está en marcha…"
      : finished
        ? roomState.winnerId === playerId
          ? "¡Victoria! Te has quedado sin cartas. Crea otra sala para la revancha."
          : `${winnerName} ha ganado. ¡Mejor suerte en la próxima!`
        : "";
  if (!waiting) renderDiscard();
  renderHand();
  announceGameTransition(previousState, roomState);
}

function announceGameTransition(previousState, nextState) {
  const started = nextState.status === "playing" && previousState?.status !== "playing";
  const changedTurn = previousState?.status === "playing"
    && nextState.status === "playing"
    && previousState.currentPlayerId !== nextState.currentPlayerId;

  if (nextState.status === "finished" && previousState?.status !== "finished") {
    const won = nextState.winnerId === playerId;
    const winnerName = nextState.players.find((player) => player.id === nextState.winnerId)?.name || "Alguien";
    showToast(
      won
        ? "¡Has ganado! Te has quedado sin cartas."
        : `Has perdido esta partida. ${winnerName} ha ganado. ¡Habrá revancha.`,
      won ? "win" : "loss"
    );
    return;
  }

  if (!started && !changedTurn) return;

  const currentPlayer = nextState.players.find((player) => player.id === nextState.currentPlayerId);
  const isMyTurn = nextState.currentPlayerId === playerId;
  const message = started
    ? previousState?.status === "waiting"
      ? isMyTurn ? "¡Empieza la partida! Es tu turno: juega o roba una carta." : `¡Empieza la partida! Turno de ${currentPlayer?.name || "la siguiente persona"}.`
      : isMyTurn ? "Partida recuperada. Es tu turno: juega o roba una carta." : `Partida recuperada. Turno de ${currentPlayer?.name || "la siguiente persona"}.`
    : isMyTurn
      ? "¡Es tu turno! Juega una carta o roba del mazo."
      : `Turno de ${currentPlayer?.name || "la siguiente persona"}.`;
  showToast(message, "turn");

  const banner = document.querySelector("#turn-banner");
  banner.classList.remove("turn-change");
  void banner.offsetWidth;
  banner.classList.add("turn-change");
}

function subscribeChannel(channel) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("La conexión con Supabase tardó demasiado.")), 12000);
    channel.subscribe((status, error) => {
      if (status === "SUBSCRIBED") {
        clearTimeout(timeout);
        resolve();
      } else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
        clearTimeout(timeout);
        reject(error || new Error(`No se pudo abrir el canal (${status}).`));
      }
    });
  });
}

async function removeRoomChannels() {
  const channels = [roomChannel, privateChannel].filter(Boolean);
  roomChannel = undefined;
  privateChannel = undefined;
  subscribedRoomCode = undefined;
  if (supabase && channels.length) await Promise.all(channels.map((channel) => supabase.removeChannel(channel)));
}

async function subscribeToRoom(roomCode) {
  if (roomChannel && privateChannel && subscribedRoomCode === roomCode) return;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await removeRoomChannels();

    const nextRoomChannel = supabase.channel(`room:${roomCode}`, { config: { private: true } });
    const nextPrivateChannel = supabase.channel(`player:${playerId}:room:${roomCode}`, { config: { private: true } });
    nextRoomChannel.on("broadcast", { event: "state_changed" }, ({ payload }) => {
      applyState(payload?.state, false);
    });
    nextPrivateChannel.on("broadcast", { event: "private_state" }, ({ payload }) => {
      applyState(payload?.state, true);
    });
    roomChannel = nextRoomChannel;
    privateChannel = nextPrivateChannel;

    try {
      await Promise.all([subscribeChannel(roomChannel), subscribeChannel(privateChannel)]);
      subscribedRoomCode = roomCode;
      const state = await callAction("get_state", { roomCode });
      applyState(state, true);
      return;
    } catch (error) {
      await removeRoomChannels();
      if (attempt === 0 && String(error?.message || error).includes("MissingPartition")) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      throw error;
    }
  }
}

async function callAction(type, details = {}) {
  if (!supabase) throw new Error("Configura Supabase para poder jugar.");
  const { data, error } = await supabase.rpc("game_action", {
    p_action: { type, ...details },
  });
  if (error) throw new Error(error.message);
  return data;
}

async function runAction(type, details = {}) {
  try {
    const result = await callAction(type, details);
    if (type === "leave_room" && result?.left) {
      await removeRoomChannels();
      roomState = undefined;
      activeRoomCode = undefined;
      stateHasPrivateHand = false;
      renderedHandIds = new Set();
      discardCardId = undefined;
      gameScreen.classList.remove("game-winner", "game-loser");
      localStorage.removeItem("mazo.roomCode");
      gameScreen.classList.add("hidden");
      lobbyScreen.classList.remove("hidden");
      lobbyError.textContent = "";
      return;
    }
    if (result?.roomCode) {
      applyState(result, true);
      await subscribeToRoom(result.roomCode);
    }
  } catch (error) {
    showError(error.message || "No se pudo completar esa acción.");
  }
}

function requireName() {
  const name = nameInput.value.trim();
  if (!name) {
    lobbyError.textContent = "Escribe un nombre antes de continuar.";
    nameInput.focus();
    return null;
  }
  return name;
}

function createRoom() {
  const name = requireName();
  if (name) void runAction("create_room", { name });
}

function joinRoom() {
  const name = requireName();
  if (!name) return;
  const roomCode = roomInput.value.trim().toUpperCase();
  if (!roomCode) {
    lobbyError.textContent = "Escribe el código de la sala.";
    roomInput.focus();
    return;
  }
  void runAction("join_room", { name, roomCode });
}

async function playCard(cardId) {
  const card = roomState?.players.find((player) => player.id === playerId)?.hand.find((item) => item.id === cardId);
  if (!card) return;
  if (card.type === "wild") {
    const selected = window.prompt("¿Qué color quieres? Escribe Brasa, Marea, Chispa o Niebla:", "Brasa");
    const color = Object.entries(colors).find(([, data]) => data.name.toLowerCase() === selected?.trim().toLowerCase())?.[0];
    if (!color || color === "wild") return showToast("Elige Brasa, Marea, Chispa o Niebla.");
    await runAction("play_card", { roomCode: activeRoomCode, cardId, color });
  } else {
    await runAction("play_card", { roomCode: activeRoomCode, cardId });
  }
}

function showToast(message, type = "info") {
  const toast = document.querySelector("#toast");
  toast.classList.remove("toast-turn", "toast-win", "toast-loss", "toast-event", "toast-enter");
  if (type !== "info") toast.classList.add(`toast-${type}`);
  if (["turn", "win", "loss"].includes(type)) toast.classList.add("toast-event");
  toast.textContent = message;
  toast.classList.remove("hidden");
  void toast.offsetWidth;
  toast.classList.add("toast-enter");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), type === "win" || type === "loss" ? 5500 : 3500);
}

async function initialize() {
  createRoomButton.disabled = true;
  joinRoomButton.disabled = true;
  const config = window.MAZO_CONFIG || {};
  if (!config.supabaseUrl || !config.publishableKey) {
    connectionLabel.textContent = "Falta configurar Supabase";
    lobbyError.textContent = "Configura SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY para conectar el juego.";
    return;
  }

  try {
    supabase = createClient(config.supabaseUrl, config.publishableKey, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
    });
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) {
      const { error } = await supabase.auth.signInAnonymously();
      if (error) throw error;
    }
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError) throw userError;
    playerId = userData.user.id;
    connectionLabel.textContent = "Conectado";
    connectionDot.classList.add("online");
    createRoomButton.disabled = false;
    joinRoomButton.disabled = false;

    const savedRoomCode = localStorage.getItem("mazo.roomCode");
    if (savedRoomCode) {
      try {
        await subscribeToRoom(savedRoomCode);
      } catch (error) {
        showError(`No se pudo recuperar la sala: ${error.message}`);
      }
    }
  } catch (error) {
    connectionLabel.textContent = "Desconectado";
    connectionDot.classList.remove("online");
    lobbyError.textContent = `No se pudo conectar a Supabase: ${error.message}`;
  }
}

document.querySelector("#create-room").addEventListener("click", createRoom);
document.querySelector("#join-room").addEventListener("click", joinRoom);
document.querySelector("#open-rules").addEventListener("click", () => {
  document.querySelector("#rules-dialog").showModal();
});
document.querySelector("#open-changelog").addEventListener("click", () => {
  document.querySelector("#changelog-dialog").showModal();
});
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => button.closest("dialog").close());
});
document.querySelector("#start-game").addEventListener("click", () => void runAction("start_game", { roomCode: activeRoomCode }));
document.querySelector("#draw-card").addEventListener("click", () => void runAction("draw_card", { roomCode: activeRoomCode }));
document.querySelector("#end-turn").addEventListener("click", () => void runAction("end_turn", { roomCode: activeRoomCode }));
document.querySelector("#leave-room").addEventListener("click", () => void runAction("leave_room", { roomCode: activeRoomCode }));
document.querySelector("#copy-code").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(roomState.roomCode);
    showToast("Código copiado. ¡Pásaselo a tu equipo!");
  } catch {
    showToast(`Código de sala: ${roomState.roomCode}`);
  }
});
roomInput.addEventListener("input", () => {
  roomInput.value = roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
});
nameInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") createRoom();
});
roomInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") joinRoom();
});

void initialize();
