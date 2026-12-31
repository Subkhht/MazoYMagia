create or replace function private.project_game_state(p_state jsonb, p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_players jsonb;
  v_discard jsonb := coalesce(p_state -> 'discard', '[]'::jsonb);
  v_top_card jsonb;
  v_pending_exchange jsonb := p_state -> 'pendingExchange';
  v_exchange_target_hand jsonb;
begin
  if jsonb_array_length(v_discard) > 0 then
    v_top_card := v_discard -> (jsonb_array_length(v_discard) - 1);
  end if;

  select coalesce(
    jsonb_agg(
      case
        when p_user_id is not null and player.value ->> 'id' = p_user_id::text then
          player.value || jsonb_build_object(
            'name', coalesce(profile.username, player.value ->> 'name'),
            'avatarPath', profile.avatar_path,
            'cardCount', jsonb_array_length(coalesce(player.value -> 'hand', '[]'::jsonb)),
            'drew', player.value ->> 'id' = p_state ->> 'currentPlayerId'
              and coalesce((p_state ->> 'drew')::boolean, false)
          )
        else
          (player.value - 'hand') || jsonb_build_object(
            'name', coalesce(profile.username, player.value ->> 'name'),
            'avatarPath', profile.avatar_path,
            'cardCount', jsonb_array_length(coalesce(player.value -> 'hand', '[]'::jsonb)),
            'drew', player.value ->> 'id' = p_state ->> 'currentPlayerId'
              and coalesce((p_state ->> 'drew')::boolean, false)
          )
      end
      order by player.ordinality
    ),
    '[]'::jsonb
  )
  into v_players
  from jsonb_array_elements(coalesce(p_state -> 'players', '[]'::jsonb))
    with ordinality as player(value, ordinality)
  left join public.profiles as profile
    on profile.id::text = (player.value ->> 'id');

  if p_user_id is not null and v_pending_exchange ->> 'actorId' = p_user_id::text then
    select player.value -> 'hand'
    into v_exchange_target_hand
    from jsonb_array_elements(coalesce(p_state -> 'players', '[]'::jsonb)) as player(value)
    where player.value ->> 'id' = v_pending_exchange ->> 'targetPlayerId'
    limit 1;
  end if;

  return (p_state - 'deck' - 'discard' - 'pendingExchange')
    || jsonb_build_object(
      'players', v_players,
      'topCard', v_top_card,
      'exchangeInProgress', coalesce(jsonb_typeof(v_pending_exchange) = 'object', false)
    )
    || case
      when v_exchange_target_hand is not null then jsonb_build_object(
        'pendingExchange', v_pending_exchange,
        'exchangeTargetHand', v_exchange_target_hand
      )
      else '{}'::jsonb
    end;
end;
$$;

alter function public.game_action(jsonb) rename to game_action_legacy;
revoke all on function public.game_action_legacy(jsonb) from public, anon, authenticated;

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
  v_players jsonb;
  v_player jsonb;
  v_hand jsonb;
  v_target_hand jsonb;
  v_actor_updated_hand jsonb;
  v_target_updated_hand jsonb;
  v_discard jsonb;
  v_card jsonb;
  v_own_card jsonb;
  v_target_card jsonb;
  v_top_card jsonb;
  v_pending_exchange jsonb;
  v_card_id text;
  v_own_card_id text;
  v_target_card_id text;
  v_color text;
  v_target_player_id uuid;
  v_player_count integer;
  v_player_index integer := -1;
  v_target_player_index integer := -1;
  v_card_index integer := -1;
  v_own_card_found boolean := false;
  v_target_card_found boolean := false;
  v_index integer;
  v_private_user_ids uuid[];
begin
  if p_action is null or jsonb_typeof(p_action) <> 'object' then
    raise exception 'La acción no es válida.';
  end if;
  v_action_type := p_action ->> 'type';

  if v_action_type in ('begin_hand_exchange', 'complete_hand_exchange') then
    if v_user_id is null then
      raise exception 'Inicia una sesión de invitado para jugar.';
    end if;

    v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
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
      select 1 from public.game_room_members
      where room_code = v_room_code and user_id = v_user_id
    ) then
      raise exception 'No perteneces a esta sala.';
    end if;
    if v_state ->> 'status' <> 'playing' then
      raise exception 'Ahora mismo no puedes hacer eso.';
    end if;
    if v_state ->> 'currentPlayerId' <> v_user_id::text then
      raise exception 'Espera a que llegue tu turno.';
    end if;

    v_players := v_state -> 'players';
    v_player_count := jsonb_array_length(v_players);
    for v_index in 0..v_player_count - 1 loop
      if v_players -> v_index ->> 'id' = v_user_id::text then
        v_player_index := v_index;
        v_player := v_players -> v_index;
        exit;
      end if;
    end loop;
    if v_player_index < 0 then
      raise exception 'No perteneces a esta sala.';
    end if;

    if jsonb_typeof(v_state -> 'pendingExchange') = 'object' then
      raise exception 'Termina el intercambio que ya has iniciado.';
    end if;
    if coalesce((v_state ->> 'pendingDraw')::integer, 0) > 0 then
      raise exception 'Resuelve primero la Lluvia.';
    end if;

    v_card_id := p_action ->> 'cardId';
    v_hand := v_player -> 'hand';
    for v_index in 0..jsonb_array_length(v_hand) - 1 loop
      if v_hand -> v_index ->> 'id' = v_card_id then
        v_card_index := v_index;
        v_card := v_hand -> v_index;
        exit;
      end if;
    end loop;
    if v_card_index < 0 or v_card ->> 'type' <> 'swapHands' then
      raise exception 'Esa carta de Intercambio no está en tu mano.';
    end if;

    v_discard := coalesce(v_state -> 'discard', '[]'::jsonb);
    if jsonb_array_length(v_discard) = 0 then
      raise exception 'No hay una carta en la mesa para comparar.';
    end if;
    v_top_card := v_discard -> (jsonb_array_length(v_discard) - 1);
    if (v_card ->> 'color') is distinct from (v_state ->> 'currentColor')
      and (v_card ->> 'type') is distinct from (v_top_card ->> 'type')
    then
      raise exception 'Esa carta no coincide con el color ni el símbolo.';
    end if;

    if jsonb_array_length(v_hand) = 1 then
      v_hand := v_hand - v_card_index;
      v_players := jsonb_set(v_players, array[v_player_index::text, 'hand'], v_hand);
      v_state := v_state || jsonb_build_object(
        'status', 'finished',
        'winnerId', v_user_id,
        'players', v_players,
        'discard', v_discard || jsonb_build_array(v_card),
        'currentColor', v_card ->> 'color',
        'drew', false,
        'pendingDraw', 0
      );
      return private.publish_game_state(v_room_code, v_state, v_user_id, array[v_user_id]);
    end if;

    begin
      v_target_player_id := (p_action ->> 'targetPlayerId')::uuid;
    exception when invalid_text_representation then
      raise exception 'Elige a otra persona de la sala.';
    end;
    if v_target_player_id is null or v_target_player_id = v_user_id then
      raise exception 'Elige a otra persona de la sala.';
    end if;

    v_target_player_index := -1;
    for v_index in 0..v_player_count - 1 loop
      if v_players -> v_index ->> 'id' = v_target_player_id::text then
        v_target_player_index := v_index;
        exit;
      end if;
    end loop;
    if v_target_player_index < 0 then
      raise exception 'La persona elegida no pertenece a esta sala.';
    end if;
    if jsonb_array_length(coalesce(v_players -> v_target_player_index -> 'hand', '[]'::jsonb)) = 0 then
      raise exception 'La persona elegida no tiene cartas para intercambiar.';
    end if;

    v_state := v_state || jsonb_build_object(
      'pendingExchange',
      jsonb_build_object(
        'actorId', v_user_id,
        'targetPlayerId', v_target_player_id,
        'cardId', v_card_id
      )
    );
    return private.publish_game_state(v_room_code, v_state, v_user_id, array[v_user_id]);
  end if;

  if v_action_type = 'complete_hand_exchange' then
    if v_user_id is null then
      raise exception 'Inicia una sesión de invitado para jugar.';
    end if;

    v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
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
      select 1 from public.game_room_members
      where room_code = v_room_code and user_id = v_user_id
    ) then
      raise exception 'No perteneces a esta sala.';
    end if;
    if v_state ->> 'status' <> 'playing'
      or v_state ->> 'currentPlayerId' <> v_user_id::text
    then
      raise exception 'El intercambio ya no está disponible.';
    end if;

    v_pending_exchange := v_state -> 'pendingExchange';
    if jsonb_typeof(v_pending_exchange) <> 'object'
      or v_pending_exchange ->> 'actorId' <> v_user_id::text
    then
      raise exception 'No tienes un intercambio pendiente.';
    end if;
    v_target_player_id := (v_pending_exchange ->> 'targetPlayerId')::uuid;
    v_card_id := v_pending_exchange ->> 'cardId';
    v_own_card_id := p_action ->> 'ownCardId';
    v_target_card_id := p_action ->> 'targetCardId';

    v_players := v_state -> 'players';
    v_player_count := jsonb_array_length(v_players);
    v_player_index := -1;
    v_target_player_index := -1;
    for v_index in 0..v_player_count - 1 loop
      if v_players -> v_index ->> 'id' = v_user_id::text then
        v_player_index := v_index;
      elsif v_players -> v_index ->> 'id' = v_target_player_id::text then
        v_target_player_index := v_index;
      end if;
    end loop;
    if v_player_index < 0 or v_target_player_index < 0 then
      raise exception 'Una de las personas ya no pertenece a esta sala.';
    end if;

    v_hand := v_players -> v_player_index -> 'hand';
    v_target_hand := v_players -> v_target_player_index -> 'hand';
    v_card := null;
    v_own_card := null;
    v_target_card := null;
    v_own_card_found := false;
    v_target_card_found := false;
    for v_index in 0..jsonb_array_length(v_hand) - 1 loop
      if v_hand -> v_index ->> 'id' = v_card_id
        and v_hand -> v_index ->> 'type' = 'swapHands'
      then
        v_card := v_hand -> v_index;
      elsif v_hand -> v_index ->> 'id' = v_own_card_id
        and v_hand -> v_index ->> 'id' <> v_card_id
      then
        v_own_card_found := true;
        v_own_card := v_hand -> v_index;
      end if;
    end loop;
    for v_index in 0..jsonb_array_length(v_target_hand) - 1 loop
      if v_target_hand -> v_index ->> 'id' = v_target_card_id then
        v_target_card := v_target_hand -> v_index;
        v_target_card_found := true;
      end if;
    end loop;
    if v_card is null or not v_own_card_found or not v_target_card_found then
      raise exception 'Selecciona una carta válida de cada mano.';
    end if;

    v_actor_updated_hand := '[]'::jsonb;
    for v_index in 0..jsonb_array_length(v_hand) - 1 loop
      if v_hand -> v_index ->> 'id' <> v_card_id
        and v_hand -> v_index ->> 'id' <> v_own_card_id
      then
        v_actor_updated_hand := v_actor_updated_hand || jsonb_build_array(v_hand -> v_index);
      end if;
    end loop;
    v_actor_updated_hand := v_actor_updated_hand || jsonb_build_array(v_target_card);

    v_target_updated_hand := '[]'::jsonb;
    for v_index in 0..jsonb_array_length(v_target_hand) - 1 loop
      if v_target_hand -> v_index ->> 'id' <> v_target_card_id then
        v_target_updated_hand := v_target_updated_hand || jsonb_build_array(v_target_hand -> v_index);
      end if;
    end loop;
    v_target_updated_hand := v_target_updated_hand || jsonb_build_array(v_own_card);

    v_players := jsonb_set(v_players, array[v_player_index::text, 'hand'], v_actor_updated_hand);
    v_players := jsonb_set(v_players, array[v_target_player_index::text, 'hand'], v_target_updated_hand);
    v_discard := coalesce(v_state -> 'discard', '[]'::jsonb) || jsonb_build_array(v_card);
    v_state := (v_state - 'pendingExchange') || jsonb_build_object(
      'players', v_players,
      'discard', v_discard,
      'currentColor', v_card ->> 'color',
      'drew', false
    );
    v_private_user_ids := array[v_user_id, v_target_player_id];

    return private.publish_game_state(
      v_room_code,
      private.advance_game_turn(v_state, 1),
      v_user_id,
      v_private_user_ids
    );
  end if;

  if v_user_id is not null
    and v_action_type not in ('create_room', 'join_room', 'get_state')
  then
    v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
    if v_room_code ~ '^[A-Z0-9]{5}$' then
      select state into v_state
      from public.game_rooms
      where code = v_room_code
      for update;

      if found then
        if exists (
          select 1 from public.game_room_members
          where room_code = v_room_code and user_id = v_user_id
        ) then
          v_pending_exchange := v_state -> 'pendingExchange';
          if jsonb_typeof(v_pending_exchange) = 'object' then
            if v_action_type = 'leave_room' then
              if v_pending_exchange ->> 'actorId' = v_user_id::text
                or v_pending_exchange ->> 'targetPlayerId' = v_user_id::text
              then
                update public.game_rooms
                set state = v_state - 'pendingExchange'
                where code = v_room_code;
              end if;
            else
              raise exception 'Completa el intercambio antes de realizar otra acción.';
            end if;
          elsif v_action_type = 'play_card' then
            v_players := v_state -> 'players';
            for v_index in 0..jsonb_array_length(v_players) - 1 loop
              if v_players -> v_index ->> 'id' = v_user_id::text then
                v_hand := v_players -> v_index -> 'hand';
                exit;
              end if;
            end loop;
            if v_hand is not null then
              for v_index in 0..jsonb_array_length(v_hand) - 1 loop
                if v_hand -> v_index ->> 'id' = p_action ->> 'cardId'
                  and v_hand -> v_index ->> 'type' = 'swapHands'
                then
                  raise exception 'Inicia Intercambio desde su menú para elegir las cartas.';
                end if;
              end loop;
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;

  return public.game_action_legacy(p_action);
end;
$$;

revoke all on function private.project_game_state(jsonb, uuid) from public, anon, authenticated;
revoke all on function public.game_action(jsonb) from public, anon, authenticated;
grant execute on function public.game_action(jsonb) to authenticated;
