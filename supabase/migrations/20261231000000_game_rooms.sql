create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table public.game_rooms (
  code text primary key check (code ~ '^[A-Z0-9]{5}$'),
  state jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.game_room_members (
  room_code text not null references public.game_rooms(code) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (room_code, user_id)
);

create index game_room_members_user_id_idx on public.game_room_members(user_id);

alter table public.game_rooms enable row level security;
alter table public.game_room_members enable row level security;

revoke all on public.game_rooms, public.game_room_members from public, anon, authenticated;
grant select on public.game_room_members to authenticated;

create policy "Players can read their own room memberships"
on public.game_room_members
for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Room members can receive private game broadcasts" on realtime.messages;
create policy "Room members can receive private game broadcasts"
on realtime.messages
for select
to authenticated
using (
  extension = 'broadcast'
  and exists (
    select 1
    from public.game_room_members as membership
    where membership.user_id = (select auth.uid())
      and (
        (select realtime.topic()) = 'room:' || membership.room_code
        or (select realtime.topic()) = 'player:' || (select auth.uid())::text || ':room:' || membership.room_code
      )
  )
);

create or replace function private.create_game_deck(p_minimum_cards integer)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_cards jsonb := '[]'::jsonb;
  v_shuffled jsonb;
  v_suit record;
  v_value integer;
  v_copy integer;
  v_card_copies integer;
  v_type_index integer;
  v_number_names text[] := array['Semilla', 'Brote', 'Duende', 'Hongo', 'Farol', 'Gólem', 'Dragón', 'Fénix'];
  v_special_types text[] := array['skip', 'reverse', 'drawTwo'];
  v_special_names text[] := array['Turbina', 'Portal', 'Lluvia'];
begin
  while jsonb_array_length(v_cards) < p_minimum_cards loop
    for v_suit in
      select suit_id, suit_name
      from (values
        ('coral', 'Brasa'),
        ('teal', 'Marea'),
        ('gold', 'Chispa'),
        ('violet', 'Niebla')
      ) as suits(suit_id, suit_name)
    loop
      for v_value in 0..7 loop
        v_card_copies := case when v_value = 0 then 1 else 2 end;
        for v_copy in 1..v_card_copies loop
          v_cards := v_cards || jsonb_build_array(jsonb_build_object(
            'id', gen_random_uuid(),
            'color', v_suit.suit_id,
            'suit', v_suit.suit_name,
            'type', 'number',
            'value', v_value,
            'name', v_number_names[v_value + 1]
          ));
        end loop;
      end loop;

      for v_type_index in 1..3 loop
        for v_copy in 1..2 loop
          v_cards := v_cards || jsonb_build_array(jsonb_build_object(
            'id', gen_random_uuid(),
            'color', v_suit.suit_id,
            'suit', v_suit.suit_name,
            'type', v_special_types[v_type_index],
            'name', v_special_names[v_type_index]
          ));
        end loop;
      end loop;
    end loop;

    for v_copy in 1..4 loop
      v_cards := v_cards || jsonb_build_array(jsonb_build_object(
        'id', gen_random_uuid(),
        'color', null,
        'suit', 'Comodín',
        'type', 'wild',
        'name', 'Cometa'
      ));
    end loop;
  end loop;

  select coalesce(jsonb_agg(card order by random()), '[]'::jsonb)
  into v_shuffled
  from jsonb_array_elements(v_cards) as deck_cards(card);

  return v_shuffled;
end;
$$;

create or replace function private.draw_game_card(p_deck jsonb, p_discard jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_deck jsonb := coalesce(p_deck, '[]'::jsonb);
  v_discard jsonb := coalesce(p_discard, '[]'::jsonb);
  v_top_index integer;
  v_card jsonb;
begin
  if jsonb_array_length(v_deck) = 0 and jsonb_array_length(v_discard) > 1 then
    v_top_index := jsonb_array_length(v_discard) - 1;
    v_card := v_discard -> v_top_index;
    select coalesce(jsonb_agg(card order by random()), '[]'::jsonb)
    into v_deck
    from jsonb_array_elements(v_discard - v_top_index) as discard_cards(card);
    v_discard := jsonb_build_array(v_card);
  end if;

  if jsonb_array_length(v_deck) = 0 then
    return jsonb_build_object('card', null, 'deck', v_deck, 'discard', v_discard);
  end if;

  v_top_index := jsonb_array_length(v_deck) - 1;
  v_card := v_deck -> v_top_index;
  v_deck := v_deck - v_top_index;
  return jsonb_build_object('card', v_card, 'deck', v_deck, 'discard', v_discard);
end;
$$;

create or replace function private.project_game_state(p_state jsonb, p_user_id uuid)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_players jsonb;
  v_discard jsonb := coalesce(p_state -> 'discard', '[]'::jsonb);
  v_top_card jsonb;
begin
  if jsonb_array_length(v_discard) > 0 then
    v_top_card := v_discard -> (jsonb_array_length(v_discard) - 1);
  end if;

  select coalesce(
    jsonb_agg(
      case
        when p_user_id is not null and player.value ->> 'id' = p_user_id::text then
          player.value || jsonb_build_object(
            'cardCount', jsonb_array_length(coalesce(player.value -> 'hand', '[]'::jsonb)),
            'drew', player.value ->> 'id' = p_state ->> 'currentPlayerId'
              and coalesce((p_state ->> 'drew')::boolean, false)
          )
        else
          (player.value - 'hand') || jsonb_build_object(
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
    with ordinality as player(value, ordinality);

  return (p_state - 'deck' - 'discard')
    || jsonb_build_object('players', v_players, 'topCard', v_top_card);
end;
$$;

create or replace function private.advance_game_turn(p_state jsonb, p_spaces integer)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_players jsonb := p_state -> 'players';
  v_count integer := jsonb_array_length(p_state -> 'players');
  v_current_index integer := -1;
  v_next_index integer;
  v_index integer;
  v_direction integer := coalesce((p_state ->> 'direction')::integer, 1);
begin
  if v_count = 0 then
    return p_state;
  end if;

  for v_index in 0..v_count - 1 loop
    if v_players -> v_index ->> 'id' = p_state ->> 'currentPlayerId' then
      v_current_index := v_index;
      exit;
    end if;
  end loop;

  if v_current_index < 0 then
    return p_state;
  end if;

  v_next_index := mod(v_current_index + v_direction * p_spaces, v_count);
  if v_next_index < 0 then
    v_next_index := v_next_index + v_count;
  end if;

  return p_state || jsonb_build_object(
    'currentPlayerId', v_players -> v_next_index ->> 'id',
    'drew', false
  );
end;
$$;

create or replace function private.publish_game_state(
  p_room_code text,
  p_state jsonb,
  p_user_id uuid,
  p_private_user_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state jsonb := p_state || jsonb_build_object(
    'revision',
    coalesce((p_state ->> 'revision')::integer, 0) + 1
  );
  v_member record;
begin
  update public.game_rooms
  set state = v_state, updated_at = now()
  where code = p_room_code;

  if not found then
    raise exception 'La sala ya no está disponible.';
  end if;

  perform realtime.send(
    payload => jsonb_build_object('state', private.project_game_state(v_state, null::uuid)),
    event => 'state_changed',
    topic => 'room:' || p_room_code,
    private => true
  );

  for v_member in
    select user_id
    from public.game_room_members
    where room_code = p_room_code
      and user_id = any(coalesce(p_private_user_ids, '{}'::uuid[]))
  loop
    perform realtime.send(
      payload => jsonb_build_object('state', private.project_game_state(v_state, v_member.user_id)),
      event => 'private_state',
      topic => 'player:' || v_member.user_id::text || ':room:' || p_room_code,
      private => true
    );
  end loop;

  return private.project_game_state(v_state, p_user_id);
end;
$$;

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
  v_name text;
  v_state jsonb;
  v_players jsonb;
  v_player jsonb;
  v_hand jsonb;
  v_deck jsonb;
  v_discard jsonb;
  v_draw jsonb;
  v_card jsonb;
  v_top_card jsonb;
  v_card_id text;
  v_color text;
  v_room_alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_player_count integer;
  v_player_index integer := -1;
  v_card_index integer := -1;
  v_current_index integer := -1;
  v_next_index integer;
  v_index integer;
  v_copy integer;
  v_attempt integer;
  v_was_current boolean;
  v_private_user_ids uuid[];
begin
  if v_user_id is null then
    raise exception 'Inicia una sesión de invitado para jugar.';
  end if;
  if p_action is null or jsonb_typeof(p_action) <> 'object' then
    raise exception 'La acción no es válida.';
  end if;

  v_action_type := p_action ->> 'type';
  if v_action_type = 'create_room' then
    v_name := left(regexp_replace(btrim(coalesce(p_action ->> 'name', '')), '[[:space:]]+', ' ', 'g'), 18);
    if v_name = '' then
      raise exception 'Escribe un nombre para jugar.';
    end if;

    delete from public.game_rooms
    where updated_at < now() - interval '1 day';

    for v_attempt in 1..10 loop
      select string_agg(
        substr(v_room_alphabet, floor(random() * length(v_room_alphabet))::integer + 1, 1),
        '' order by position
      )
      into v_room_code
      from generate_series(1, 5) as characters(position);

      v_state := jsonb_build_object(
        'roomCode', v_room_code,
        'status', 'waiting',
        'hostId', v_user_id,
        'players', jsonb_build_array(jsonb_build_object(
          'id', v_user_id,
          'name', v_name,
          'hand', '[]'::jsonb
        )),
        'deck', '[]'::jsonb,
        'discard', '[]'::jsonb,
        'currentColor', null,
        'currentPlayerId', null,
        'direction', 1,
        'drew', false,
        'winnerId', null,
        'revision', 0
      );

      insert into public.game_rooms(code, state)
      values (v_room_code, v_state)
      on conflict (code) do nothing;
      if found then
        exit;
      end if;
      v_room_code := null;
    end loop;

    if v_room_code is null then
      raise exception 'No se pudo crear una sala. Inténtalo de nuevo.';
    end if;

    insert into public.game_room_members(room_code, user_id)
    values (v_room_code, v_user_id);
    return private.publish_game_state(v_room_code, v_state, v_user_id, array[v_user_id]);
  end if;

  v_room_code := upper(btrim(coalesce(p_action ->> 'roomCode', '')));
  if v_room_code !~ '^[A-Z0-9]{5}$' then
    raise exception 'El código de sala no es válido.';
  end if;

  if v_action_type = 'join_room' then
    select state into v_state
    from public.game_rooms
    where code = v_room_code
    for update;

    if not found then
      raise exception 'No existe una sala con ese código.';
    end if;

    if exists (
      select 1 from public.game_room_members
      where room_code = v_room_code and user_id = v_user_id
    ) then
      return private.project_game_state(v_state, v_user_id);
    end if;
    if v_state ->> 'status' <> 'waiting' then
      raise exception 'La partida ya ha empezado.';
    end if;

    v_players := v_state -> 'players';
    if jsonb_array_length(v_players) >= 50 then
      raise exception 'La sala está llena (máximo 50 jugadores).';
    end if;

    v_name := left(regexp_replace(btrim(coalesce(p_action ->> 'name', '')), '[[:space:]]+', ' ', 'g'), 18);
    if v_name = '' then
      raise exception 'Escribe un nombre para jugar.';
    end if;

    insert into public.game_room_members(room_code, user_id)
    values (v_room_code, v_user_id);
    v_state := v_state || jsonb_build_object(
      'players',
      v_players || jsonb_build_array(jsonb_build_object(
        'id', v_user_id,
        'name', v_name,
        'hand', '[]'::jsonb
      ))
    );
    return private.publish_game_state(v_room_code, v_state, v_user_id, array[v_user_id]);
  end if;

  if v_action_type = 'get_state' then
    if not exists (
      select 1 from public.game_room_members
      where room_code = v_room_code and user_id = v_user_id
    ) then
      raise exception 'No perteneces a esta sala.';
    end if;
    select state into v_state
    from public.game_rooms
    where code = v_room_code;
    if not found then
      raise exception 'La sala ya no está disponible.';
    end if;
    return private.project_game_state(v_state, v_user_id);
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

  if v_action_type = 'leave_room' then
    v_was_current := v_state ->> 'currentPlayerId' = v_user_id::text;
    v_players := v_players - v_player_index;
    delete from public.game_room_members
    where room_code = v_room_code and user_id = v_user_id;

    if jsonb_array_length(v_players) = 0 then
      delete from public.game_rooms where code = v_room_code;
      return jsonb_build_object('left', true);
    end if;

    v_state := v_state || jsonb_build_object('players', v_players);
    if v_state ->> 'hostId' = v_user_id::text then
      v_state := v_state || jsonb_build_object('hostId', v_players -> 0 ->> 'id');
    end if;
    if v_was_current then
      v_next_index := least(v_player_index, jsonb_array_length(v_players) - 1);
      v_state := v_state || jsonb_build_object(
        'currentPlayerId', v_players -> v_next_index ->> 'id',
        'drew', false
      );
    end if;
    if v_state ->> 'status' = 'playing' and jsonb_array_length(v_players) = 1 then
      v_state := v_state || jsonb_build_object(
        'status', 'finished',
        'winnerId', v_players -> 0 ->> 'id'
      );
    end if;

    return private.publish_game_state(v_room_code, v_state, v_user_id, '{}'::uuid[])
      || jsonb_build_object('left', true);
  end if;

  if v_action_type = 'start_game' then
    if v_player ->> 'id' <> v_state ->> 'hostId' then
      raise exception 'Solo quien creó la sala puede empezar.';
    end if;
    if v_state ->> 'status' <> 'waiting' then
      raise exception 'La partida ya ha empezado.';
    end if;
    if v_player_count < 2 then
      raise exception 'Hace falta al menos otra persona para empezar.';
    end if;

    v_deck := private.create_game_deck(v_player_count * 5 + 1);
    v_discard := '[]'::jsonb;
    loop
      v_draw := private.draw_game_card(v_deck, v_discard);
      v_card := v_draw -> 'card';
      v_deck := v_draw -> 'deck';
      v_discard := v_draw -> 'discard';
      if v_card = 'null'::jsonb then
        raise exception 'No se pudo preparar la carta inicial.';
      end if;
      exit when v_card ->> 'type' = 'number';
      v_deck := jsonb_build_array(v_card) || v_deck;
    end loop;
    v_top_card := v_card;
    v_discard := jsonb_build_array(v_top_card);

    for v_player_index in 0..v_player_count - 1 loop
      v_hand := '[]'::jsonb;
      for v_copy in 1..5 loop
        v_draw := private.draw_game_card(v_deck, v_discard);
        v_card := v_draw -> 'card';
        if v_card = 'null'::jsonb then
          raise exception 'No quedan cartas para repartir.';
        end if;
        v_deck := v_draw -> 'deck';
        v_discard := v_draw -> 'discard';
        v_hand := v_hand || jsonb_build_array(v_card);
      end loop;
      v_players := jsonb_set(v_players, array[v_player_index::text, 'hand'], v_hand);
    end loop;
    v_state := v_state || jsonb_build_object(
      'status', 'playing',
      'players', v_players,
      'deck', v_deck,
      'discard', v_discard,
      'currentColor', v_top_card ->> 'color',
      'currentPlayerId', v_players -> 0 ->> 'id',
      'direction', 1,
      'drew', false,
      'winnerId', null
    );
    select array_agg(user_id) into v_private_user_ids
    from public.game_room_members
    where room_code = v_room_code;
    return private.publish_game_state(v_room_code, v_state, v_user_id, v_private_user_ids);
  end if;

  if v_state ->> 'status' <> 'playing' then
    raise exception 'Ahora mismo no puedes hacer eso.';
  end if;
  if v_state ->> 'currentPlayerId' <> v_user_id::text then
    raise exception 'Espera a que llegue tu turno.';
  end if;

  if v_action_type = 'draw_card' then
    if coalesce((v_state ->> 'drew')::boolean, false) then
      raise exception 'Ya has robado; juega una carta o termina el turno.';
    end if;
    v_draw := private.draw_game_card(v_state -> 'deck', v_state -> 'discard');
    v_card := v_draw -> 'card';
    if v_card = 'null'::jsonb then
      raise exception 'No quedan cartas para robar.';
    end if;
    v_hand := (v_player -> 'hand') || jsonb_build_array(v_card);
    v_players := jsonb_set(v_players, array[v_player_index::text, 'hand'], v_hand);
    v_state := v_state || jsonb_build_object(
      'players', v_players,
      'deck', v_draw -> 'deck',
      'discard', v_draw -> 'discard',
      'drew', true
    );
    return private.publish_game_state(v_room_code, v_state, v_user_id, array[v_user_id]);
  end if;

  if v_action_type = 'end_turn' then
    if not coalesce((v_state ->> 'drew')::boolean, false) then
      raise exception 'Primero roba una carta.';
    end if;
    return private.publish_game_state(
      v_room_code,
      private.advance_game_turn(v_state, 1),
      v_user_id,
      '{}'::uuid[]
    );
  end if;

  if v_action_type <> 'play_card' then
    raise exception 'Acción desconocida.';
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
  if v_card_index < 0 then
    raise exception 'Esa carta no está en tu mano.';
  end if;

  v_discard := v_state -> 'discard';
  v_top_card := v_discard -> (jsonb_array_length(v_discard) - 1);
  if (v_card ->> 'type') <> 'wild'
    and (v_card ->> 'color') <> (v_state ->> 'currentColor')
    and not (
      (v_card ->> 'type') = 'number'
      and (v_top_card ->> 'type') = 'number'
      and (v_card ->> 'value') = (v_top_card ->> 'value')
    )
    and not (
      (v_card ->> 'type') <> 'number'
      and (v_card ->> 'type') = (v_top_card ->> 'type')
    )
  then
    raise exception 'Esa carta no coincide con el color ni el símbolo.';
  end if;

  v_color := v_card ->> 'color';
  if v_card ->> 'type' = 'wild' then
    v_color := p_action ->> 'color';
    if v_color is null or v_color not in ('coral', 'teal', 'gold', 'violet') then
      raise exception 'Elige un color válido para el Cometa.';
    end if;
  end if;

  v_hand := v_hand - v_card_index;
  v_players := jsonb_set(v_players, array[v_player_index::text, 'hand'], v_hand);
  v_discard := v_discard || jsonb_build_array(v_card);
  v_state := v_state || jsonb_build_object(
    'players', v_players,
    'discard', v_discard,
    'currentColor', v_color,
    'drew', false
  );
  v_private_user_ids := array[v_user_id];

  if jsonb_array_length(v_hand) = 0 then
    v_state := v_state || jsonb_build_object('status', 'finished', 'winnerId', v_user_id);
    return private.publish_game_state(v_room_code, v_state, v_user_id, v_private_user_ids);
  end if;

  if v_card ->> 'type' = 'reverse' then
    v_state := v_state || jsonb_build_object(
      'direction', -coalesce((v_state ->> 'direction')::integer, 1)
    );
  end if;

  if v_card ->> 'type' = 'drawTwo' then
    v_state := private.advance_game_turn(v_state, 1);
    v_private_user_ids := array[v_user_id, (v_state ->> 'currentPlayerId')::uuid];
    v_players := v_state -> 'players';
    for v_index in 0..jsonb_array_length(v_players) - 1 loop
      if v_players -> v_index ->> 'id' = v_state ->> 'currentPlayerId' then
        v_current_index := v_index;
        exit;
      end if;
    end loop;

    v_hand := v_players -> v_current_index -> 'hand';
    for v_copy in 1..2 loop
      v_draw := private.draw_game_card(v_state -> 'deck', v_state -> 'discard');
      v_card := v_draw -> 'card';
      if v_card <> 'null'::jsonb then
        v_hand := v_hand || jsonb_build_array(v_card);
        v_state := v_state || jsonb_build_object(
          'deck', v_draw -> 'deck',
          'discard', v_draw -> 'discard'
        );
      end if;
    end loop;
    v_players := jsonb_set(v_players, array[v_current_index::text, 'hand'], v_hand);
    v_state := v_state || jsonb_build_object('players', v_players);
    v_state := private.advance_game_turn(v_state, 1);
  else
    v_state := private.advance_game_turn(
      v_state,
      case when v_card ->> 'type' = 'skip' then 2 else 1 end
    );
  end if;

  return private.publish_game_state(v_room_code, v_state, v_user_id, v_private_user_ids);
end;
$$;

revoke all on function private.create_game_deck(integer) from public, anon, authenticated;
revoke all on function private.draw_game_card(jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.project_game_state(jsonb, uuid) from public, anon, authenticated;
revoke all on function private.advance_game_turn(jsonb, integer) from public, anon, authenticated;
revoke all on function private.publish_game_state(text, jsonb, uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.game_action(jsonb) from public, anon, authenticated;
grant execute on function public.game_action(jsonb) to authenticated;
