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
const quickMatchButton = document.querySelector("#quick-match");
const botMatchButton = document.querySelector("#bot-match");
const rematchLastButton = document.querySelector("#rematch-last");
const rematchButton = document.querySelector("#rematch");
const roomTimerButton = document.querySelector("#room-timer");
const turnTimerDisplay = document.querySelector("#turn-timer");
const accountButton = document.querySelector("#open-account");
const accountDialog = document.querySelector("#account-dialog");
const exchangeDialog = document.querySelector("#exchange-dialog");
const accountForm = document.querySelector("#account-form");
const accountSubmitButton = document.querySelector("#account-submit");
const accountMessage = document.querySelector("#account-message");
const accountError = document.querySelector("#account-error");
const accountUsernameField = document.querySelector("#account-username-field");
const accountUsernameInput = document.querySelector("#account-username");
const accountEmailInput = document.querySelector("#account-email");
const accountPasswordInput = document.querySelector("#account-password");
const profileForm = document.querySelector("#profile-form");
const profileUsernameInput = document.querySelector("#profile-username");
const profileAvatarInput = document.querySelector("#profile-avatar-file");
const profileSaveButton = document.querySelector("#save-profile");
const profileCardBackInput = document.querySelector("#profile-card-back");
const profileThemeInput = document.querySelector("#profile-theme");
const friendUsernameInput = document.querySelector("#friend-username");
const friendRequestButton = document.querySelector("#friend-request");
const musicToggle = document.querySelector("#music-enabled");
const soundEffectsToggle = document.querySelector("#sound-effects-enabled");
const audioVolume = document.querySelector("#audio-volume");
const audioVolumeValue = document.querySelector("#audio-volume-value");
const audioHint = document.querySelector("#audio-hint");
const colors = {
  coral: { name: "Brasa", symbol: "✹" },
  teal: { name: "Marea", symbol: "☾" },
  gold: { name: "Chispa", symbol: "✧" },
  violet: { name: "Niebla", symbol: "✦" },
  wild: { name: "Cometa", symbol: "✴" },
};
const spriteSuits = {
  coral: "brasa",
  teal: "marea",
  gold: "chispa",
  violet: "niebla",
};
const numberSpriteNames = ["semilla", "brote", "duende", "hongo", "farol", "golem", "dragon", "fenix"];
const specialSpriteNames = {
  skip: "turbina",
  reverse: "portal",
  drawtwo: "lluvia",
  shield: "escudo",
  swaphands: "intercambio",
};

let supabase;
let playerId;
let currentUser;
let currentProfile;
let progressionRefreshKey;
let accountMode = "signin";
let avatarPreviewUrl;
let roomState;
let stateHasPrivateHand = false;
let roomChannel;
let privateChannel;
let activeRoomCode;
let subscribedRoomCode;
let roomSubscriptionPromise;
let roomSubscriptionTarget;
let toastTimer;
let renderedHandIds = new Set();
let discardCardId;
let exchangeCardId;
let exchangeSelection = { ownCardId: undefined, targetCardId: undefined };
let exchangeSubmitting = false;
let exchangeWasPending = false;
let exchangeError = "";
let botTurnTimer;
let turnTimerTimeout;
let timerResolveInFlight = false;
let audioContext;
let masterGain;
let musicGain;
let soundEffectsGain;
let musicTimeout;
let musicChordIndex = 0;
let musicEnabled = musicToggle.checked;
let soundEffectsEnabled = soundEffectsToggle.checked;
let masterVolume = Number(audioVolume.value) / 100;

function updateAudioLevels() {
  audioVolumeValue.value = `${Math.round(masterVolume * 100)}%`;
  audioVolumeValue.textContent = audioVolumeValue.value;
  if (!audioContext) return;
  const now = audioContext.currentTime;
  masterGain.gain.setTargetAtTime(masterVolume, now, 0.12);
  musicGain.gain.setTargetAtTime(musicEnabled ? 0.55 : 0, now, 0.2);
  soundEffectsGain.gain.setTargetAtTime(soundEffectsEnabled ? 0.7 : 0, now, 0.12);
}

function scheduleAmbientChord() {
  if (!audioContext || !musicEnabled) return;
  const chords = [
    [130.81, 164.81, 196, 246.94],
    [110, 164.81, 220, 261.63],
    [130.81, 164.81, 196, 246.94],
    [98, 146.83, 196, 220],
  ];
  const chord = chords[musicChordIndex % chords.length];
  musicChordIndex += 1;
  const now = audioContext.currentTime;

  chord.forEach((frequency, index) => {
    const oscillator = audioContext.createOscillator();
    const noteGain = audioContext.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    oscillator.detune.value = index % 2 === 0 ? -3 : 3;
    noteGain.gain.setValueAtTime(0.0001, now);
    noteGain.gain.exponentialRampToValueAtTime(0.025, now + 1.4);
    noteGain.gain.setValueAtTime(0.025, now + 5.8);
    noteGain.gain.exponentialRampToValueAtTime(0.0001, now + 8);
    oscillator.connect(noteGain);
    noteGain.connect(musicGain);
    oscillator.start(now);
    oscillator.stop(now + 8.1);
  });

  musicTimeout = window.setTimeout(() => {
    musicTimeout = undefined;
    scheduleAmbientChord();
  }, 7600);
}

function startAmbientMusic() {
  if (!audioContext || !musicEnabled || musicTimeout !== undefined) return;
  scheduleAmbientChord();
}

function stopAmbientMusic() {
  if (musicTimeout !== undefined) {
    window.clearTimeout(musicTimeout);
    musicTimeout = undefined;
  }
}

async function unlockAudio() {
  if (!window.AudioContext) {
    audioHint.textContent = "Tu navegador no admite audio.";
    return;
  }
  if (!audioContext) {
    audioContext = new window.AudioContext();
    masterGain = audioContext.createGain();
    musicGain = audioContext.createGain();
    soundEffectsGain = audioContext.createGain();
    musicGain.connect(masterGain);
    soundEffectsGain.connect(masterGain);
    masterGain.connect(audioContext.destination);
  }
  if (audioContext.state !== "running") await audioContext.resume();
  updateAudioLevels();
  if (musicEnabled) startAmbientMusic();
  else stopAmbientMusic();
  audioHint.textContent = "Audio activado. Puedes ajustar la música, los efectos y el volumen.";
}

