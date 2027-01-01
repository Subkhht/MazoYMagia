const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs/promises");
const net = require("node:net");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");

const root = path.join(__dirname, "..");
const serverPath = path.join(__dirname, "..", "server.js");
const buildPath = path.join(root, "scripts", "build.js");

test("builds static GitHub Pages assets with its public Supabase config", { timeout: 10000 }, async () => {
  const packageData = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  assert.equal(packageData.version, "1.0.0");
  const build = spawnSync(process.execPath, [buildPath], {
    cwd: root,
    env: {
      ...process.env,
      SUPABASE_URL: "https://demo.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example",
    },
    encoding: "utf8",
  });

  assert.equal(build.status, 0, build.stderr);
  const config = await fs.readFile(path.join(root, "dist", "config.js"), "utf8");
  assert.equal(config, 'window.MAZO_CONFIG = Object.freeze({"supabaseUrl":"https://demo.supabase.co","publishableKey":"sb_publishable_example"});');
  assert.equal(await fs.readFile(path.join(root, "dist", ".nojekyll"), "utf8"), "");
  assert.match(await fs.readFile(path.join(root, "dist", "favicon.svg"), "utf8"), /<svg/);
  const spriteDirectory = path.join(root, "dist", "Sprites");
  const suits = ["brasa", "marea", "chispa", "niebla"];
  const numbers = ["semilla", "brote", "duende", "hongo", "farol", "golem", "dragon", "fenix"];
  const specials = ["turbina", "portal", "lluvia", "escudo", "intercambio"];
  const expectedSprites = [
    ...suits.flatMap((suit) => [
      ...numbers.map((name, value) => `${suit}-${value}-${name}.svg`),
      ...specials.map((name) => `${suit}-${name}.svg`),
    ]),
    "comodin-cometa.svg",
    "reverso.svg",
  ];
  assert.deepEqual((await fs.readdir(spriteDirectory)).sort(), expectedSprites.sort());
  await Promise.all(expectedSprites.map((sprite) => fs.access(path.join(spriteDirectory, sprite))));
});

async function findFreePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(child, port) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error("The web server exited before becoming ready.");
    try {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The web server did not become ready.");
}

