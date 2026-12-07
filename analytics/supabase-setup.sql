-- Настройка Supabase для хранения общих лайков, событий и обращений сайта ИПФ ПГНИУ.
-- Выполните этот SQL в Supabase -> SQL Editor.

create table if not exists public.reactions (
  key text primary key,
  count integer not null default 0 check (count >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.analytics_events (
  id bigint generated always as identity primary key,
  event text not null,
  tab text,
  params jsonb default '{}'::jsonb,
  viewport text,
  created_at timestamptz not null default now()
);

create table if not exists public.submissions (
  id text primary key,
  type text not null,
  title text not null,
  category text,
  related text,
  content text not null,
  price text,
  contact text,
  status text not null default 'pending',
  created_at timestamptz not null default now()
);

-- Функция атомарного увеличения/уменьшения счётчика лайков
create or replace function public.bump_reaction(reaction_key text, delta integer)
returns integer
language plpgsql
security definer
as $$
declare
  new_count integer;
begin
  insert into public.reactions (key, count, updated_at)
  values (reaction_key, greatest(0, delta), now())
  on conflict (key) do update
    set count = greatest(0, public.reactions.count + delta),
        updated_at = now()
  returning count into new_count;

  return new_count;
end;
$$;

alter table public.reactions enable row level security;
alter table public.analytics_events enable row level security;
alter table public.submissions enable row level security;

create policy "Public read reactions" on public.reactions for select using (true);
create policy "Public insert events" on public.analytics_events for insert with check (true);
create policy "Public insert submissions" on public.submissions for insert with check (true);
grant execute on function public.bump_reaction(text, integer) to anon, authenticated;
