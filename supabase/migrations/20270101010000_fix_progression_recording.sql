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
  v_profile public.profiles;
  v_progress jsonb;
  v_level integer;
  v_tier text;
  v_mode text := coalesce(p_state ->> 'mode', 'standard');
  v_player_count integer := jsonb_array_length(coalesce(p_state -> 'players', '[]'::jsonb));
  v_player_ratings jsonb;
  v_human_player_count integer;
  v_opponent_rating numeric;
  v_expected_score numeric;
begin
  if coalesce(p_state ->> 'statsRecorded', 'false') = 'true' then
    return;
  end if;

  select coalesce(
    jsonb_object_agg(player.value ->> 'id', coalesce(profile.rating, 1000)),
    '{}'::jsonb
  )
  into v_player_ratings
  from jsonb_array_elements(coalesce(p_state -> 'players', '[]'::jsonb)) as player(value)
  left join public.profiles as profile on profile.id::text = (player.value ->> 'id')
  where player.value ->> 'isBot' is distinct from 'true';

  select count(*) into v_human_player_count
  from jsonb_object_keys(v_player_ratings);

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
      v_delta := 0;
      v_xp := case when v_won then 40 else 18 end;

      select * into v_profile
      from public.profiles
      where id = v_player.id::uuid;

      if v_profile.id is not null then
        if v_mode <> 'bots' and v_human_player_count > 1 then
          select avg(rating.value::numeric)
          into v_opponent_rating
          from jsonb_each_text(v_player_ratings) as rating(key, value)
          where rating.key <> v_profile.id::text;

          v_expected_score := 1 / (
            1 + power(
              10::numeric,
              (v_opponent_rating - coalesce(v_profile.rating, 1000)) / 400
            )
          );
          v_delta := round(
            32 * ((case when v_won then 1 else 0 end) - v_expected_score)
          )::integer;
        end if;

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
exception when others then
  raise warning 'No se pudo guardar la progresión de la partida %: %', p_room_code, sqlerrm;
  raise;
end;
$$;

revoke all on function private.record_match_result(text, jsonb, uuid) from public, anon, authenticated;
