alter function public.game_action(jsonb) rename to game_action_pending_exchange;
revoke all on function public.game_action_pending_exchange(jsonb) from public, anon, authenticated;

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
  v_hand jsonb;
  v_target_hand jsonb;
  v_actor_updated_hand jsonb;
  v_target_updated_hand jsonb;
  v_discard jsonb;
  v_card jsonb;
  v_own_card jsonb;
  v_target_card jsonb;
  v_pending_exchange jsonb;
  v_card_id text;
  v_own_card_id text;
  v_target_card_id text;
  v_target_player_id uuid;
  v_player_count integer;
  v_player_index integer := -1;
  v_target_player_index integer := -1;
  v_own_card_found boolean := false;
  v_target_card_found boolean := false;
  v_index integer;
begin
  if p_action is null or jsonb_typeof(p_action) <> 'object' then
    raise exception 'La acción no es válida.';
  end if;
  v_action_type := p_action ->> 'type';

  if v_action_type is distinct from 'complete_hand_exchange' then
    return public.game_action_pending_exchange(p_action);
  end if;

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

  return private.publish_game_state(
    v_room_code,
    private.advance_game_turn(v_state, 1),
    v_user_id,
    array[v_user_id, v_target_player_id]
  );
end;
$$;

revoke all on function public.game_action(jsonb) from public, anon, authenticated;
grant execute on function public.game_action(jsonb) to authenticated;