test("serves the app and exposes only its public Supabase configuration", { timeout: 10000 }, async () => {
  const port = await findFreePort();
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      PORT: String(port),
      SUPABASE_URL: "https://demo.supabase.co",
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example",
    },
    stdio: "ignore",
  });

  try {
    await waitForServer(child, port);

    const [healthResponse, pageResponse, configResponse, appResponse, faviconResponse, spriteResponse] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/healthz`),
      fetch(`http://127.0.0.1:${port}/`),
      fetch(`http://127.0.0.1:${port}/config.js`),
      fetch(`http://127.0.0.1:${port}/app.js`),
      fetch(`http://127.0.0.1:${port}/favicon.svg`),
      fetch(`http://127.0.0.1:${port}/Sprites/brasa-0-semilla.svg`),
    ]);

    assert.deepEqual(await healthResponse.json(), { status: "ok" });
    assert.equal(pageResponse.status, 200);
    const page = await pageResponse.text();
    assert.match(page, /type="module" src="\.\/app\.js"/);
    assert.match(page, /src="\.\/config\.js"/);
    assert.match(page, /rel="icon" type="image\/svg\+xml" href="\.\/favicon\.svg"/);
    assert.match(page, /href="\.\/style\.css"/);
    assert.match(page, /href="\.\/" aria-label="Mazo y Magia, inicio"/);
    assert.match(page, /v1\.0\.0/);
    assert.match(page, /id="open-changelog"[^>]*aria-label="Historial de cambios, versión 1\.0\.0"[^>]*aria-haspopup="dialog"[^>]*aria-controls="changelog-dialog"/);
    assert.match(page, /id="open-rules"[^>]*aria-haspopup="dialog"[^>]*aria-controls="rules-dialog">¿Cómo jugar\?<\/button>/);
    assert.match(page, /id="open-account"[^>]*aria-label="Crear cuenta o iniciar sesión"/);
    assert.match(page, /<details class="audio-menu" id="audio-settings">/);
    assert.match(page, /id="music-enabled" type="checkbox" checked/);
    assert.match(page, /id="sound-effects-enabled" type="checkbox" checked/);
    assert.match(page, /id="audio-volume" type="range"/);
    assert.match(page, /src="\.\/Sprites\/brasa-7-fenix\.svg"/);
    assert.match(page, /<dialog[^>]*id="rules-dialog"[^>]*aria-labelledby="rules-title"/);
    assert.match(page, /<dialog[^>]*id="changelog-dialog"[^>]*aria-labelledby="changelog-title"/);
    assert.match(page, /<dialog[^>]*id="account-dialog"[^>]*aria-labelledby="account-title"/);
    assert.match(page, /id="account-email" type="email"/);
    assert.match(page, /id="account-password" type="password"/);
    assert.match(page, /id="profile-avatar-file" type="file" accept="image\/png,image\/jpeg,image\/webp"/);
    assert.match(page, /<b>Escudo<\/b><small>Si coincide por color, puedes jugarlo como carta normal/);
    assert.match(page, /<b>Intercambio<\/b><small>Elige a otra persona y cambia una carta/);
    assert.match(page, /NOVEDADES · VERSIÓN 1\.0\.0/);
    assert.match(page, /<span class="version-badge">v1\.0\.0<\/span>/);
    assert.match(page, /id="room-timer"/);
    assert.match(page, /id="turn-timer"/);
    assert.match(page, /class="changelog-entry changelog-current"/);
    assert.match(page, /<details class="changelog-entry changelog-archive"/);
    assert.match(page, /id="exchange-dialog"[^>]*aria-labelledby="exchange-title"/);
    assert.match(page, /id="exchange-player-options"/);
    assert.match(page, /id="exchange-target-cards"/);
    assert.match(page, /class="hand-action-button draw-action" id="draw-card"/);
    assert.match(page, /class="hand-action-button pass-action hidden" id="end-turn"/);
    assert.equal(configResponse.headers.get("cache-control"), "no-store");
    const config = await configResponse.text();
    assert.match(config, /https:\/\/demo\.supabase\.co/);
    assert.match(config, /sb_publishable_example/);
    assert.doesNotMatch(config, /service_role|sb_secret/);
    assert.equal(appResponse.status, 200);
    const app = await appResponse.text();
    const appSource = await fs.readFile(path.join(root, "public", "app.js"), "utf8");
    assert.match(app, /game_action/);
    assert.match(app, /signInWithPassword/);
    assert.match(app, /storage\.from\("avatars"\)/);
    assert.match(app, /begin_hand_exchange/);
    assert.match(app, /complete_hand_exchange/);
    assert.match(app, /exchangeTargetHand/);
    assert.match(appSource, /function cardSprite\(card\)/);
    assert.match(appSource, /comodin-cometa\.svg/);
    assert.match(appSource, /cardSprite\(card\)/);
    assert.match(appSource, /quick_match/);
    assert.match(appSource, /create_bot_match/);
    assert.match(appSource, /bot_turn/);
    assert.match(appSource, /rematch/);
    assert.match(appSource, /if \(botGame\)/);
    assert.match(appSource, /resolve_turn_timer/);
    assert.match(appSource, /toggle_timer/);
    assert.match(appSource, /async function requestRematch/);
    assert.match(appSource, /type === "win" \|\| type === "loss" \? 3000 : 2000/);
    assert.match(appSource, /nextState\.rematchRoomCode/);
    assert.match(appSource, /subscribeToRoom\(rematchRoomCode\)/);
    assert.match(appSource, /const sameRoom = roomState\?\.roomCode === nextState\.roomCode/);
    assert.match(appSource, /roomState && sameRoom && nextRevision < currentRevision/);
    assert.match(appSource, /const previousHand = sameRoom/);
    assert.match(appSource, /refreshProgressAfterMatch\(roomState\.roomCode\)/);
    assert.match(appSource, /const retryable = \["MissingPartition", "TIMED_OUT", "CHANNEL_ERROR", "CLOSED"\]/);
    assert.match(appSource, /errorMessage\.includes\(signal\)/);
    assert.match(appSource, /let roomSubscriptionPromise/);
    assert.match(appSource, /async function subscribeToRoomChannels/);
    assert.match(appSource, /async function resetRoomScreen/);
    assert.match(appSource, /if \(type === "leave_room"\)/);
    assert.match(appSource, /function scheduleAmbientChord\(\)/);
    assert.match(appSource, /new window\.AudioContext\(\)/);
    assert.match(appSource, /playSound\("draw"\)/);
    assert.ok(
      appSource.indexOf('musicToggle.addEventListener("change"')
        > appSource.indexOf('roomInput.addEventListener("keydown"'),
      "Audio controls must be registered during app startup."
    );
    assert.match(app, /pendingDraw/);
    assert.equal(faviconResponse.headers.get("content-type"), "image/svg+xml");
    assert.equal(spriteResponse.status, 200);
    assert.equal(spriteResponse.headers.get("content-type"), "image/svg+xml");
    assert.match(await spriteResponse.text(), /<svg/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exitPromise = once(child, "exit");
      child.kill("SIGTERM");
      await exitPromise;
    }
  }
});

