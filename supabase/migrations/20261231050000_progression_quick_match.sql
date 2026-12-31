alter table public.profiles
  add column if not exists wins integer not null default 0,
  add column if not exists losses integer not null default 0,
  add column if not exists matches integer not null default 0,
  add column if not exists streak integer not null default 0,
  add column if not exists best_streak integer not null default 0,
  add column if not exists xp integer not null default 0,
  add column if not exists level integer not null default 1,
  add column if not exists rating integer not null default 1000,
  add column if not exists ranked_tier text not null default 'Aprendiz',
  add column if not exists daily_date date,
  add column if not exists daily_progress jsonb not null default '{}'::jsonb,
  add column if not exists equipped_card_back text not null default 'reverso',
  add column if not exists equipped_theme text not null default 'magia';

create table if not exists public.match_history (
  id uuid primary key default gen_random_uuid(),
  room_code text,
  winner_id uuid references auth.users(id) on delete set null,
  mode text not null default 'standard',
  player_count integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.match_players (
  match_id uuid not null references public.match_history(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  won boolean not null,
  rating_delta integer not null default 0,
  xp_delta integer not null default 0,
  primary key (match_id, user_id)
);

create table if not exists public.cosmetic_items (
  id text primary key,
  kind text not null check (kind in ('card_back', 'theme', 'avatar_frame')),
  name text not null,
  unlock_level integer not null default 1
);

insert into public.cosmetic_items(id, kind, name, unlock_level) values
  ('reverso', 'card_back', 'Reverso mágico', 1),
  ('brasa', 'card_back', 'Reverso de brasa', 3),
  ('marea', 'card_back', 'Reverso de marea', 5),
  ('magia', 'theme', 'Magia oscura', 1),
  ('bosque', 'theme', 'Bosque encantado', 4),
  ('cosmos', 'theme', 'Cielo nocturno', 8),
  ('sin-marco', 'avatar_frame', 'Sin marco', 1),
  ('dorado', 'avatar_frame', 'Marco dorado', 6)
on conflict (id) do nothing;

create table if not exists public.player_cosmetics (
  user_id uuid not null references auth.users(id) on delete cascade,
  cosmetic_id text not null references public.cosmetic_items(id) on delete cascade,
  unlocked_at timestamptz not null default now(),
  primary key (user_id, cosmetic_id)
);

create table if not exists public.friendships (
  requester_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  primary key (requester_id, recipient_id),
  check (requester_id <> recipient_id)
);

create table if not exists public.matchmaking_queue (
  user_id uuid primary key references auth.users(id) on delete cascade,
  mode text not null default 'standard',
  rating integer not null default 1000,
  joined_at timestamptz not null default now()
);

alter table public.match_history enable row level security;
alter table public.match_players enable row level security;
alter table public.cosmetic_items enable row level security;
alter table public.player_cosmetics enable row level security;
alter table public.friendships enable row level security;
alter table public.matchmaking_queue enable row level security;

revoke all on public.match_history, public.match_players, public.cosmetic_items,
  public.player_cosmetics, public.friendships, public.matchmaking_queue
  from public, anon, authenticated;
grant select on public.cosmetic_items to authenticated;
grant select, insert, update, delete on public.player_cosmetics to authenticated;
grant select, insert, update, delete on public.friendships to authenticated;
grant insert, delete on public.matchmaking_queue to authenticated;

drop policy if exists "Players can read their match history" on public.match_history;
create policy "Players can read their match history"
on public.match_history for select to authenticated
using (exists (
  select 1 from public.match_players
  where match_players.match_id = match_history.id
    and match_players.user_id = auth.uid()
));

drop policy if exists "Players can read their match entries" on public.match_players;
create policy "Players can read their match entries"
on public.match_players for select to authenticated
using (user_id = auth.uid());

drop policy if exists "Players can read owned cosmetics" on public.player_cosmetics;
create policy "Players can read owned cosmetics"
on public.player_cosmetics for select to authenticated
using (user_id = auth.uid());

drop policy if exists "Players can manage friendship sides" on public.friendships;
create policy "Players can manage friendship sides"
on public.friendships for all to authenticated
using (requester_id = auth.uid() or recipient_id = auth.uid())
with check (requester_id = auth.uid() or recipient_id = auth.uid());

drop policy if exists "Players can manage their matchmaking entry" on public.matchmaking_queue;
create policy "Players can manage their matchmaking entry"
on public.matchmaking_queue for all to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

create or replace function private.reset_and_increment_daily(p_profile public.profiles, p_key text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_progress jsonb;
begin
  if p_profile.daily_date is distinct from current_date then
    v_progress := jsonb_build_object('win', 0, 'plays', 0, 'shields', 0, 'exchanges', 0);
  else
    v_progress := coalesce(p_profile.daily_progress, '{}'::jsonb);
  end if;
  v_progress := jsonb_set(v_progress, array[p_key], to_jsonb(coalesce((v_progress ->> p_key)::integer, 0) + 1), true);
  return v_progress;
end;
$$;

create or replace function private.record_match_result(
  p_room_code text,
  p_state jsonb,
  p_winner_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_match_id uuid;
  v_player record;
  v_won boolean;
  v_delta integer;
  v_xp integer;
  v_profile record;
  v_progress jsonb;
  v_level integer;
  v_tier text;
  v_mode text := coalesce(p_state ->> 'mode', 'standard');
  v_player_count integer := jsonb_array_length(coalesce(p_state -> 'players', '[]'::jsonb));
begin
  if coalesce(p_state ->> 'statsRecorded', 'false') = 'true' then
    return;
  end if;

  insert into public.match_history(room_code, winner_id, mode, player_count)
  values (p_room_code, p_winner_id, v_mode, v_player_count)
  returning id into v_match_id;

  for v_player in
    select player.value ->> 'id' as id,
           player.value ->> 'name' as name
    from jsonb_array_elements(coalesce(p_state -> 'players', '[]'::jsonb)) with ordinality as player(value, ordinality)
  loop
    if v_player.id !~ '^[0-9a-f-]{36}$' then
      continue;
    end if;
    if exists (
      select 1 from auth.users where id = v_player.id::uuid
    ) then
      v_won := v_player.id::uuid = p_winner_id;
      v_delta := case when v_won then 18 else -12 end;
      v_xp := case when v_won then 40 else 18 end;

      select * into v_profile
      from public.profiles
      where id = v_player.id::uuid;

      if v_profile.id is not null then
        v_level := greatest(1, floor((coalesce(v_profile.xp, 0) + v_xp) / 100.0) + 1);
        v_tier := case
          when coalesce(v_profile.rating, 1000) + v_delta >= 1600 then 'Maestro'
          when coalesce(v_profile.rating, 1000) + v_delta >= 1300 then 'Hechicero'
          when coalesce(v_profile.rating, 1000) + v_delta >= 1100 then 'Explorador'
          else 'Aprendiz'
        end;
        v_progress := private.reset_and_increment_daily(v_profile, 'plays');
        if v_won then
          v_progress := jsonb_set(
            v_progress,
            array['win'],
            to_jsonb(coalesce((v_progress ->> 'win')::integer, 0) + 1),
            true
          );
        end if;

        update public.profiles
        set wins = coalesce(wins, 0) + case when v_won then 1 else 0 end,
            losses = coalesce(losses, 0) + case when v_won then 0 else 1 end,
            matches = coalesce(matches, 0) + 1,
            streak = case when v_won then coalesce(streak, 0) + 1 else 0 end,
            best_streak = greatest(coalesce(best_streak, 0), case when v_won then coalesce(streak, 0) + 1 else 0 end),
            xp = coalesce(xp, 0) + v_xp,
            level = v_level,
            rating = greatest(0, coalesce(rating, 1000) + v_delta),
            ranked_tier = v_tier,
            daily_date = current_date,
            daily_progress = v_progress
        where id = v_profile.id;

        insert into public.player_cosmetics(user_id, cosmetic_id)
        select v_profile.id, cosmetic_items.id
        from public.cosmetic_items
        where cosmetic_items.unlock_level <= v_level
        on conflict do nothing;

        insert into public.match_players(match_id, user_id, won, rating_delta, xp_delta)
        values (v_match_id, v_profile.id, v_won, v_delta, v_xp);
      end if;
    end if;
  end loop;

  update public.game_rooms
  set state = p_state || jsonb_build_object('statsRecorded', true)
  where code = p_room_code;
end;
$$;

revoke all on function private.reset_and_increment_daily(public.profiles, text) from public, anon, authenticated;
revoke all on function private.record_match_result(text, jsonb, uuid) from public, anon, authenticated;

do $$
begin
  if to_regprocedure('public.game_action_v020(jsonb)') is null then
    if to_regprocedure('public.game_action(jsonb)') is null then
      raise exception 'No se encontró public.game_action(jsonb) para instalar la progresión.';
    end if;
    execute 'alter function public.game_action(jsonb) rename to game_action_v020';
  end if;
end;
$$;
revoke all on function public.game_action_v020(jsonb) from public, anon, authenticated;

create or replace function public.game_action(p_action jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_action_type text;
  v_room_code text;
  v_result jsonb;
  v_state jsonb;
  v_room record;
  v_player_count integer;
  v_index integer;
  v_name text;
  v_winner_id uuid;
  v_players jsonb;
  v_room_alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bot_id uuid;
  v_bot_count integer;
  v_player jsonb;
  v_hand jsonb;
  v_card jsonb;
  v_card_index integer;
  v_top_card jsonb;
  v_discard jsonb;
  v_draw jsonb;
  v_player_index integer;
  v_source_room_code text;
  v_source_state jsonb;
  v_source_mode text;
  v_room_member_ids uuid[];
  v_progress jsonb;
  v_profile record;
begin
  if v_user_id is null then
    raise exception 'Inicia una sesión de invitado para jugar.';
  end if;
  if p_action is null or jsonb_typeof(p_action) <> 'object' then
    raise exception 'La acción no es válida.';
  end if;
  v_action_type := p_action ->> 'type';
  v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));

  if v_action_type = 'leave_room' then
    if v_room_code !~ '^[A-Z0-9]{5}$' then
      return jsonb_build_object('left', true);
    end if;
    if not exists (
      select 1
      from public.game_room_members
      where room_code = v_room_code
        and user_id = v_user_id
    ) then
      return jsonb_build_object('left', true);
    end if;
  end if;

  if v_action_type = 'play_card' then
    select state into v_state
    from public.game_rooms
    where code = v_room_code;
    select card.value
    into v_card
    from jsonb_array_elements(coalesce(v_state -> 'players', '[]'::jsonb)) as player(value)
    cross join lateral jsonb_array_elements(coalesce(player.value -> 'hand', '[]'::jsonb)) as card(value)
    where player.value ->> 'id' = v_user_id::text
      and card.value ->> 'id' = p_action ->> 'cardId';
    if v_card ->> 'type' in ('shield', 'swapHands') then
      select * into v_profile from public.profiles where id = v_user_id;
      v_progress := case
        when v_profile.daily_date is distinct from current_date then
          jsonb_build_object('win', 0, 'plays', 0, 'shields', 0, 'exchanges', 0)
        else coalesce(v_profile.daily_progress, '{}'::jsonb)
      end;
      v_progress := jsonb_set(
        v_progress,
        array[case when v_card ->> 'type' = 'shield' then 'shields' else 'exchanges' end],
        to_jsonb(coalesce((v_progress ->> case when v_card ->> 'type' = 'shield' then 'shields' else 'exchanges' end)::integer, 0) + 1),
        true
      );
      update public.profiles
      set daily_date = current_date,
          daily_progress = v_progress
      where id = v_user_id;
    end if;
  end if;

  if v_action_type = 'quick_match' then
    v_name := left(regexp_replace(btrim(coalesce(p_action ->> 'name', '')), '[[:space:]]+', ' ', 'g'), 18);
    if v_name = '' then
      select username into v_name from public.profiles where id = v_user_id;
    end if;
    if v_name is null or btrim(v_name) = '' then
      v_name := 'Jugador';
    end if;

    select code, state into v_room_code, v_state
    from public.game_rooms
    where state ->> 'status' = 'waiting'
      and state ->> 'mode' = 'quick'
      and jsonb_array_length(state -> 'players') < 50
    order by updated_at desc
    limit 1;

    if v_room_code is null then
      v_result := public.game_action_v020(jsonb_build_object('type', 'create_room', 'name', v_name));
      v_room_code := v_result ->> 'roomCode';
      update public.game_rooms
      set state = state || jsonb_build_object('mode', 'quick')
      where code = v_room_code;
    else
      v_result := public.game_action_v020(jsonb_build_object('type', 'join_room', 'roomCode', v_room_code, 'name', v_name));
    end if;

    select state into v_state from public.game_rooms where code = v_room_code;
    return private.project_game_state(v_state, v_user_id);
  end if;

  if v_action_type = 'create_bot_match' then
    v_name := left(regexp_replace(btrim(coalesce(p_action ->> 'name', '')), '[[:space:]]+', ' ', 'g'), 18);
    if v_name = '' then
      select username into v_name from public.profiles where id = v_user_id;
    end if;
    v_name := coalesce(nullif(v_name, ''), 'Jugador');
    v_result := public.game_action_v020(jsonb_build_object('type', 'create_room', 'name', v_name));
    v_room_code := v_result ->> 'roomCode';
    v_bot_count := least(greatest(coalesce((p_action ->> 'botCount')::integer, 1), 1), 49);

    select state into v_state from public.game_rooms where code = v_room_code for update;
    v_players := v_state -> 'players';
    for v_index in 1..v_bot_count loop
      v_bot_id := gen_random_uuid();
      v_players := v_players || jsonb_build_array(jsonb_build_object(
        'id', v_bot_id,
        'name', case v_index
          when 1 then 'Bot Luna'
          when 2 then 'Bot Sol'
          when 3 then 'Bot Trueno'
          else 'Bot ' || v_index::text
        end,
        'isBot', true,
        'hand', '[]'::jsonb
      ));
    end loop;
    v_state := v_state || jsonb_build_object(
      'players', v_players,
      'mode', 'bots'
    );
    update public.game_rooms set state = v_state where code = v_room_code;
    return private.project_game_state(v_state, v_user_id);
  end if;

  if v_action_type = 'bot_turn' then
    v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
    select state into v_state from public.game_rooms where code = v_room_code for update;
    if not found or v_state ->> 'status' <> 'playing' then
      return v_state;
    end if;

    v_player_count := jsonb_array_length(v_state -> 'players');
    v_player := null;
    v_index := -1;
    for v_index in 0..v_player_count - 1 loop
      if (v_state -> 'players' -> v_index ->> 'id') = (v_state ->> 'currentPlayerId') then
        v_player := v_state -> 'players' -> v_index;
        exit;
      end if;
    end loop;
    if coalesce((v_player ->> 'isBot')::boolean, false) is false then
      return private.project_game_state(v_state, v_user_id);
    end if;

    v_hand := v_player -> 'hand';
    v_discard := coalesce(v_state -> 'discard', '[]'::jsonb);
    v_top_card := v_discard -> (jsonb_array_length(v_discard) - 1);
    v_card_index := -1;
    v_card := null;
    select ordinality::integer - 1 into v_player_index
    from jsonb_array_elements(v_state -> 'players') with ordinality
    where value ->> 'id' = v_state ->> 'currentPlayerId';

    for v_index in 0..jsonb_array_length(v_hand) - 1 loop
      v_card := v_hand -> v_index;
      if v_card ->> 'type' <> 'shield'
        and (
          v_card ->> 'type' = 'wild'
          or v_card ->> 'color' = (v_state ->> 'currentColor')
          or (
            v_card ->> 'type' = 'number'
            and v_top_card ->> 'type' = 'number'
            and v_card ->> 'value' = v_top_card ->> 'value'
          )
        )
      then
        v_card_index := v_index;
        exit;
      end if;
    end loop;

    if v_card_index >= 0 then
      v_card := v_hand -> v_card_index;
      v_hand := v_hand - v_card_index;
      v_discard := v_discard || jsonb_build_array(v_card);
      v_state := v_state || jsonb_build_object(
        'players', jsonb_set(v_state -> 'players', array[v_player_index::text, 'hand'], v_hand),
        'discard', v_discard,
        'currentColor', coalesce(v_card ->> 'color', 'coral'),
        'drew', false
      );
      if jsonb_array_length(v_hand) = 0 then
        v_state := v_state || jsonb_build_object('status', 'finished', 'winnerId', v_state ->> 'currentPlayerId', 'pendingDraw', 0);
      elsif v_card ->> 'type' = 'skip' then
        v_state := private.advance_game_turn(v_state, 2);
      elsif v_card ->> 'type' = 'reverse' then
        v_state := v_state || jsonb_build_object('direction', -coalesce((v_state ->> 'direction')::integer, 1));
        v_state := private.advance_game_turn(v_state, 1);
      elsif v_card ->> 'type' = 'drawTwo' then
        v_state := v_state || jsonb_build_object('pendingDraw', 2);
        v_state := private.advance_game_turn(v_state, 1);
      else
        v_state := private.advance_game_turn(v_state, 1);
      end if;
    else
      v_draw := private.draw_game_card(v_state -> 'deck', v_state -> 'discard');
      v_card := v_draw -> 'card';
      v_hand := v_hand || jsonb_build_array(v_card);
      v_state := v_state || jsonb_build_object(
        'players', jsonb_set(v_state -> 'players', array[v_player_index::text, 'hand'], v_hand),
        'deck', v_draw -> 'deck',
        'discard', v_draw -> 'discard',
        'drew', true
      );
      v_state := private.advance_game_turn(v_state, 1);
    end if;

    v_state := v_state || jsonb_build_object('revision', coalesce((v_state ->> 'revision')::integer, 0) + 1);
    update public.game_rooms set state = v_state where code = v_room_code;
    if v_state ->> 'status' = 'finished'
      and coalesce(v_state ->> 'statsRecorded', 'false') <> 'true'
    then
      begin
        perform private.record_match_result(
          v_room_code,
          v_state,
          (v_state ->> 'winnerId')::uuid
        );
      exception when others then
        null;
      end;
      select state into v_state from public.game_rooms where code = v_room_code;
    end if;
    return private.publish_game_state(v_room_code, v_state, v_user_id, '{}'::uuid[]);
  end if;

  if v_action_type = 'rematch' then
    v_source_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
    select state into v_state
    from public.game_rooms
    where code = v_source_room_code
    for update;
    if not found then
      select code, state into v_room_code, v_state
      from public.game_rooms
      where state ->> 'sourceRoomCode' = v_source_room_code
        and state ->> 'status' in ('waiting', 'playing')
        and exists (
          select 1
          from public.game_room_members
          where room_code = game_rooms.code
            and user_id = v_user_id
        )
      limit 1;
      if found then
        return private.project_game_state(v_state, v_user_id);
      end if;
      raise exception 'La partida ya no está disponible.';
    end if;
    if not exists (
      select 1
      from public.game_room_members
      where room_code = v_source_room_code
        and user_id = v_user_id
    ) then
      raise exception 'No perteneces a esta partida.';
    end if;

    select code, state into v_room_code, v_result
    from public.game_rooms
    where state ->> 'sourceRoomCode' = v_source_room_code
      and state ->> 'status' in ('waiting', 'playing')
      and exists (
        select 1
        from public.game_room_members
        where room_code = game_rooms.code
          and user_id = v_user_id
      )
    limit 1;
    if found then
      return private.project_game_state(v_result, v_user_id);
    end if;
    if v_state ->> 'status' <> 'finished' then
      raise exception 'Solo puedes pedir revancha al terminar la partida.';
    end if;
    v_source_mode := v_state ->> 'mode';

    v_name := left(regexp_replace(btrim(coalesce(p_action ->> 'name', '')), '[[:space:]]+', ' ', 'g'), 18);
    if v_name = '' then
      select username into v_name from public.profiles where id = v_user_id;
    end if;
    v_name := coalesce(nullif(v_name, ''), 'Jugador');
    v_result := public.game_action_v020(jsonb_build_object('type', 'create_room', 'name', v_name));
    v_room_code := v_result ->> 'roomCode';
    v_players := v_state -> 'players';

    v_players := (
      select coalesce(jsonb_agg(
        jsonb_set(player.value, '{hand}', '[]'::jsonb)
        order by player.ordinality
      ), '[]'::jsonb)
      from jsonb_array_elements(coalesce(v_players, '[]'::jsonb)) with ordinality as player(value, ordinality)
      where player.value ->> 'isBot' is distinct from 'true'
    );

    if v_state ->> 'mode' = 'bots' then
      select count(*) into v_bot_count
      from jsonb_array_elements(coalesce(v_state -> 'players', '[]'::jsonb)) as player(value)
      where player.value ->> 'isBot' = 'true';
      for v_index in 1..v_bot_count loop
        v_players := v_players || jsonb_build_array(jsonb_build_object(
          'id', gen_random_uuid(),
          'name', case v_index
            when 1 then 'Bot Luna'
            when 2 then 'Bot Sol'
            when 3 then 'Bot Trueno'
            else 'Bot ' || v_index::text
          end,
          'isBot', true,
          'hand', '[]'::jsonb
        ));
      end loop;
    end if;

    select state into v_state from public.game_rooms where code = v_room_code for update;
    v_state := v_state || jsonb_build_object(
      'players', v_players,
      'hostId', v_user_id,
      'status', 'waiting',
      'mode', case when v_source_mode = 'bots' then 'bots' else 'rematch' end,
      'rematch', true,
      'sourceRoomCode', v_source_room_code
    );
    for v_index in 0..jsonb_array_length(v_players) - 1 loop
      if v_players -> v_index ->> 'isBot' is distinct from 'true' then
        insert into public.game_room_members(room_code, user_id)
        values (v_room_code, (v_players -> v_index ->> 'id')::uuid)
        on conflict do nothing;
      end if;
    end loop;
    update public.game_rooms set state = v_state where code = v_room_code;

    select state into v_source_state
    from public.game_rooms
    where code = v_source_room_code
    for update;
    v_source_state := v_source_state || jsonb_build_object('rematchRoomCode', v_room_code);
    select array_agg(user_id) into v_room_member_ids
    from public.game_room_members
    where room_code = v_source_room_code;
    perform private.publish_game_state(
      v_source_room_code,
      v_source_state,
      v_user_id,
      v_room_member_ids
    );

    return private.publish_game_state(v_room_code, v_state, v_user_id, '{}'::uuid[]);
  end if;

  v_result := public.game_action_v020(p_action);

  if v_action_type = 'start_game' then
    v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
    select state into v_state from public.game_rooms where code = v_room_code;
    if v_state ->> 'sourceRoomCode' is not null then
      delete from public.game_rooms where code = v_state ->> 'sourceRoomCode';
    end if;
  end if;

  if v_action_type in ('play_card', 'complete_hand_exchange', 'draw_card', 'end_turn', 'leave_room') then
    v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
    select state into v_state from public.game_rooms where code = v_room_code;
    if v_state ->> 'status' = 'finished'
      and coalesce(v_state ->> 'statsRecorded', 'false') <> 'true'
    then
      begin
        v_winner_id := (v_state ->> 'winnerId')::uuid;
        perform private.record_match_result(v_room_code, v_state, v_winner_id);
        select state into v_state from public.game_rooms where code = v_room_code;
      exception when others then
        -- Match recording must never block the game action.
        null;
      end;
    end if;
  end if;

  return v_result;
end;
$$;

revoke all on function public.game_action(jsonb) from public, anon, authenticated;
grant execute on function public.game_action(jsonb) to authenticated;
grant insert, delete on public.matchmaking_queue to authenticated;
