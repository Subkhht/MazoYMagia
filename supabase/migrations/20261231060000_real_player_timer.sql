do $$
begin
  if to_regprocedure('public.game_action_v030(jsonb)') is null then
    if to_regprocedure('public.game_action(jsonb)') is null then
      raise exception 'No se encontró public.game_action(jsonb) para instalar el temporizador.';
    end if;
    execute 'alter function public.game_action(jsonb) rename to game_action_v030';
  end if;
end;
$$;

revoke all on function public.game_action_v030(jsonb) from public, anon, authenticated;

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
  v_state jsonb;
  v_previous_state jsonb;
  v_updated_state jsonb;
  v_players jsonb;
  v_player jsonb;
  v_hand jsonb;
  v_votes jsonb;
  v_result jsonb;
  v_draw jsonb;
  v_card jsonb;
  v_player_count integer;
  v_vote_count integer;
  v_required_votes integer;
  v_player_index integer := -1;
  v_pending_draw integer;
  v_index integer;
  v_private_user_ids uuid[];
  v_timer_player_id uuid;
  v_turn_changed boolean;
begin
  if v_user_id is null then
    raise exception 'Inicia una sesión de invitado para jugar.';
  end if;
  if p_action is null or jsonb_typeof(p_action) <> 'object' then
    raise exception 'La acción no es válida.';
  end if;

  v_action_type := p_action ->> 'type';
  v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));

  if v_action_type = 'rematch' then
    select state into v_state
    from public.game_rooms
    where code = v_room_code;

    if v_state is not null
      and not exists (
        select 1
        from public.game_room_members
        where room_code = v_room_code
          and user_id = v_user_id
      )
    then
      raise exception 'No perteneces a esta partida.';
    end if;

    if v_state ->> 'mode' = 'bots' then
      raise exception 'No hay revancha disponible en partidas contra bots.';
    end if;

    if v_state is null then
      select state into v_state
      from public.game_rooms
      where state ->> 'sourceRoomCode' = v_room_code
        and state ->> 'status' in ('waiting', 'playing')
        and exists (
          select 1
          from public.game_room_members as member
          where member.room_code = game_rooms.code
            and member.user_id = v_user_id
        );
    end if;

    if v_state ->> 'mode' = 'bots' then
      raise exception 'No hay revancha disponible en partidas contra bots.';
    end if;
  end if;

  if v_action_type in ('play_card', 'begin_hand_exchange', 'complete_hand_exchange', 'draw_card', 'end_turn') then
    select state into v_state
    from public.game_rooms
    where code = v_room_code
    for update;

    if found
      and v_state ->> 'timerPlayerId' = v_state ->> 'currentPlayerId'
      and v_state ->> 'timerStartedAt' is not null
      and clock_timestamp() >= (v_state ->> 'timerStartedAt')::timestamptz + interval '60 seconds'
    then
      return public.game_action(jsonb_build_object(
        'type', 'resolve_turn_timer',
        'roomCode', v_room_code
      ));
    end if;
  end if;

  if v_action_type in ('toggle_timer', 'resolve_turn_timer') then
    if v_room_code !~ '^[A-Z0-9]{5}$' then
      raise exception 'El código de sala no es válido.';
    end if;

    select state into v_state
    from public.game_rooms
    where code = v_room_code
    for update;

    if not found then
      raise exception 'La sala ya no está disponible.';
    end if;
    if not exists (
      select 1
      from public.game_room_members
      where room_code = v_room_code
        and user_id = v_user_id
    ) then
      raise exception 'No perteneces a esta sala.';
    end if;
    if v_state ->> 'mode' = 'bots' then
      raise exception 'El temporizador solo está disponible en partidas con personas.';
    end if;
    if v_state ->> 'status' <> 'playing' then
      raise exception 'El temporizador solo está disponible durante una partida.';
    end if;

    select count(*) into v_player_count
    from jsonb_array_elements(coalesce(v_state -> 'players', '[]'::jsonb)) as player(value)
    where player.value ->> 'isBot' is distinct from 'true';
    v_required_votes := greatest(1, (v_player_count + 1) / 2);

    if v_action_type = 'toggle_timer' then
      v_votes := coalesce(v_state -> 'timerVotes', '[]'::jsonb);
      if exists (
        select 1
        from jsonb_array_elements_text(v_votes) as vote(value)
        where vote.value = v_user_id::text
      ) then
        select coalesce(jsonb_agg(to_jsonb(vote.value)), '[]'::jsonb)
        into v_votes
        from jsonb_array_elements_text(v_votes) as vote(value)
        where vote.value <> v_user_id::text;
      else
        v_votes := v_votes || jsonb_build_array(v_user_id::text);
      end if;

      select count(distinct vote.value) into v_vote_count
      from jsonb_array_elements_text(v_votes) as vote(value)
      where exists (
        select 1
        from public.game_room_members as member
        where member.room_code = v_room_code
          and member.user_id::text = vote.value
      );

      if v_vote_count >= v_required_votes then
        if v_state ->> 'timerPlayerId' is distinct from v_state ->> 'currentPlayerId'
          or v_state ->> 'timerStartedAt' is null
        then
          v_state := v_state || jsonb_build_object(
            'timerStartedAt', clock_timestamp(),
            'timerPlayerId', v_state ->> 'currentPlayerId'
          );
        end if;
        v_state := v_state || jsonb_build_object('timerVotes', v_votes);
      else
        v_state := (v_state - 'timerStartedAt' - 'timerPlayerId')
          || jsonb_build_object('timerVotes', v_votes);
      end if;

      return private.publish_game_state(v_room_code, v_state, v_user_id, array[v_user_id]);
    end if;

    if v_state ->> 'timerPlayerId' is distinct from v_state ->> 'currentPlayerId'
      or v_state ->> 'timerStartedAt' is null
    then
      return private.project_game_state(v_state, v_user_id);
    end if;

    if clock_timestamp() < (v_state ->> 'timerStartedAt')::timestamptz + interval '60 seconds' then
      return private.project_game_state(v_state, v_user_id);
    end if;

    v_timer_player_id := (v_state ->> 'currentPlayerId')::uuid;
    v_players := v_state -> 'players';
    for v_index in 0..jsonb_array_length(v_players) - 1 loop
      if v_players -> v_index ->> 'id' = v_timer_player_id::text then
        v_player_index := v_index;
        v_player := v_players -> v_index;
        exit;
      end if;
    end loop;
    if v_player_index < 0 then
      raise exception 'No se encontró al jugador cuyo turno expiró.';
    end if;

    v_pending_draw := coalesce((v_state ->> 'pendingDraw')::integer, 0);
    v_hand := coalesce(v_player -> 'hand', '[]'::jsonb);
    v_private_user_ids := array[v_timer_player_id];

    if jsonb_typeof(v_state -> 'pendingExchange') = 'object' then
      v_state := v_state - 'pendingExchange';
      v_state := private.advance_game_turn(v_state, 1);
    elsif v_pending_draw > 0 then
      for v_index in 1..v_pending_draw loop
        v_draw := private.draw_game_card(v_state -> 'deck', v_state -> 'discard');
        v_card := v_draw -> 'card';
        if v_card <> 'null'::jsonb then
          v_hand := v_hand || jsonb_build_array(v_card);
        end if;
        v_state := v_state || jsonb_build_object(
          'deck', v_draw -> 'deck',
          'discard', v_draw -> 'discard'
        );
      end loop;
      v_players := jsonb_set(v_players, array[v_player_index::text, 'hand'], v_hand);
      v_state := v_state || jsonb_build_object(
        'players', v_players,
        'pendingDraw', 0,
        'drew', false
      );
      v_state := private.advance_game_turn(v_state, 1);
    elsif coalesce((v_state ->> 'drew')::boolean, false) then
      v_state := private.advance_game_turn(v_state, 1);
    else
      v_draw := private.draw_game_card(v_state -> 'deck', v_state -> 'discard');
      v_card := v_draw -> 'card';
      if v_card <> 'null'::jsonb then
        v_hand := v_hand || jsonb_build_array(v_card);
      end if;
      v_players := jsonb_set(v_players, array[v_player_index::text, 'hand'], v_hand);
      v_state := v_state || jsonb_build_object(
        'players', v_players,
        'deck', v_draw -> 'deck',
        'discard', v_draw -> 'discard',
        'drew', false
      );
      v_state := private.advance_game_turn(v_state, 1);
    end if;

    v_votes := coalesce(v_state -> 'timerVotes', '[]'::jsonb);
    select count(*) into v_player_count
    from jsonb_array_elements(coalesce(v_state -> 'players', '[]'::jsonb)) as player(value)
    where player.value ->> 'isBot' is distinct from 'true';
    v_required_votes := greatest(1, (v_player_count + 1) / 2);
    select count(distinct vote.value) into v_vote_count
    from jsonb_array_elements_text(v_votes) as vote(value)
    where exists (
      select 1
      from public.game_room_members as member
      where member.room_code = v_room_code
        and member.user_id::text = vote.value
    );

    if v_state ->> 'status' = 'playing' and v_vote_count >= v_required_votes then
      v_state := v_state || jsonb_build_object(
        'timerStartedAt', clock_timestamp(),
        'timerPlayerId', v_state ->> 'currentPlayerId'
      );
    else
      v_state := v_state - 'timerStartedAt' - 'timerPlayerId';
    end if;

    return private.publish_game_state(
      v_room_code,
      v_state,
      v_user_id,
      v_private_user_ids
    );
  end if;

  if v_action_type in ('start_game', 'play_card', 'begin_hand_exchange', 'complete_hand_exchange', 'draw_card', 'end_turn', 'leave_room') then
    select state into v_previous_state
    from public.game_rooms
    where code = v_room_code;
  end if;

  v_result := public.game_action_v030(p_action);

  if v_action_type not in ('start_game', 'play_card', 'begin_hand_exchange', 'complete_hand_exchange', 'draw_card', 'end_turn', 'leave_room') then
    return v_result;
  end if;

  select state into v_state
  from public.game_rooms
  where code = v_room_code;
  if not found then
    return v_result;
  end if;

  v_votes := coalesce(v_state -> 'timerVotes', '[]'::jsonb);
  select count(*) into v_player_count
  from jsonb_array_elements(coalesce(v_state -> 'players', '[]'::jsonb)) as player(value)
  where player.value ->> 'isBot' is distinct from 'true';
  v_required_votes := greatest(1, (v_player_count + 1) / 2);
  select count(distinct vote.value) into v_vote_count
  from jsonb_array_elements_text(v_votes) as vote(value)
  where exists (
    select 1
    from public.game_room_members as member
    where member.room_code = v_room_code
      and member.user_id::text = vote.value
  );

  v_turn_changed := v_previous_state ->> 'currentPlayerId' is distinct from v_state ->> 'currentPlayerId'
    or v_previous_state ->> 'status' is distinct from 'playing';

  if v_state ->> 'status' = 'playing'
    and v_state ->> 'mode' is distinct from 'bots'
    and v_vote_count >= v_required_votes
  then
    if v_turn_changed
      or v_state ->> 'timerPlayerId' is distinct from v_state ->> 'currentPlayerId'
      or v_state ->> 'timerStartedAt' is null
    then
      v_updated_state := v_state || jsonb_build_object(
        'timerStartedAt', clock_timestamp(),
        'timerPlayerId', v_state ->> 'currentPlayerId',
        'timerVotes', v_votes
      );
    else
      v_updated_state := v_state || jsonb_build_object('timerVotes', v_votes);
    end if;
  else
    v_updated_state := (v_state - 'timerStartedAt' - 'timerPlayerId')
      || jsonb_build_object('timerVotes', v_votes);
  end if;

  if v_updated_state is distinct from v_state then
    return private.publish_game_state(v_room_code, v_updated_state, v_user_id, array[v_user_id]);
  end if;
  return v_result;
end;
$$;

revoke all on function public.game_action(jsonb) from public, anon, authenticated;
grant execute on function public.game_action(jsonb) to authenticated;
