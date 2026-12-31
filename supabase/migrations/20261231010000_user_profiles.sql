create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null
    constraint profiles_username_format check (username ~ '^[A-Za-z0-9_-]{3,18}$'),
  avatar_path text
    constraint profiles_avatar_path_owner check (
      avatar_path is null
      or avatar_path ~ ('^' || id::text || '/[A-Za-z0-9_-]+[.](png|jpg|jpeg|webp)$')
    ),
  created_at timestamptz not null default now()
);

create unique index profiles_username_lower_unique
  on public.profiles (lower(username));

alter table public.profiles enable row level security;
revoke all on public.profiles from public, anon, authenticated;
grant select, update on public.profiles to authenticated;

create policy "Authenticated users can read public profiles"
on public.profiles
for select
to authenticated
using (true);

create policy "Users can update their own profile"
on public.profiles
for update
to authenticated
using ((select auth.uid()) = id)
with check ((select auth.uid()) = id);

create or replace function public.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_username text := btrim(new.raw_user_meta_data ->> 'username');
begin
  if v_username is null or v_username = '' then
    return new;
  end if;
  if v_username !~ '^[A-Za-z0-9_-]{3,18}$' then
    raise exception 'El nombre de usuario debe tener entre 3 y 18 letras, números o guiones bajos.';
  end if;

  insert into public.profiles(id, username)
  values (new.id, v_username);
  return new;
end;
$$;

revoke all on function public.handle_new_user_profile() from public, anon, authenticated;
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
after insert on auth.users
for each row execute function public.handle_new_user_profile();

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Avatar images are publicly readable" on storage.objects;
create policy "Avatar images are publicly readable"
on storage.objects
for select
to public
using (bucket_id = 'avatars');

drop policy if exists "Users can upload their own avatar images" on storage.objects;
create policy "Users can upload their own avatar images"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "Users can update their own avatar images" on storage.objects;
create policy "Users can update their own avatar images"
on storage.objects
for update
to authenticated
using (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
)
with check (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

drop policy if exists "Users can delete their own avatar images" on storage.objects;
create policy "Users can delete their own avatar images"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'avatars'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);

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

  return (p_state - 'deck' - 'discard')
    || jsonb_build_object('players', v_players, 'topCard', v_top_card);
end;
$$;

revoke all on function private.project_game_state(jsonb, uuid) from public, anon, authenticated;