function playSound(name) {
  if (!audioContext || audioContext.state !== "running" || !soundEffectsEnabled) return;
  const sounds = {
    card: [[587.33, 0, 0.13], [783.99, 0.08, 0.18]],
    draw: [[392, 0, 0.16], [523.25, 0.1, 0.22]],
    pass: [[392, 0, 0.13], [329.63, 0.09, 0.2]],
    turn: [[523.25, 0, 0.14], [659.25, 0.1, 0.22]],
    start: [[392, 0, 0.2], [523.25, 0.13, 0.22], [659.25, 0.27, 0.3]],
    room: [[440, 0, 0.14], [554.37, 0.1, 0.2]],
    skip: [[659.25, 0, 0.11], [783.99, 0.08, 0.16]],
    reverse: [[587.33, 0, 0.13], [493.88, 0.1, 0.2]],
    rain: [[392, 0, 0.18], [329.63, 0.12, 0.24]],
    shield: [[659.25, 0, 0.12], [783.99, 0.1, 0.12], [987.77, 0.2, 0.28]],
    exchange: [[440, 0, 0.14], [659.25, 0.12, 0.14], [523.25, 0.24, 0.2]],
    penalty: [[329.63, 0, 0.2], [261.63, 0.13, 0.24]],
    win: [[523.25, 0, 0.2], [659.25, 0.14, 0.2], [783.99, 0.28, 0.32]],
    loss: [[392, 0, 0.2], [329.63, 0.14, 0.2], [261.63, 0.28, 0.3]],
  };
  const notes = sounds[name];
  if (!notes) return;
  const now = audioContext.currentTime;
  notes.forEach(([frequency, delay, duration]) => {
    const oscillator = audioContext.createOscillator();
    const noteGain = audioContext.createGain();
    const startsAt = now + delay;
    const endsAt = startsAt + duration;
    oscillator.type = "triangle";
    oscillator.frequency.value = frequency;
    noteGain.gain.setValueAtTime(0.0001, startsAt);
    noteGain.gain.exponentialRampToValueAtTime(0.09, startsAt + 0.025);
    noteGain.gain.exponentialRampToValueAtTime(0.0001, endsAt);
    oscillator.connect(noteGain);
    noteGain.connect(soundEffectsGain);
    oscillator.start(startsAt);
    oscillator.stop(endsAt + 0.02);
  });
}

function reportAudioError(error) {
  audioHint.textContent = `No se pudo activar el audio: ${error.message}`;
}

function cardSprite(card) {
  const type = typeof card?.type === "string" ? card.type.trim().toLowerCase() : "";
  if (type === "wild") return "./Sprites/comodin-cometa.svg";
  const suit = Object.hasOwn(spriteSuits, card?.color) ? spriteSuits[card.color] : undefined;
  if (!suit) return "./Sprites/reverso.svg";
  if (type === "number") {
    const name = numberSpriteNames[Number(card.value)];
    return name ? `./Sprites/${suit}-${card.value}-${name}.svg` : "./Sprites/reverso.svg";
  }
  const special = Object.hasOwn(specialSpriteNames, type) ? specialSpriteNames[type] : undefined;
  return special ? `./Sprites/${suit}-${special}.svg` : "./Sprites/reverso.svg";
}

function cardDescription(card) {
  const type = typeof card?.type === "string" ? card.type.trim().toLowerCase() : "";
  const suit = type === "wild"
    ? "Comodín"
    : Object.hasOwn(colors, card?.color) ? colors[card.color].name : "Carta";
  return `${card.name || "Carta"}, ${suit}${card.value !== undefined ? `, ${card.value}` : ""}`;
}