test("shows the one-way exchange flow and keeps the selected hand private", async () => {
  const page = await fs.readFile(path.join(root, "public", "index.html"), "utf8");
  const app = await fs.readFile(path.join(root, "public", "app.js"), "utf8");
  const styles = await fs.readFile(path.join(root, "public", "style.css"), "utf8");
  const migration = await fs.readFile(
    path.join(root, "supabase", "migrations", "20261231030000_targeted_card_exchange.sql"),
    "utf8"
  );
  const fixMigration = await fs.readFile(
    path.join(root, "supabase", "migrations", "20261231040000_fix_hand_exchange_confirmation.sql"),
    "utf8"
  );
  const progressionMigration = await fs.readFile(
    path.join(root, "supabase", "migrations", "20261231050000_progression_quick_match.sql"),
    "utf8"
  );
  const timerMigration = await fs.readFile(
    path.join(root, "supabase", "migrations", "20261231060000_real_player_timer.sql"),
    "utf8"
  );
  const eloMigration = await fs.readFile(
    path.join(root, "supabase", "migrations", "20270101000000_classic_elo.sql"),
    "utf8"
  );
  const progressionFixMigration = await fs.readFile(
    path.join(root, "supabase", "migrations", "20270101010000_fix_progression_recording.sql"),
    "utf8"
  );
  const shieldMigration = await fs.readFile(
    path.join(root, "supabase", "migrations", "20270101020000_play_shield_normally.sql"),
    "utf8"
  );

  assert.match(page, /id="exchange-player-options"/);
  assert.match(page, /id="exchange-target-cards"/);
  assert.match(page, /id="exchange-player-status"/);
  assert.doesNotMatch(page, /exchange-leave-room|Abandonar la sala/);
  assert.match(app, /begin_hand_exchange/);
  assert.match(app, /complete_hand_exchange/);
  assert.match(app, /result\.ok \? "" : result\.error/);
  assert.match(app, /exchangeWasPending \|\| exchangeSubmitting/);
  assert.match(app, /setAccountMode\("signup", true\)/);
  assert.match(styles, /@keyframes account-form-switch/);
  assert.match(styles, /@starting-style/);
  assert.match(styles, /prefers-reduced-motion: reduce/);
  assert.match(migration, /p_state - 'deck' - 'discard' - 'pendingExchange'/);
  assert.match(migration, /v_pending_exchange ->> 'actorId' = p_user_id::text/);
  assert.match(migration, /'exchangeTargetHand', v_exchange_target_hand/);
  assert.match(fixMigration, /if v_action_type is distinct from 'complete_hand_exchange' then/);
  assert.match(fixMigration, /game_action_pending_exchange/);
  assert.doesNotMatch(progressionMigration, /v_result := public\.game_action_v020\(jsonb_build_object\('type', 'join_room'[^\n]*\n\s*end;/);
  assert.doesNotMatch(progressionMigration, /insert into public\.match_players[\s\S]*?values \([^\n]*\n\s*end;/);
  assert.match(progressionMigration, /if v_action_type = 'leave_room' then[\s\S]*not exists[\s\S]*return jsonb_build_object\('left', true\)/);
  assert.match(progressionMigration, /drop policy if exists "Players can read their match history"/);
  assert.match(progressionMigration, /to_regprocedure\('public\.game_action_v020\(jsonb\)'\) is null/);
  assert.match(progressionMigration, /state ->> 'sourceRoomCode' = v_source_room_code/);
  assert.match(progressionMigration, /'sourceRoomCode', v_source_room_code/);
  assert.match(progressionMigration, /v_source_mode := v_state ->> 'mode'/);
  assert.match(progressionMigration, /'mode', case when v_source_mode = 'bots' then 'bots' else 'rematch' end/);
  assert.match(progressionMigration, /'rematchRoomCode', v_room_code/);
  assert.match(progressionMigration, /if v_action_type = 'start_game' then[\s\S]*delete from public\.game_rooms where code = v_state ->> 'sourceRoomCode'/);
  assert.match(timerMigration, /if v_action_type in \('toggle_timer', 'resolve_turn_timer'\) then/);
  assert.match(timerMigration, /interval '60 seconds'/);
  assert.match(timerMigration, /greatest\(1, \(v_player_count \+ 1\) \/ 2\)/);
  assert.match(timerMigration, /No hay revancha disponible en partidas contra bots/);
  assert.match(timerMigration, /if v_action_type in \('play_card', 'begin_hand_exchange', 'complete_hand_exchange', 'draw_card', 'end_turn'\)[\s\S]*return public\.game_action\(jsonb_build_object\([\s\S]*'resolve_turn_timer'/);
  assert.match(eloMigration, /v_mode <> 'bots' and v_human_player_count > 1/);
  assert.match(eloMigration, /v_expected_score := 1 \/ \(/);
  assert.match(eloMigration, /v_delta := round\([\s\S]*32 \*\s*\(\(case when v_won then 1 else 0 end\) - v_expected_score\)/);
  assert.match(eloMigration, /jsonb_object_agg\(player\.value ->> 'id', coalesce\(profile\.rating, 1000\)\)/);
  assert.match(eloMigration, /left join public\.profiles as profile/);
  assert.match(eloMigration, /player\.value ->> 'isBot' is distinct from 'true'/);
  assert.match(eloMigration, /rating\.key <> v_profile\.id::text/);
  assert.match(progressionFixMigration, /v_profile public\.profiles;/);
  assert.match(progressionFixMigration, /private\.reset_and_increment_daily\(v_profile, 'plays'\)/);
  assert.match(progressionFixMigration, /raise warning 'No se pudo guardar la progresión de la partida/);
  assert.match(app, /if \(pendingDraw > 0\) return card\.type === "shield"/);
  assert.match(app, /changelogDialog\.addEventListener\("click", \(event\) => \{[\s\S]*event\.target !== changelogDialog[\s\S]*changelogDialog\.close\(\)/);
  assert.match(shieldMigration, /v_card ->> 'type' is distinct from 'shield'/);
  assert.match(shieldMigration, /v_pending_draw > 0[\s\S]*return public\.game_action_legacy_pre_shield\(p_action\)/);
  assert.match(shieldMigration, /v_card ->> 'color'[\s\S]*v_top_card ->> 'type'/);
  assert.match(shieldMigration, /private\.advance_game_turn\(v_state, 1\)/);
  assert.match(migration, /revoke all on function public\.game_action_legacy\(jsonb\)/);
});
