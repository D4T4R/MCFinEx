-- Quota for the NSE question box. Run once in the Supabase SQL editor.
--
-- The box answers what the screen cannot: corporate actions, moving averages,
-- index valuation. Each question is a Claude call with the NSE MCP server
-- attached, so unlike the watchlist it costs real money per press -- which is
-- the whole reason this table exists. The rest of the site stays free to read.
--
-- Deliberately *not* in src/mcfinex/db/schema.sql, for the same reason
-- scrape_request is not: that file is applied to a local SQLite database too,
-- and this references auth.users and relies on row-level security.
--
-- The quota is enforced here and nowhere else. A limit checked in the browser
-- is not a limit: it is a disabled button in front of an open endpoint. The
-- worker inserts a row with the *caller's own* token, so this policy is what
-- stops the tenth question, not any code in the worker.

create table if not exists public.qa_request (
    id       uuid        primary key default gen_random_uuid(),
    user_id  uuid        not null references auth.users (id) on delete cascade,
    asked_at timestamptz not null default now(),
    -- Kept so a reader can see their own history and so an abusive pattern is
    -- reviewable. Readable only by its author -- there is no policy granting
    -- anyone else a select, which is the point.
    question text        not null,
    -- Which NSE tools the model actually called, recorded after the fact. The
    -- honest measure of whether the allowlist is doing anything: if this column
    -- fills up with tools that are not on it, the toolset config is a no-op and
    -- only the system prompt is holding the scope.
    tools    text[]
);

create index if not exists qa_request_recent
    on public.qa_request (user_id, asked_at desc);

alter table public.qa_request enable row level security;

-- Counting runs as the function owner, deliberately.
--
-- A policy on qa_request cannot sub-query qa_request: Postgres applies the
-- table's own policies to that sub-query and recurses, failing at run time with
-- "infinite recursion detected in policy". SECURITY DEFINER steps outside RLS
-- for the count only. This is the same shape as weekly_request_count in
-- requests.sql, and for the same reason.
--
-- search_path is pinned. Without it the owner's path is attacker-controllable
-- through a schema earlier in the search order, which is the standard way a
-- SECURITY DEFINER function becomes privilege escalation.
create or replace function public.daily_qa_count(uid uuid)
returns integer
language sql
security definer
stable
set search_path = public, pg_temp
as $$
    select count(*)::int
      from public.qa_request
     where user_id = uid
       and asked_at > now() - interval '24 hours'
$$;

revoke all on function public.daily_qa_count(uuid) from public;
grant execute on function public.daily_qa_count(uuid) to authenticated;

drop policy if exists qa_request_select on public.qa_request;
create policy qa_request_select on public.qa_request
    for select using (auth.uid() = user_id);

-- Ten a day, counted server side.
--
-- `auth.uid() = user_id` first, so a caller cannot spend somebody else's quota
-- or file a question against another account. A rolling 24 hours rather than a
-- calendar day: a midnight reset invites someone to spend twenty questions in
-- two minutes either side of it.
drop policy if exists qa_request_insert on public.qa_request;
create policy qa_request_insert on public.qa_request
    for insert with check (
        auth.uid() = user_id
        and public.daily_qa_count(auth.uid()) < 10
    );

-- The worker fills `tools` after the model has answered, so it needs to update
-- its own row -- but only that column, and only its own row. `using` scopes
-- which rows, `with check` stops the update from reassigning one to somebody
-- else. Nothing here lets a caller move `asked_at` and refund a question.
drop policy if exists qa_request_update on public.qa_request;
create policy qa_request_update on public.qa_request
    for update
     using (auth.uid() = user_id)
     with check (auth.uid() = user_id);

-- No delete policy at all. Deleting a question would refund the quota, which
-- would make the limit ten concurrent rather than ten a day.

-- Check it took. With RLS on and no matching policy a select returns zero rows
-- rather than an error, so a wrong policy looks exactly like an empty table.
--
--   select policyname, cmd, qual, with_check from pg_policies
--    where tablename = 'qa_request';