function showError(message) {
  if (lobbyScreen.classList.contains("hidden")) showToast(message);
  else lobbyError.textContent = message;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function setAccountFeedback(message = "", error = "") {
  accountMessage.textContent = message;
  accountError.textContent = error;
}

function setAccountMode(mode, animate = false) {
  accountMode = mode;
  const signingUp = mode === "signup";
  accountUsernameField.classList.remove("account-field-enter");
  accountUsernameField.classList.toggle("hidden", !signingUp);
  if (signingUp && animate) accountUsernameField.classList.add("account-field-enter");
  accountUsernameInput.required = signingUp;
  accountUsernameInput.disabled = !signingUp;
  accountPasswordInput.autocomplete = signingUp ? "new-password" : "current-password";
  accountSubmitButton.textContent = signingUp ? "Crear cuenta" : "Iniciar sesión";
  document.querySelector("#account-signin-tab").classList.toggle("account-tab-active", !signingUp);
  document.querySelector("#account-signup-tab").classList.toggle("account-tab-active", signingUp);
  document.querySelector("#account-signin-tab").setAttribute("aria-pressed", String(!signingUp));
  document.querySelector("#account-signup-tab").setAttribute("aria-pressed", String(signingUp));
  setAccountFeedback();
  if (animate) {
    accountForm.classList.remove("account-form-switch");
    void accountForm.offsetWidth;
    accountForm.classList.add("account-form-switch");
  }
}

function renderProfileAvatarPreview(file) {
  if (avatarPreviewUrl) {
    URL.revokeObjectURL(avatarPreviewUrl);
    avatarPreviewUrl = undefined;
  }
  const preview = document.querySelector("#profile-avatar-preview");
  preview.replaceChildren();
  let imageUrl;
  if (file) {
    avatarPreviewUrl = URL.createObjectURL(file);
    imageUrl = avatarPreviewUrl;
  } else if (currentProfile?.avatar_path) {
    imageUrl = supabase.storage.from("avatars").getPublicUrl(currentProfile.avatar_path).data.publicUrl;
  }
  if (imageUrl) {
    const image = document.createElement("img");
    image.src = imageUrl;
    image.alt = "";
    preview.append(image);
  } else {
    const initial = document.createElement("span");
    initial.textContent = currentProfile?.username?.slice(0, 1).toUpperCase() || "✦";
    preview.append(initial);
  }
}

function renderAccountDialog() {
  const hasAccount = Boolean(currentUser && !currentUser.is_anonymous && currentProfile);
  document.querySelector("#account-auth-panel").classList.toggle("hidden", hasAccount);
  document.querySelector("#account-profile-panel").classList.toggle("hidden", !hasAccount);
  accountButton.textContent = hasAccount ? "Mi perfil" : "Cuenta";
  accountButton.setAttribute(
    "aria-label",
    hasAccount ? `Perfil de ${currentProfile.username}` : "Crear cuenta o iniciar sesión"
  );
  if (hasAccount) {
    profileUsernameInput.value = currentProfile.username;
    profileCardBackInput.value = currentProfile.equipped_card_back || "reverso";
    profileThemeInput.value = currentProfile.equipped_theme || "magia";
    document.body.dataset.theme = currentProfile.equipped_theme || "magia";
    renderProfileAvatarPreview();
    const xp = Number(currentProfile.xp) || 0;
    const level = Number(currentProfile.level) || 1;
    const progress = xp % 100;
    document.querySelector("#profile-tier").textContent = currentProfile.ranked_tier || "Aprendiz";
    document.querySelector("#profile-level").textContent = `Nivel ${level}`;
    document.querySelector("#profile-rating").textContent = String(Number(currentProfile.rating) || 1000);
    document.querySelector("#profile-wins").textContent = String(Number(currentProfile.wins) || 0);
    document.querySelector("#profile-streak").textContent = String(Number(currentProfile.streak) || 0);
    document.querySelector("#profile-xp-bar").style.width = `${progress}%`;
    const missions = currentProfile.daily_progress || {};
    document.querySelector("#daily-missions").innerHTML = [
      ["Gana una partida", missions.win || 0, 1],
      ["Juega 3 partidas", missions.plays || 0, 3],
      ["Usa 3 Escudos", missions.shields || 0, 3],
    ].map(([label, value, goal]) =>
      `<div class="mission-row"><span>${escapeHtml(label)}</span><span>${Math.min(value, goal)} / ${goal}</span></div>`
    ).join("");
    void renderFriends();
  } else {
    nameInput.value = "";
    nameInput.readOnly = false;
  }
}

async function renderFriends() {
  if (!supabase || !currentUser) return;
  const { data, error } = await supabase
    .from("friendships")
    .select("requester_id, recipient_id, status")
    .or(`requester_id.eq.${currentUser.id},recipient_id.eq.${currentUser.id}`);
  if (error) return;
  const friendList = document.querySelector("#friend-list");
  if (!data?.length) {
    friendList.innerHTML = '<div class="friend-row"><span>Sin amigos todavía</span></div>';
    return;
  }
  const ids = [...new Set(data.flatMap((friend) =>
    [friend.requester_id, friend.recipient_id].filter((id) => id !== currentUser.id)
  ))];
  const { data: profiles } = await supabase
    .from("profiles")
    .select("id, username")
    .in("id", ids);
  const names = new Map((profiles || []).map((profile) => [profile.id, profile.username]));
  friendList.innerHTML = data.map((friend) => {
    const friendId = friend.requester_id === currentUser.id ? friend.recipient_id : friend.requester_id;
    const incoming = friend.recipient_id === currentUser.id && friend.status === "pending";
    return `<div class="friend-row">
      <span>${escapeHtml(names.get(friendId) || "Jugador")}</span>
      ${incoming
        ? `<button type="button" data-accept-friend="${escapeHtml(friend.requester_id)}">Aceptar</button>`
        : `<small>${friend.status === "accepted" ? "Amigo" : "Pendiente"}</small>`}
    </div>`;
  }).join("");
}

async function sendFriendRequest() {
  const username = friendUsernameInput.value.trim();
  if (!/^[A-Za-z0-9_-]{3,18}$/.test(username)) {
    setAccountFeedback("", "Escribe un nombre de jugador válido.");
    return;
  }
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id")
    .ilike("username", username)
    .maybeSingle();
  if (profileError) {
    setAccountFeedback("", profileError.message);
    return;
  }
  if (!profile) {
    setAccountFeedback("", "No existe un jugador con ese nombre.");
    return;
  }
  if (profile.id === currentUser.id) {
    setAccountFeedback("", "No puedes añadirte a ti mismo.");
    return;
  }
  const { error } = await supabase
    .from("friendships")
    .insert({ requester_id: currentUser.id, recipient_id: profile.id, status: "pending" });
  if (error) {
    setAccountFeedback("", error.message);
    return;
  }
  friendUsernameInput.value = "";
  setAccountFeedback("Solicitud enviada.");
  await renderFriends();
}

async function acceptFriend(requesterId) {
  const { error } = await supabase
    .from("friendships")
    .update({ status: "accepted" })
    .eq("requester_id", requesterId)
    .eq("recipient_id", currentUser.id);
  if (error) {
    setAccountFeedback("", error.message);
    return;
  }
  setAccountFeedback("Solicitud aceptada.");
  await renderFriends();
}

async function loadAccountProfile(user) {
  if (user.is_anonymous) {
    currentProfile = undefined;
    return;
  }
  const { data, error } = await supabase
    .from("profiles")
    .select("username, avatar_path, wins, losses, matches, streak, best_streak, xp, level, rating, ranked_tier, daily_date, daily_progress, equipped_card_back, equipped_theme")
    .eq("id", user.id)
    .single();
  if (error) throw error;
  currentProfile = data;
}

async function refreshProgressAfterMatch(roomCode) {
  if (!currentUser || currentUser.is_anonymous) return;
  const refreshKey = `${currentUser.id}:${roomCode}`;
  if (progressionRefreshKey === refreshKey) return;
  progressionRefreshKey = refreshKey;
  try {
    await loadAccountProfile(currentUser);
  } catch (error) {
    if (progressionRefreshKey === refreshKey) progressionRefreshKey = undefined;
    showError(`No se pudo actualizar la progresión: ${error.message}`);
  }
}

async function activateUser(user) {
  currentUser = user;
  playerId = user.id;
  await loadAccountProfile(user);
  nameInput.value = currentProfile?.username || "";
  nameInput.readOnly = Boolean(currentProfile);
  renderAccountDialog();
}

function cardColor(card) {
  return card.type === "wild" ? "wild" : card.color;
}

function cardMarkup(card, playable, clickable = false, animate = false) {
  const disabled = clickable && !playable ? "disabled" : "";
  const tag = clickable ? "button" : "div";
  const action = clickable && playable ? `data-card-id="${card.id}"` : "";
  const animationClass = animate ? " card-enter" : "";
  return `<${tag} class="game-card${animationClass} color-${cardColor(card)}" ${disabled} ${action} aria-label="${escapeHtml(cardDescription(card))}">
    <img class="card-sprite" src="${cardSprite(card)}" alt="" draggable="false">
  </${tag}>`;
}

function exchangeChoiceMarkup(card, side, selectedId) {
  const selected = card.id === selectedId;
  return `<button class="game-card exchange-choice color-${cardColor(card)}${selected ? " selected" : ""}" type="button"
    data-exchange-side="${side}" data-exchange-card-id="${escapeHtml(card.id)}"
    aria-label="${escapeHtml(cardDescription(card))}" aria-pressed="${selected}" ${exchangeSubmitting ? "disabled" : ""}>
    <img class="card-sprite" src="${cardSprite(card)}" alt="" draggable="false">
  </button>`;
}

function renderPlayers() {
  const list = document.querySelector("#player-list");
  list.innerHTML = roomState.players.map((player, index) => {
    const isTurn = roomState.status === "playing" && player.id === roomState.currentPlayerId;
    const isMe = player.id === playerId;
    const avatarColors = ["#ff927e", "#64e3cd", "#ffdc78", "#c7a4ff"];
    const avatar = player.avatarPath
      ? `<img class="player-avatar" src="${escapeHtml(supabase.storage.from("avatars").getPublicUrl(player.avatarPath).data.publicUrl)}" alt="" loading="lazy">`
      : `<span class="player-avatar" style="background:${avatarColors[index % avatarColors.length]}">${escapeHtml(player.name.slice(0, 1).toUpperCase())}</span>`;
    return `<li class="player-item ${isTurn ? "active" : ""}">
      ${avatar}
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
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", `Carta en mesa: ${cardDescription(card)}`);
  element.innerHTML = `<img class="card-sprite" src="${cardSprite(card)}" alt="">`;
  discardCardId = card.id;
  document.querySelector("#direction-mark").textContent = roomState.direction === 1 ? "↻" : "↺";
}

function isPlayable(card) {
  const pendingDraw = Number(roomState.pendingDraw) || 0;
  if (pendingDraw > 0) return card.type === "shield";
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
  const pendingDraw = myTurn ? Number(roomState.pendingDraw) || 0 : 0;
  document.querySelector("#hand-title").textContent = `${hand.length} ${hand.length === 1 ? "carta" : "cartas"}`;
  document.querySelector("#hand-cards").innerHTML = hand.map((card) =>
    cardMarkup(card, myTurn && isPlayable(card), true, !renderedHandIds.has(card.id))
  ).join("");
  renderedHandIds = new Set(hand.map((card) => card.id));
  document.querySelector("#hand-actions").classList.toggle("hidden", roomState.status !== "playing");
  document.querySelector("#draw-card").disabled = !myTurn || (!pendingDraw && me?.drew);
  document.querySelector("#draw-card-label").textContent = pendingDraw
    ? `Robar ${pendingDraw} cartas y pasar`
    : me?.drew ? "Ya has robado" : "Robar carta";
  document.querySelector("#end-turn").classList.toggle("hidden", !myTurn || !me?.drew);
  document.querySelector("#hand-cards").querySelectorAll("[data-card-id]").forEach((button) => {
    button.addEventListener("click", () => void playCard(button.dataset.cardId));
  });
}

function renderExchangeDialog() {
  const pending = roomState?.pendingExchange?.actorId === playerId ? roomState.pendingExchange : undefined;
  const closeButton = document.querySelector("#exchange-close");
  const playerStep = document.querySelector("#exchange-player-step");
  const cardsStep = document.querySelector("#exchange-cards-step");
  const ownHand = roomState?.players.find((player) => player.id === playerId)?.hand || [];

  if (pending) {
    if (exchangeCardId !== pending.cardId) {
      exchangeSelection = { ownCardId: undefined, targetCardId: undefined };
    }
    exchangeCardId = pending.cardId;
    exchangeWasPending = true;
  } else if (exchangeWasPending) {
    exchangeWasPending = false;
    exchangeCardId = undefined;
    exchangeSelection = { ownCardId: undefined, targetCardId: undefined };
    exchangeSubmitting = false;
    exchangeError = "";
    if (exchangeDialog.open) exchangeDialog.close();
    return;
  }

  if (!exchangeCardId) {
    if (exchangeDialog.open) exchangeDialog.close();
    return;
  }
  if (!pending && (
    roomState?.status !== "playing"
    || roomState.currentPlayerId !== playerId
    || !ownHand.some((card) => card.id === exchangeCardId)
  )) {
    exchangeCardId = undefined;
    exchangeSelection = { ownCardId: undefined, targetCardId: undefined };
    if (exchangeDialog.open) exchangeDialog.close();
    return;
  }

  playerStep.classList.toggle("hidden", Boolean(pending));
  cardsStep.classList.toggle("hidden", !pending);
  closeButton.classList.toggle("hidden", Boolean(pending) || exchangeSubmitting);
  const playerStatus = document.querySelector("#exchange-player-status");
  playerStatus.textContent = pending ? "" : exchangeSubmitting ? "Cargando la mano elegida…" : exchangeError;
  playerStatus.classList.toggle("exchange-error", Boolean(exchangeError) && !pending);

  if (pending) {
    const target = roomState.players.find((player) => player.id === pending.targetPlayerId);
    document.querySelector("#exchange-target-instructions").textContent = target
      ? `Has elegido a ${target.name}. Selecciona una carta de cada mano; no puedes volver a elegir a otra persona.`
      : "La persona elegida ya no está en la sala.";
    const targetHand = Array.isArray(roomState.exchangeTargetHand) ? roomState.exchangeTargetHand : [];
    document.querySelector("#exchange-target-cards").innerHTML = targetHand.map((card) =>
      exchangeChoiceMarkup(card, "target", exchangeSelection.targetCardId)
    ).join("");
    document.querySelector("#exchange-own-cards").innerHTML = ownHand
      .filter((card) => card.id !== pending.cardId)
      .map((card) => exchangeChoiceMarkup(card, "own", exchangeSelection.ownCardId))
      .join("");
    const status = document.querySelector("#exchange-status");
    status.textContent = exchangeError || (exchangeSubmitting
      ? "Aplicando el intercambio…"
      : "Elige una carta de su mano y una tuya. La carta Intercambio se descarta.");
    status.classList.toggle("exchange-error", Boolean(exchangeError));
    const confirmButton = document.querySelector("#confirm-exchange");
    confirmButton.disabled = exchangeSubmitting
      || !exchangeSelection.ownCardId
      || !exchangeSelection.targetCardId;
    document.querySelectorAll("[data-exchange-side]").forEach((button) => {
      button.addEventListener("click", () => {
        exchangeSelection = button.dataset.exchangeSide === "own"
          ? { ...exchangeSelection, ownCardId: button.dataset.exchangeCardId }
          : { ...exchangeSelection, targetCardId: button.dataset.exchangeCardId };
        exchangeError = "";
        renderExchangeDialog();
      });
    });
  } else {
    const targets = roomState.players.filter((player) => player.id !== playerId);
    const options = document.querySelector("#exchange-player-options");
    options.innerHTML = targets.map((player) => `
      <button class="exchange-player-option" type="button" data-target-player-id="${escapeHtml(player.id)}" ${exchangeSubmitting ? "disabled" : ""}>
        <span>${escapeHtml(player.name)}</span><small>${player.cardCount} ${player.cardCount === 1 ? "carta" : "cartas"}</small>
      </button>
    `).join("");
    options.querySelectorAll("[data-target-player-id]").forEach((button) => {
      button.addEventListener("click", () => void beginHandExchange(button.dataset.targetPlayerId));
    });
  }

  if (!exchangeDialog.open) exchangeDialog.showModal();
}

async function beginHandExchange(targetPlayerId) {
  if (!exchangeCardId || exchangeSubmitting) return;
  exchangeSubmitting = true;
  exchangeError = "";
  renderExchangeDialog();
  const result = await runAction("begin_hand_exchange", {
    roomCode: activeRoomCode,
    cardId: exchangeCardId,
    targetPlayerId,
  });
  exchangeSubmitting = false;
  exchangeError = result.ok ? "" : result.error;
  renderExchangeDialog();
}

async function completeHandExchange() {
  const pending = roomState?.pendingExchange;
  if (
    !pending
    || pending.actorId !== playerId
    || !exchangeSelection.ownCardId
    || !exchangeSelection.targetCardId
    || exchangeSubmitting
  ) return;
  exchangeSubmitting = true;
  exchangeError = "";
  renderExchangeDialog();
  const result = await runAction("complete_hand_exchange", {
    roomCode: activeRoomCode,
    ownCardId: exchangeSelection.ownCardId,
    targetCardId: exchangeSelection.targetCardId,
  });
  exchangeSubmitting = false;
  exchangeError = result.ok ? "" : result.error;
  renderExchangeDialog();
}

function applyState(nextState, isPrivateState = false) {
  if (!nextState || !Array.isArray(nextState.players)) return;
  const sameRoom = roomState?.roomCode === nextState.roomCode;
  const nextRevision = Number(nextState.revision) || 0;
  const currentRevision = Number(roomState?.revision) || 0;
  if (roomState && sameRoom && nextRevision < currentRevision) return;
  if (roomState && sameRoom && nextRevision === currentRevision && stateHasPrivateHand && !isPrivateState) return;

  const previousHand = sameRoom
    ? roomState?.players.find((player) => player.id === playerId)?.hand
    : undefined;
  const previousState = roomState;
  if (!isPrivateState && Array.isArray(previousHand)) {
    nextState = {
      ...nextState,
      players: nextState.players.map((player) =>
        player.id === playerId ? { ...player, hand: previousHand } : player
      ),
    };
    if (
      previousState?.pendingExchange?.actorId === playerId
      && nextState.exchangeInProgress
    ) {
      nextState = {
        ...nextState,
        pendingExchange: previousState.pendingExchange,
        exchangeTargetHand: previousState.exchangeTargetHand,
      };
    }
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
  if (finished) void refreshProgressAfterMatch(roomState.roomCode);
  const botGame = roomState.mode === "bots";
  rematchButton.classList.toggle("hidden", !finished || botGame);
  if (botGame) {
    localStorage.removeItem("mazo.rematchCode");
    rematchLastButton.disabled = true;
  } else if (finished) {
    localStorage.setItem("mazo.rematchCode", roomState.roomCode);
    rematchLastButton.disabled = false;
  }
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
    banner.textContent = Number(roomState.pendingDraw) > 0
      ? `¡Lluvia! ${isMyTurn ? "Roba 2 cartas o usa un Escudo" : `${currentPlayer?.name || "La siguiente persona"} debe robar 2 cartas o usar un Escudo`}`
      : `${isMyTurn ? "¡Tu turno!" : `Turno de ${currentPlayer?.name || "…"}`} · ${color.name} ${color.symbol}`;
  }
  document.querySelector("#table-hint").textContent = waiting
    ? "Las cartas aparecerán en la mesa cuando empiece la partida."
    : playing
      ? Number(roomState.pendingDraw) > 0
        ? roomState.currentPlayerId === playerId
          ? "La Lluvia se cancela con un Escudo; si no, roba las dos cartas."
          : "La siguiente persona debe responder a la Lluvia."
        : roomState.currentPlayerId === playerId ? "Juega una carta que coincida o roba del mazo." : "La partida está en marcha…"
      : finished
        ? roomState.winnerId === playerId
          ? "¡Victoria! Te has quedado sin cartas. Crea otra sala para la revancha."
          : `${winnerName} ha ganado. ¡Mejor suerte en la próxima!`
        : "";
  if (!waiting) renderDiscard();
  renderHand();
  renderExchangeDialog();
  renderRoomTimer();
  announceGameTransition(previousState, roomState);
  scheduleBotTurn();
  if (nextState.rematchRoomCode && nextState.rematchRoomCode !== nextState.roomCode) {
    const sourceRoomCode = nextState.roomCode;
    const rematchRoomCode = nextState.rematchRoomCode;
    queueMicrotask(() => {
      if (activeRoomCode !== sourceRoomCode) return;
      void subscribeToRoom(rematchRoomCode).catch((error) => {
        showError(`No se pudo abrir la revancha: ${error.message}`);
      });
    });
  }
}

function scheduleBotTurn() {
  clearTimeout(botTurnTimer);
  if (roomState?.status !== "playing" || roomState?.mode !== "bots") return;
  const current = roomState.players.find((player) => player.id === roomState.currentPlayerId);
  if (!current?.isBot) return;
  botTurnTimer = setTimeout(() => {
    void runAction("bot_turn", { roomCode: activeRoomCode });
  }, 850);
}

function renderRoomTimer() {
  clearTimeout(turnTimerTimeout);
  const canVote = roomState?.status === "playing" && roomState.mode !== "bots";
  roomTimerButton.classList.toggle("hidden", !canVote);
  if (!canVote) {
    turnTimerDisplay.classList.add("hidden");
    return;
  }

  const players = roomState.players.filter((player) => !player.isBot);
  const votes = Array.isArray(roomState.timerVotes) ? roomState.timerVotes : [];
  const voteCount = votes.filter((id) => players.some((player) => player.id === id)).length;
  const hasVoted = votes.includes(playerId);
  const timerStartedAt = roomState.timerStartedAt;
  const timerIsActive = Boolean(timerStartedAt)
    && roomState.timerPlayerId === roomState.currentPlayerId;

  roomTimerButton.textContent = `${timerIsActive ? "Timer activo" : "Timer"}${hasVoted ? " ✓" : ""} (${voteCount}/${players.length})`;
  roomTimerButton.setAttribute("aria-pressed", String(hasVoted));
  turnTimerDisplay.classList.toggle("hidden", !timerIsActive);
  if (!timerIsActive) return;

  const roomCode = roomState.roomCode;
  const tick = () => {
    if (
      activeRoomCode !== roomCode
      || roomState?.timerStartedAt !== timerStartedAt
      || roomState?.timerPlayerId !== roomState?.currentPlayerId
    ) return;

    const expiresAt = Date.parse(timerStartedAt) + 60_000;
    const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    const minutes = Math.floor(remaining / 60).toString().padStart(2, "0");
    const seconds = (remaining % 60).toString().padStart(2, "0");
    const currentPlayer = roomState.players.find((player) => player.id === roomState.currentPlayerId);
    turnTimerDisplay.textContent = `${currentPlayer?.name || "Turno"} · ${minutes}:${seconds}`;

    if (remaining === 0 && !timerResolveInFlight) {
      timerResolveInFlight = true;
      void runAction("resolve_turn_timer", { roomCode }).finally(() => {
        timerResolveInFlight = false;
      });
    }
    turnTimerTimeout = setTimeout(tick, remaining === 0 ? 1200 : 1000);
  };
  tick();
}

function announceGameTransition(previousState, nextState) {
  const started = nextState.status === "playing" && previousState?.status !== "playing";
  const changedTurn = previousState?.status === "playing"
    && nextState.status === "playing"
    && previousState.currentPlayerId !== nextState.currentPlayerId;
  const topCardChanged = nextState.topCard?.id !== previousState?.topCard?.id;
  const previousCurrentPlayer = previousState?.players.find((player) => player.id === previousState.currentPlayerId);
  const nextCurrentPlayer = nextState.players.find((player) => player.id === nextState.currentPlayerId);

  if (started) playSound("start");

  if (nextState.status === "finished" && previousState?.status !== "finished") {
    const won = nextState.winnerId === playerId;
    playSound(won ? "win" : "loss");
    const winnerName = nextState.players.find((player) => player.id === nextState.winnerId)?.name || "Alguien";
    showToast(
      won
        ? "¡Has ganado! Te has quedado sin cartas."
        : `Has perdido esta partida. ${winnerName} ha ganado. ¡Habrá revancha.`,
      won ? "win" : "loss"
    );
    return;
  }

  if (topCardChanged && previousState?.status === "playing") {
    const cardSounds = {
      number: "card",
      skip: "skip",
      reverse: "reverse",
      drawTwo: "rain",
      shield: "shield",
      swapHands: "exchange",
      wild: "card",
    };
    playSound(cardSounds[nextState.topCard?.type] || "card");
  }

  const drewCard = previousState?.status === "playing"
    && previousState.currentPlayerId === nextState.currentPlayerId
    && !previousCurrentPlayer?.drew
    && nextCurrentPlayer?.drew;
  if (!topCardChanged && drewCard) playSound("draw");

  if (topCardChanged && nextState.topCard?.type === "shield" && Number(previousState?.pendingDraw) > 0) {
    const usedByMe = previousState.currentPlayerId === playerId;
    showToast(
      usedByMe ? "¡Escudo! Has cancelado la Lluvia y conservas tu turno." : "¡Escudo! La Lluvia ha sido cancelada.",
      "turn"
    );
    return;
  }

  if (topCardChanged && nextState.topCard?.type === "swapHands") {
    showToast("¡Intercambio! Las manos de los jugadores han cambiado.", "turn");
    return;
  }

  if (Number(previousState?.pendingDraw) > 0 && Number(nextState.pendingDraw) === 0 && changedTurn) {
    playSound("penalty");
    const penalizedPlayer = previousState.players.find((player) => player.id === previousState.currentPlayerId);
    const nextPlayer = nextState.players.find((player) => player.id === nextState.currentPlayerId);
    showToast(
      previousState.currentPlayerId === playerId
        ? `Has robado 2 cartas por la Lluvia. Turno de ${nextPlayer?.name || "la siguiente persona"}.`
        : `${penalizedPlayer?.name || "La siguiente persona"} ha robado 2 cartas por la Lluvia.`,
      "turn"
    );
    return;
  }

  if (changedTurn && !topCardChanged && previousCurrentPlayer?.drew) playSound("pass");
  if (changedTurn && nextState.currentPlayerId === playerId) playSound("turn");

  if (!started && !changedTurn) return;

  const currentPlayer = nextState.players.find((player) => player.id === nextState.currentPlayerId);
  const isMyTurn = nextState.currentPlayerId === playerId;
  const pendingDraw = Number(nextState.pendingDraw) || 0;
  const message = started
    ? pendingDraw > 0
      ? isMyTurn ? "¡Lluvia! Roba 2 cartas o usa un Escudo." : `¡Lluvia! Turno de ${currentPlayer?.name || "la siguiente persona"}.`
      : previousState?.status === "waiting"
        ? isMyTurn ? "¡Empieza la partida! Es tu turno: juega o roba una carta." : `¡Empieza la partida! Turno de ${currentPlayer?.name || "la siguiente persona"}.`
        : isMyTurn ? "Partida recuperada. Es tu turno: juega o roba una carta." : `Partida recuperada. Turno de ${currentPlayer?.name || "la siguiente persona"}.`
    : isMyTurn
      ? pendingDraw > 0 ? "¡Lluvia! Roba 2 cartas o usa un Escudo." : "¡Es tu turno! Juega una carta o roba del mazo."
      : `Turno de ${currentPlayer?.name || "la siguiente persona"}.`;
  showToast(message, "turn");

  const banner = document.querySelector("#turn-banner");
  banner.classList.remove("turn-change");
  void banner.offsetWidth;
  banner.classList.add("turn-change");
}

function subscribeChannel(channel) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("No se pudo abrir el canal (TIMED_OUT): la conexión con Supabase tardó demasiado.")),
      12000
    );
    channel.subscribe((status, error) => {
      if (status === "SUBSCRIBED") {
        clearTimeout(timeout);
        resolve();
      } else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
        clearTimeout(timeout);
        reject(new Error(`No se pudo abrir el canal (${status})${error?.message ? `: ${error.message}` : "."}`));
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
  if (roomSubscriptionPromise) {
    const inFlight = roomSubscriptionPromise;
    const inFlightTarget = roomSubscriptionTarget;
    if (roomSubscriptionTarget === roomCode) {
      await inFlight;
      return;
    }
    try {
      await inFlight;
    } catch (error) {
      if (activeRoomCode === inFlightTarget) {
        showError(`No se pudo abrir la sala: ${error.message}`);
      }
    }
    if (roomChannel && privateChannel && subscribedRoomCode === roomCode) return;
  }

  const subscription = subscribeToRoomChannels(roomCode);
  roomSubscriptionPromise = subscription;
  roomSubscriptionTarget = roomCode;
  try {
    await subscription;
  } finally {
    if (roomSubscriptionPromise === subscription) {
      roomSubscriptionPromise = undefined;
      roomSubscriptionTarget = undefined;
    }
  }
}

async function subscribeToRoomChannels(roomCode) {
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
      const errorMessage = String(error?.message || error);
      const retryable = ["MissingPartition", "TIMED_OUT", "CHANNEL_ERROR", "CLOSED"]
        .some((signal) => errorMessage.includes(signal));
      if (attempt === 0 && retryable) {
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
    if (type === "create_room" || type === "join_room") playSound("room");
    if (type === "leave_room") {
      await resetRoomScreen();
      return { ok: true };
    }
    if (result?.roomCode) {
      applyState(result, true);
      await subscribeToRoom(result.roomCode);
    }
    return { ok: true };
  } catch (error) {
    const message = error.message || "No se pudo completar esa acción.";
    if (type === "leave_room") {
      await resetRoomScreen();
      return { ok: true };
    }
    showError(message);
    return { ok: false, error: message };
  }
}

async function resetRoomScreen() {
  await removeRoomChannels();
  roomState = undefined;
  activeRoomCode = undefined;
  stateHasPrivateHand = false;
  renderedHandIds = new Set();
  discardCardId = undefined;
  exchangeCardId = undefined;
  exchangeSelection = { ownCardId: undefined, targetCardId: undefined };
  exchangeSubmitting = false;
  exchangeError = "";
  exchangeWasPending = false;
  clearTimeout(botTurnTimer);
  clearTimeout(turnTimerTimeout);
  if (exchangeDialog.open) exchangeDialog.close();
  gameScreen.classList.remove("game-winner", "game-loser");
  localStorage.removeItem("mazo.roomCode");
  gameScreen.classList.add("hidden");
  lobbyScreen.classList.remove("hidden");
  lobbyError.textContent = "";
  renderRoomTimer();
}

function requireName() {
  const name = currentProfile?.username || nameInput.value.trim();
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
  const hand = roomState?.players.find((player) => player.id === playerId)?.hand || [];
  const card = hand.find((item) => item.id === cardId);
  if (!card) return;
  if (card.type === "swapHands") {
    if (hand.length === 1) {
      await runAction("begin_hand_exchange", { roomCode: activeRoomCode, cardId });
      return;
    }
    exchangeCardId = cardId;
    exchangeSelection = { ownCardId: undefined, targetCardId: undefined };
    renderExchangeDialog();
    return;
  }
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
  toastTimer = setTimeout(() => toast.classList.add("hidden"), type === "win" || type === "loss" ? 3000 : 2000);
}

async function requestRematch(button, roomCode) {
  if (!roomCode || button.disabled) return;
  button.disabled = true;
  try {
    await runAction("rematch", {
      roomCode,
      name: currentProfile?.username || nameInput.value.trim(),
    });
  } finally {
    button.disabled = false;
  }
}

async function submitAccountForm(event) {
  event.preventDefault();
  setAccountFeedback();
  if (!supabase) {
    setAccountFeedback("", "No se pudo conectar con Supabase.");
    return;
  }
  if (!gameScreen.classList.contains("hidden")) {
    setAccountFeedback("", "Sal de la sala antes de cambiar de cuenta.");
    return;
  }

  const email = accountEmailInput.value.trim();
  const password = accountPasswordInput.value;
  accountSubmitButton.disabled = true;
  try {
    if (accountMode === "signup") {
      const username = accountUsernameInput.value.trim();
      if (!/^[A-Za-z0-9_-]{3,18}$/.test(username)) {
        throw new Error("El nombre debe tener entre 3 y 18 letras, números o guiones bajos.");
      }
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { username } },
      });
      if (error) throw error;
      if (!data.user) throw new Error("Supabase no devolvió la cuenta creada.");
      if (data.session) {
        localStorage.removeItem("mazo.roomCode");
        await activateUser(data.user);
        setAccountFeedback("Cuenta creada. Ya puedes añadir una imagen a tu perfil.");
      } else {
        setAccountMode("signin");
        setAccountEmailInput.value = email;
        setAccountFeedback("Cuenta creada. Confirma el correo y luego inicia sesión para completar tu perfil.");
      }
      accountPasswordInput.value = "";
      return;
    }

    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    if (!data.user) throw new Error("Supabase no devolvió la sesión iniciada.");
    localStorage.removeItem("mazo.roomCode");
    await activateUser(data.user);
    accountPasswordInput.value = "";
    setAccountFeedback("Sesión iniciada. Completa tu perfil antes de crear o unirte a una sala.");
  } catch (error) {
    setAccountFeedback("", error.message || "No se pudo completar la operación de cuenta.");
  } finally {
    accountSubmitButton.disabled = false;
  }
}

async function saveProfile(event) {
  event.preventDefault();
  setAccountFeedback();
  if (!currentUser || currentUser.is_anonymous || !currentProfile) {
    setAccountFeedback("", "Inicia sesión para editar tu perfil.");
    return;
  }

  const username = profileUsernameInput.value.trim();
  const equippedCardBack = profileCardBackInput.value;
  const equippedTheme = profileThemeInput.value;
  if (!/^[A-Za-z0-9_-]{3,18}$/.test(username)) {
    setAccountFeedback("", "El nombre debe tener entre 3 y 18 letras, números o guiones bajos.");
    return;
  }
  const file = profileAvatarInput.files?.[0];
  const extensionByType = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
  if (file && !extensionByType[file.type]) {
    setAccountFeedback("", "La imagen debe ser PNG, JPEG o WebP.");
    return;
  }
  if (file && file.size > 2 * 1024 * 1024) {
    setAccountFeedback("", "La imagen no puede superar los 2 MB.");
    return;
  }

  profileSaveButton.disabled = true;
  let uploadedPath;
  let profileSaved = false;
  const previousAvatarPath = currentProfile.avatar_path;
  try {
    let avatarPath = previousAvatarPath;
    if (file) {
      avatarPath = `${currentUser.id}/${crypto.randomUUID()}.${extensionByType[file.type]}`;
      const { error } = await supabase.storage.from("avatars").upload(avatarPath, file, {
        cacheControl: "3600",
        contentType: file.type,
        upsert: false,
      });
      if (error) throw error;
      uploadedPath = avatarPath;
    }

    const { data, error } = await supabase
      .from("profiles")
      .update({
        username,
        avatar_path: avatarPath,
        equipped_card_back: equippedCardBack,
        equipped_theme: equippedTheme,
      })
      .eq("id", currentUser.id)
      .select("username, avatar_path, wins, losses, matches, streak, best_streak, xp, level, rating, ranked_tier, daily_date, daily_progress, equipped_card_back, equipped_theme")
      .single();
    if (error) throw error;
    if (!data) throw new Error("No se pudo recuperar el perfil actualizado.");

    currentProfile = { ...currentProfile, ...data };
    profileSaved = true;
    nameInput.value = data.username;
    nameInput.readOnly = true;
    profileAvatarInput.value = "";
    renderAccountDialog();
    setAccountFeedback("Perfil guardado.");

    if (previousAvatarPath && previousAvatarPath !== data.avatar_path) {
      const { error: removeError } = await supabase.storage.from("avatars").remove([previousAvatarPath]);
      if (removeError) {
        setAccountFeedback(`Perfil guardado, pero no se pudo borrar la imagen anterior: ${removeError.message}`);
      }
    }
  } catch (error) {
    let cleanupWarning = "";
    if (uploadedPath && !profileSaved) {
      try {
        const { error: cleanupError } = await supabase.storage.from("avatars").remove([uploadedPath]);
        if (cleanupError) cleanupWarning = ` No se pudo borrar la imagen subida: ${cleanupError.message}`;
      } catch (cleanupError) {
        cleanupWarning = ` No se pudo borrar la imagen subida: ${cleanupError.message}`;
      }
    }
    setAccountFeedback("", `${error.message || "No se pudo guardar el perfil."}${cleanupWarning}`);
  } finally {
    profileSaveButton.disabled = false;
  }
}

async function signOutToGuest() {
  setAccountFeedback();
  if (!supabase) {
    setAccountFeedback("", "No se pudo conectar con Supabase.");
    return;
  }
  if (!gameScreen.classList.contains("hidden")) {
    setAccountFeedback("", "Sal de la sala antes de cambiar de cuenta.");
    return;
  }
  const signOutButton = document.querySelector("#account-signout");
  signOutButton.disabled = true;
  try {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) throw signOutError;
    localStorage.removeItem("mazo.roomCode");
    currentUser = undefined;
    currentProfile = undefined;
    playerId = undefined;
    nameInput.value = "";
    nameInput.readOnly = false;
    renderAccountDialog();

    const { data, error } = await supabase.auth.signInAnonymously();
    if (error) throw error;
    if (!data.user) throw new Error("Supabase no devolvió la sesión de invitado.");
    await activateUser(data.user);
    accountDialog.close();
    showToast("Sesión cerrada. Puedes seguir jugando como invitado.");
  } catch (error) {
    if (!currentUser) {
      connectionLabel.textContent = "Desconectado";
      connectionDot.classList.remove("online");
      createRoomButton.disabled = true;
      joinRoomButton.disabled = true;
      accountButton.disabled = true;
    }
    setAccountFeedback("", error.message || "No se pudo cambiar a una sesión de invitado.");
  } finally {
    signOutButton.disabled = false;
  }
}

async function initialize() {
  createRoomButton.disabled = true;
  joinRoomButton.disabled = true;
  quickMatchButton.disabled = true;
  botMatchButton.disabled = true;
  accountButton.disabled = true;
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
    await activateUser(userData.user);
    connectionLabel.textContent = "Conectado";
    connectionDot.classList.add("online");
    createRoomButton.disabled = false;
    joinRoomButton.disabled = false;
    quickMatchButton.disabled = false;
    botMatchButton.disabled = false;
    accountButton.disabled = false;
    rematchLastButton.disabled = !localStorage.getItem("mazo.rematchCode");

    const savedRoomCode = localStorage.getItem("mazo.roomCode");
    if (savedRoomCode) {
      try {
        await subscribeToRoom(savedRoomCode);
      } catch (error) {
        await removeRoomChannels();
        localStorage.removeItem("mazo.roomCode");
        roomState = undefined;
        activeRoomCode = undefined;
        gameScreen.classList.add("hidden");
        lobbyScreen.classList.remove("hidden");
        showError(`No se pudo recuperar la sala: ${error.message}`);
      }
    }
  } catch (error) {
    connectionLabel.textContent = "Desconectado";
    connectionDot.classList.remove("online");
    lobbyError.textContent = `No se pudo conectar a Supabase: ${error.message}`;
  }
}

setAccountMode("signin");
document.querySelector("#create-room").addEventListener("click", createRoom);
document.querySelector("#join-room").addEventListener("click", joinRoom);
quickMatchButton.addEventListener("click", () => {
  const name = requireName();
  if (name) void runAction("quick_match", { name });
});
botMatchButton.addEventListener("click", () => {
  const name = requireName();
  if (name) void runAction("create_bot_match", { name, botCount: 3 });
});
rematchButton.addEventListener("click", () => {
  void requestRematch(rematchButton, roomState?.roomCode);
});
rematchLastButton.addEventListener("click", () => {
  const code = localStorage.getItem("mazo.rematchCode");
  if (!code) return;
  void requestRematch(rematchLastButton, code);
});
accountButton.addEventListener("click", () => {
  if (!gameScreen.classList.contains("hidden")) {
    showToast("Sal de la sala para gestionar tu cuenta.");
    return;
  }
  setAccountFeedback();
  renderAccountDialog();
  accountDialog.showModal();
});
document.querySelector("#account-signin-tab").addEventListener("click", () => setAccountMode("signin", true));
document.querySelector("#account-signup-tab").addEventListener("click", () => setAccountMode("signup", true));
accountForm.addEventListener("animationend", (event) => {
  if (event.animationName === "account-form-switch") accountForm.classList.remove("account-form-switch");
});
accountUsernameField.addEventListener("animationend", (event) => {
  if (event.animationName === "account-field-enter") accountUsernameField.classList.remove("account-field-enter");
});
accountForm.addEventListener("submit", (event) => void submitAccountForm(event));
profileForm.addEventListener("submit", (event) => void saveProfile(event));
accountDialog.addEventListener("close", () => {
  profileAvatarInput.value = "";
  renderProfileAvatarPreview();
});
profileAvatarInput.addEventListener("change", () => {
  renderProfileAvatarPreview(profileAvatarInput.files?.[0]);
});
document.querySelector("#account-signout").addEventListener("click", () => void signOutToGuest());
friendRequestButton.addEventListener("click", () => void sendFriendRequest());
document.querySelector("#friend-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-accept-friend]");
  if (button) void acceptFriend(button.dataset.acceptFriend);
});
exchangeDialog.addEventListener("cancel", (event) => {
  if (exchangeWasPending || exchangeSubmitting) event.preventDefault();
});
exchangeDialog.addEventListener("close", () => {
  if (!exchangeWasPending && !exchangeSubmitting) {
    exchangeCardId = undefined;
    exchangeSelection = { ownCardId: undefined, targetCardId: undefined };
  }
});
document.querySelector("#exchange-close").addEventListener("click", () => exchangeDialog.close());
document.querySelector("#confirm-exchange").addEventListener("click", () => void completeHandExchange());
document.querySelector("#open-rules").addEventListener("click", () => {
  document.querySelector("#rules-dialog").showModal();
});
const changelogDialog = document.querySelector("#changelog-dialog");
document.querySelector("#open-changelog").addEventListener("click", () => {
  changelogDialog.showModal();
});
changelogDialog.addEventListener("click", (event) => {
  if (event.target !== changelogDialog) return;
  const bounds = changelogDialog.getBoundingClientRect();
  if (
    event.clientX < bounds.left
    || event.clientX > bounds.right
    || event.clientY < bounds.top
    || event.clientY > bounds.bottom
  ) {
    changelogDialog.close();
  }
});
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => button.closest("dialog").close());
});
document.querySelector("#start-game").addEventListener("click", () => void runAction("start_game", { roomCode: activeRoomCode }));
document.querySelector("#draw-card").addEventListener("click", () => void runAction("draw_card", { roomCode: activeRoomCode }));
document.querySelector("#end-turn").addEventListener("click", () => void runAction("end_turn", { roomCode: activeRoomCode }));
document.querySelector("#leave-room").addEventListener("click", () => void runAction("leave_room", { roomCode: activeRoomCode }));
roomTimerButton.addEventListener("click", () => {
  if (activeRoomCode) void runAction("toggle_timer", { roomCode: activeRoomCode });
});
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

musicToggle.addEventListener("change", () => {
  musicEnabled = musicToggle.checked;
  void unlockAudio().catch(reportAudioError);
});
soundEffectsToggle.addEventListener("change", () => {
  soundEffectsEnabled = soundEffectsToggle.checked;
  void unlockAudio().catch(reportAudioError);
});
audioVolume.addEventListener("input", () => {
  masterVolume = Number(audioVolume.value) / 100;
  updateAudioLevels();
});
document.addEventListener("pointerdown", () => {
  void unlockAudio().catch(reportAudioError);
});
document.addEventListener("keydown", () => {
  void unlockAudio().catch(reportAudioError);
});

void initialize();
