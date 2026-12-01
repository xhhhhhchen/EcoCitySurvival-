-- Safe to run on an existing project: the room table is created only if missing.
-- Membership tokens are capabilities: keep them private to each browser.

create table if not exists public.game_rooms (
  code text primary key,
  state jsonb not null,
  version bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.game_room_members (
  room_code text not null references public.game_rooms(code) on delete cascade,
  client_token_hash text not null,
  role text not null check (role in ('facilitator', 'group_leader')),
  city integer,
  created_at timestamptz not null default now(),
  primary key (room_code, client_token_hash),
  check (
    (role = 'facilitator' and city is null)
    or (role = 'group_leader' and city is not null and city between 0 and 4)
  )
);

create unique index if not exists game_room_members_one_facilitator
  on public.game_room_members (room_code)
  where role = 'facilitator';

create unique index if not exists game_room_members_one_leader_per_city
  on public.game_room_members (room_code, city)
  where role = 'group_leader';

alter table public.game_rooms enable row level security;
alter table public.game_room_members enable row level security;

revoke all on public.game_rooms from public, anon, authenticated;
revoke all on public.game_room_members from public, anon, authenticated;

create or replace function public.join_room(
  p_code text,
  p_initial jsonb,
  p_client_token text,
  p_city integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.game_rooms%rowtype;
  v_member public.game_room_members%rowtype;
  v_created boolean;
  v_has_facilitator boolean;
  v_token_hash text;
begin
  if p_code is null or p_code !~ '^[a-z0-9][a-z0-9-]{2,39}$' then
    raise exception 'Invalid room code.';
  end if;
  if p_client_token is null or p_client_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid room membership token.';
  end if;
  if jsonb_typeof(p_initial) is distinct from 'object'
    or octet_length(p_initial::text) > 500000
  then
    raise exception 'Invalid initial game state.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_code, 0));
  v_token_hash := md5(p_client_token);

  insert into public.game_rooms (code, state, version)
  values (p_code, p_initial, 1)
  on conflict (code) do nothing
  returning * into v_room;

  v_created := found;
  if not v_created then
    select * into v_room
    from public.game_rooms
    where code = p_code
    for update;
  end if;

  select * into v_member
  from public.game_room_members
  where room_code = p_code and client_token_hash = v_token_hash;

  if not found then
    select exists (
      select 1
      from public.game_room_members
      where room_code = p_code and role = 'facilitator'
    ) into v_has_facilitator;

    if v_created or not v_has_facilitator then
      insert into public.game_room_members (room_code, client_token_hash, role, city)
      values (p_code, v_token_hash, 'facilitator', null)
      returning * into v_member;
    else
      if p_city is null or p_city < 0 or p_city > 4 then
        raise exception 'Choose a valid city for this group leader.';
      end if;

      begin
        insert into public.game_room_members (room_code, client_token_hash, role, city)
        values (p_code, v_token_hash, 'group_leader', p_city)
        returning * into v_member;
      exception when unique_violation then
        raise exception 'That city already has a group leader. Choose another city.';
      end;
    end if;
  end if;

  return jsonb_build_object(
    'state', v_room.state,
    'version', v_room.version,
    'role', v_member.role,
    'city', v_member.city
  );
end;
$$;

create or replace function public.get_room(
  p_code text,
  p_client_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.game_rooms%rowtype;
  v_member public.game_room_members%rowtype;
begin
  if p_client_token is null or p_client_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid room membership token.';
  end if;

  select * into v_member
  from public.game_room_members
  where room_code = p_code and client_token_hash = md5(p_client_token);
  if not found then
    raise exception 'This browser is not a member of the room.';
  end if;

  select * into v_room
  from public.game_rooms
  where code = p_code;
  if not found then
    raise exception 'The room no longer exists.';
  end if;

  return jsonb_build_object(
    'state', v_room.state,
    'version', v_room.version,
    'role', v_member.role,
    'city', v_member.city
  );
end;
$$;

create or replace function public.get_room_version(
  p_code text,
  p_client_token text
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version bigint;
begin
  if p_client_token is null or p_client_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid room membership token.';
  end if;

  if not exists (
    select 1
    from public.game_room_members
    where room_code = p_code and client_token_hash = md5(p_client_token)
  ) then
    raise exception 'This browser is not a member of the room.';
  end if;

  select version into v_version
  from public.game_rooms
  where code = p_code;
  if not found then
    raise exception 'The room no longer exists.';
  end if;

  return v_version;
end;
$$;

create or replace function public.save_room(
  p_code text,
  p_client_token text,
  p_expected_version bigint,
  p_state jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.game_rooms%rowtype;
  v_member public.game_room_members%rowtype;
  v_city_count integer;
  v_index integer;
  v_old_city jsonb;
  v_new_city jsonb;
  v_old_log jsonb;
  v_new_log jsonb;
  v_old_log_count integer;
  v_new_log_count integer;
  v_old_draws jsonb;
  v_new_draws jsonb;
  v_new_draw jsonb;
  v_new_version bigint;
  v_stock_count integer;
  v_need_count integer;
  v_project_id text;
  v_project_completed boolean;
begin
  if p_client_token is null or p_client_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid room membership token.';
  end if;
  if jsonb_typeof(p_state) is distinct from 'object'
    or octet_length(p_state::text) > 500000
  then
    raise exception 'Invalid game state.';
  end if;

  select * into v_member
  from public.game_room_members
  where room_code = p_code and client_token_hash = md5(p_client_token);
  if not found then
    raise exception 'This browser is not a member of the room.';
  end if;

  select * into v_room
  from public.game_rooms
  where code = p_code
  for update;
  if not found then
    raise exception 'The room no longer exists.';
  end if;
  if v_room.version is distinct from p_expected_version then
    return null;
  end if;

  if v_member.role = 'group_leader' then
    if jsonb_typeof(v_room.state -> 'cities') is distinct from 'array'
      or jsonb_typeof(p_state -> 'cities') is distinct from 'array'
      or jsonb_typeof(p_state -> 'log') is distinct from 'array'
      or jsonb_typeof(p_state -> 'draws') is distinct from 'array'
    then
      raise exception 'Invalid game state structure.';
    end if;

    if (p_state - 'cities' - 'log' - 'draws')
      is distinct from (v_room.state - 'cities' - 'log' - 'draws')
    then
      raise exception 'Group leaders cannot change global game settings.';
    end if;

    v_city_count := jsonb_array_length(v_room.state -> 'cities');
    if jsonb_array_length(p_state -> 'cities') <> v_city_count
      or v_member.city >= v_city_count
    then
      raise exception 'Group leaders cannot change the city list.';
    end if;

    for v_index in 0..(v_city_count - 1) loop
      if v_index <> v_member.city
        and (p_state -> 'cities' -> v_index) is distinct from (v_room.state -> 'cities' -> v_index)
      then
        raise exception 'Group leaders can only change their assigned city.';
      end if;
    end loop;

    v_old_city := v_room.state -> 'cities' -> v_member.city;
    v_new_city := p_state -> 'cities' -> v_member.city;
    if jsonb_typeof(v_old_city) is distinct from 'object'
      or jsonb_typeof(v_new_city) is distinct from 'object'
      or (v_new_city - 'stock' - 'approved' - 'developed' - 'developedProject'
        - 'pendingExploreBonus' - 'pendingForcedTrade')
        is distinct from
        (v_old_city - 'stock' - 'approved' - 'developed' - 'developedProject'
        - 'pendingExploreBonus' - 'pendingForcedTrade')
      or jsonb_typeof(v_new_city -> 'stock') is distinct from 'object'
      or jsonb_typeof(v_new_city -> 'approved') is distinct from 'boolean'
      or jsonb_typeof(v_old_city -> 'developed') is distinct from 'boolean'
      or jsonb_typeof(v_new_city -> 'developed') is distinct from 'boolean'
    then
      raise exception 'Group leaders may only update their city resources, approval, and one offered project.';
    end if;

    select count(*) into v_stock_count
    from jsonb_object_keys(v_new_city -> 'stock');

    if v_stock_count <> 7 or exists (
      select 1
      from jsonb_each(v_new_city -> 'stock') as stock(resource, amount)
      where stock.resource not in (
        'Water', 'Food', 'Greenery', 'Energy', 'Building Materials',
        'Reusable Materials', 'Eco Coins'
      )
      or case
        when jsonb_typeof(stock.amount) is distinct from 'number' then true
        else (stock.amount #>> '{}')::numeric < 0
          or trunc((stock.amount #>> '{}')::numeric) <> (stock.amount #>> '{}')::numeric
      end
    ) then
      raise exception 'City resources must be non-negative whole numbers.';
    end if;

    v_project_completed :=
      v_old_city -> 'developed' = 'false'::jsonb
      and v_new_city -> 'developed' = 'true'::jsonb;
    v_project_id := v_new_city ->> 'developedProject';

    if v_old_city -> 'developed' = 'true'::jsonb then
      if v_new_city -> 'developed' is distinct from 'true'::jsonb
        or v_new_city -> 'developedProject' is distinct from v_old_city -> 'developedProject'
      then
        raise exception 'A completed city project cannot be changed or repeated.';
      end if;
    elsif v_project_completed then
      if v_project_id is null
        or jsonb_typeof(v_new_city -> 'pendingExploreBonus') is distinct from 'boolean'
        or jsonb_typeof(v_new_city -> 'pendingForcedTrade') is distinct from 'boolean'
        or (
          case v_member.city
            when 0 then v_project_id not in ('D01', 'D02')
            when 1 then v_project_id not in ('D06', 'D02')
            when 2 then v_project_id not in ('D02', 'D06')
            when 3 then v_project_id not in ('D03', 'D05')
            when 4 then v_project_id not in ('D04', 'D01')
            else true
          end
        )
        or (
          v_new_city -> 'pendingExploreBonus' = 'true'::jsonb
          and v_project_id <> 'D03'
        )
        or (
          v_new_city -> 'pendingForcedTrade' = 'true'::jsonb
          and v_project_id <> 'D04'
        )
      then
        raise exception 'This city cannot complete the selected Develop Card.';
      end if;

      if (v_project_id = 'D01'
          and coalesce((v_old_city -> 'stock' ->> 'Eco Coins')::numeric, 0) < 2)
        or (v_project_id = 'D02'
          and (coalesce((v_old_city -> 'stock' ->> 'Water')::numeric, 0) < 2
            or coalesce((v_old_city -> 'stock' ->> 'Eco Coins')::numeric, 0) < 1))
        or (v_project_id = 'D03'
          and coalesce((v_old_city -> 'stock' ->> 'Reusable Materials')::numeric, 0) < 2)
        or (v_project_id = 'D04'
          and (coalesce((v_old_city -> 'stock' ->> 'Eco Coins')::numeric, 0) < 2
            or coalesce((v_old_city -> 'stock' ->> 'Building Materials')::numeric, 0) < 1))
        or (v_project_id = 'D05'
          and (coalesce((v_old_city -> 'stock' ->> 'Energy')::numeric, 0) < 1
            or coalesce((v_old_city -> 'stock' ->> 'Eco Coins')::numeric, 0) < 1))
        or (v_project_id = 'D06'
          and (coalesce((v_old_city -> 'stock' ->> 'Eco Coins')::numeric, 0) < 2
            or coalesce((v_old_city -> 'stock' ->> 'Energy')::numeric, 0) < 1))
      then
        raise exception 'The city does not have enough resources for this Develop Card.';
      end if;
    elsif v_new_city -> 'developed' is distinct from 'false'::jsonb
      or v_new_city -> 'developedProject' is distinct from v_old_city -> 'developedProject'
    then
      raise exception 'A city may complete only one Develop Card.';
    end if;

    if not v_project_completed
      and v_old_city -> 'pendingForcedTrade' is distinct from v_new_city -> 'pendingForcedTrade'
    then
      raise exception 'Only a completed Better Public Transport project can add a trade bonus.';
    end if;

    if v_new_city -> 'approved' = 'true'::jsonb then
      if jsonb_typeof(v_old_city -> 'needs') is distinct from 'object' then
        raise exception 'Final crisis requirements are invalid.';
      end if;

      select count(*) into v_need_count
      from jsonb_object_keys(v_old_city -> 'needs');

      if v_room.state ->> 'phase' is distinct from 'final'
        or v_need_count = 0
        or exists (
        select 1
        from jsonb_each(v_old_city -> 'needs') as requirement(resource, amount)
        where case
          when jsonb_typeof(requirement.amount) is distinct from 'number'
            or jsonb_typeof(v_new_city -> 'stock' -> requirement.resource) is distinct from 'number'
          then true
          else (v_new_city -> 'stock' -> requirement.resource #>> '{}')::numeric
            < (requirement.amount #>> '{}')::numeric
        end
      )
      then
        raise exception 'The city must meet its final requirements before approval.';
      end if;

      if v_room.state -> 'emergencies' ->> 'endOfWorldActive' = 'true'
        and exists (
          select 1
          from jsonb_each(v_new_city -> 'stock') as stock(resource, amount)
          where (stock.amount #>> '{}')::numeric < 1
        )
      then
        raise exception 'The city needs at least one card of every resource before approval.';
      end if;
    end if;

    v_old_log := coalesce(v_room.state -> 'log', '[]'::jsonb);
    v_new_log := p_state -> 'log';
    v_old_log_count := jsonb_array_length(v_old_log);
    v_new_log_count := jsonb_array_length(v_new_log);
    if v_new_log_count <> least(v_old_log_count + 1, 200)
      or jsonb_typeof(v_new_log -> 0) is distinct from 'object'
      or jsonb_typeof(v_new_log -> 0 -> 'msg') is distinct from 'string'
      or jsonb_typeof(v_new_log -> 0 -> 'time') is distinct from 'string'
    then
      raise exception 'Group leader updates must add one activity entry.';
    end if;

    if v_old_log_count < 200 then
      if (v_new_log - 0) is distinct from v_old_log then
        raise exception 'Group leaders cannot edit existing activity entries.';
      end if;
    elsif (v_new_log - 0) is distinct from (v_old_log - (v_old_log_count - 1)) then
      raise exception 'Group leaders cannot edit existing activity entries.';
    end if;

    v_old_draws := coalesce(v_room.state -> 'draws', '[]'::jsonb);
    v_new_draws := p_state -> 'draws';
    if v_new_draws is distinct from v_old_draws then
      if jsonb_array_length(v_new_draws) <> jsonb_array_length(v_old_draws) + 1
        or (v_new_draws - jsonb_array_length(v_old_draws)) is distinct from v_old_draws
      then
        raise exception 'Group leaders may only record a new Explore card draw.';
      end if;

      v_new_draw := v_new_draws -> (jsonb_array_length(v_new_draws) - 1);
      if jsonb_typeof(v_new_draw) is distinct from 'object'
        or v_new_draw ->> 'city' <> v_member.city::text
        or not exists (
          select 1
          from jsonb_array_elements(coalesce(v_room.state -> 'cards', '[]'::jsonb)) as card(value)
          where card.value ->> 'id' = v_new_draw ->> 'card'
        )
      then
        raise exception 'Explore card draws must belong to the assigned city and an existing card.';
      end if;
    end if;

    if not v_project_completed
      and v_old_city -> 'pendingExploreBonus' is distinct from v_new_city -> 'pendingExploreBonus'
    then
      if v_old_city -> 'pendingExploreBonus' is distinct from 'true'::jsonb
        or v_new_city -> 'pendingExploreBonus' is distinct from 'false'::jsonb
        or v_new_draws is distinct from v_old_draws
      then
        raise exception 'The Zero-Waste collaboration bonus can only be used on a successful challenge.';
      end if;

      select draw.value into v_new_draw
      from jsonb_array_elements(v_old_draws) with ordinality as draw(value, position)
      where draw.value ->> 'city' = v_member.city::text
      order by draw.position desc
      limit 1;

      if jsonb_typeof(v_new_draw) is distinct from 'object'
        or not exists (
          select 1
          from jsonb_array_elements(coalesce(v_room.state -> 'cards', '[]'::jsonb)) as card(value)
          where card.value ->> 'id' = v_new_draw ->> 'card'
            and card.value ->> 'category' in ('Brain Challenge', 'Fun Task')
        )
      then
        raise exception 'The Zero-Waste collaboration bonus can only be used on a successful challenge.';
      end if;
    end if;
  end if;

  update public.game_rooms
  set state = p_state,
      version = version + 1,
      updated_at = now()
  where code = p_code
    and version = p_expected_version
  returning version into v_new_version;

  return v_new_version;
end;
$$;

-- Disable the original room-code-only RPCs so an older client cannot bypass roles.
do $$
begin
  if to_regprocedure('public.join_room(text,jsonb)') is not null then
    execute 'revoke all on function public.join_room(text,jsonb) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.get_room(text)') is not null then
    execute 'revoke all on function public.get_room(text) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.get_room_version(text)') is not null then
    execute 'revoke all on function public.get_room_version(text) from public, anon, authenticated';
  end if;
  if to_regprocedure('public.save_room(text,bigint,jsonb)') is not null then
    execute 'revoke all on function public.save_room(text,bigint,jsonb) from public, anon, authenticated';
  end if;
end;
$$;

revoke all on function public.join_room(text, jsonb, text, integer) from public, anon, authenticated;
revoke all on function public.get_room(text, text) from public, anon, authenticated;
revoke all on function public.get_room_version(text, text) from public, anon, authenticated;
revoke all on function public.save_room(text, text, bigint, jsonb) from public, anon, authenticated;

grant execute on function public.join_room(text, jsonb, text, integer) to anon, authenticated;
grant execute on function public.get_room(text, text) to anon, authenticated;
grant execute on function public.get_room_version(text, text) to anon, authenticated;
grant execute on function public.save_room(text, text, bigint, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
