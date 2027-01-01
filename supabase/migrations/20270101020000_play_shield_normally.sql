do $$
begin
  if to_regprocedure('public.game_action_legacy_pre_shield(jsonb)') is null then
    if to_regprocedure('public.game_action_legacy(jsonb)') is null then
      raise exception 'No se encontró public.game_action_legacy(jsonb) para habilitar el uso normal del Escudo.';
    end if;
    execute 'alter function public.game_action_legacy(jsonb) rename to game_action_legacy_pre_shield';
  end if;
end;
$$;

revoke all on function public.game_action_legacy_pre_shield(jsonb) from public, anon, authenticated;

create or replace function public.game_action_legacy(p_action jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_room_code text;
  v_state jsonb;
  v_players jsonb;
  v_player jsonb;
  v_hand jsonb;
  v_discard jsonb;
  v_card jsonb;
  v_top_card jsonb;
  v_card_id text;
  v_player_index integer := -1;
  v_card_index integer := -1;
  v_pending_draw integer;
  v_index integer;
begin
  if p_action is null
    or jsonb_typeof(p_action) <> 'object'
    or p_action ->> 'type' is distinct from 'play_card'
    or v_user_id is null
  then
    return public.game_action_legacy_pre_shield(p_action);
  end if;

  v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
  select state into v_state
  from public.game_rooms
  where code = v_room_code
  for update;
  if not found then
    return public.game_action_legacy_pre_shield(p_action);
  end if;

  if not exists (
    select 1
    from public.game_room_members
    where room_code = v_room_code
      and user_id = v_user_id
  ) then
    return public.game_action_legacy_pre_shield(p_action);
  end if;

  v_players := v_state -> 'players';
  for v_index in 0..jsonb_array_length(v_players) - 1 loop
    if v_players -> v_index ->> 'id' = v_user_id::text then
      v_player_index := v_index;
      v_player := v_players -> v_index;
      exit;
    end if;
  end loop;
  if v_player_index < 0 then
    return public.game_action_legacy_pre_shield(p_action);
  end if;

  v_card_id := p_action ->> 'cardId';
  v_hand := coalesce(v_player -> 'hand', '[]'::jsonb);
  for v_index in 0..jsonb_array_length(v_hand) - 1 loop
    if v_hand -> v_index ->> 'id' = v_card_id then
      v_card_index := v_index;
      v_card := v_hand -> v_index;
      exit;
    end if;
  end loop;
  if v_card_index < 0 or v_card ->> 'type' is distinct from 'shield' then
    return public.game_action_legacy_pre_shield(p_action);
  end if;

  v_pending_draw := coalesce((v_state ->> 'pendingDraw')::integer, 0);
  if v_state ->> 'status' is distinct from 'playing'
    or v_state ->> 'currentPlayerId' is distinct from v_user_id::text
    or v_pending_draw > 0
  then
    return public.game_action_legacy_pre_shield(p_action);
  end if;

  v_discard := coalesce(v_state -> 'discard', '[]'::jsonb);
  if jsonb_array_length(v_discard) = 0 then
    return public.game_action_legacy_pre_shield(p_action);
  end if;
  v_top_card := v_discard -> (jsonb_array_length(v_discard) - 1);
  if (v_card ->> 'color') is distinct from (v_state ->> 'currentColor')
    and (v_card ->> 'type') is distinct from (v_top_card ->> 'type')
  then
    raise exception 'Esa carta no coincide con el color ni el símbolo.';
  end if;

  v_hand := v_hand - v_card_index;
  v_players := jsonb_set(v_players, array[v_player_index::text, 'hand'], v_hand);
  v_discard := v_discard || jsonb_build_array(v_card);
  v_state := v_state || jsonb_build_object(
    'players', v_players,
    'discard', v_discard,
    'currentColor', v_card ->> 'color',
    'drew', false
  );

  if jsonb_array_length(v_hand) = 0 then
    v_state := v_state || jsonb_build_object(
      'status', 'finished',
      'winnerId', v_user_id,
      'pendingDraw', 0
    );
  else
    v_state := private.advance_game_turn(v_state, 1);
  end if;

  return private.publish_game_state(v_room_code, v_state, v_user_id, array[v_user_id]);
end;
$$;

revoke all on function public.game_action_legacy(jsonb) from public, anon, authenticated;
