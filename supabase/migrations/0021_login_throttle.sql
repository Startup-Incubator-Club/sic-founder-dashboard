-- Login rate limit (design doc 2026-12-30-login-rate-limit-design.md).
--
-- Sign-in runs in a server action, so Supabase Auth's own per-IP limits see the server's address,
-- not the visitor's: one person hammering /login could trip them for everyone, or never trip them.
-- This counts attempts per email and per visitor IP, separately for passwords and sign-in links.
--
--   * Only the service role touches it. A client that could call take_login_attempt could fill a
--     stranger's counter and lock them out, so there are no policies and no client grants.
--   * email_hash is a sha256 of the lowercased email (src/lib/auth/throttle.ts): no plaintext
--     addresses typed by strangers are stored.
--   * A refused attempt is not counted, so a lockout ends when the window passes.
--   * Rows older than a day are deleted on each call.

create table login_attempts (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('password', 'link')),
  email_hash text not null check (length(email_hash) between 1 and 128),
  ip text not null check (length(ip) between 1 and 64),
  at timestamptz not null default now()
);
create index login_attempts_email on login_attempts (kind, email_hash, at);
create index login_attempts_ip on login_attempts (kind, ip, at);
create index login_attempts_at on login_attempts (at);

alter table login_attempts enable row level security;
revoke all on login_attempts from public, anon, authenticated;

-- Records one attempt and returns true, or returns false (recording nothing) when the email or
-- the IP already has its limit of attempts of this kind inside the window.
create function take_login_attempt(
  p_kind text,
  p_email_hash text,
  p_ip text,
  p_max_email int,
  p_max_ip int,
  p_window_seconds int
) returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  since timestamptz;
begin
  if p_max_email < 1 or p_max_ip < 1 or p_window_seconds < 1 then
    raise exception 'take_login_attempt: limits and window must be positive';
  end if;
  since := now() - make_interval(secs => p_window_seconds);

  -- Serialize per email, then per IP (always that order, so no deadlock), so parallel requests
  -- can't all slip in under the limit.
  perform pg_advisory_xact_lock(hashtextextended('login-email:' || p_kind || ':' || p_email_hash, 0));
  perform pg_advisory_xact_lock(hashtextextended('login-ip:' || p_kind || ':' || p_ip, 0));

  delete from public.login_attempts where at < now() - interval '1 day';

  if (select count(*) from public.login_attempts
        where kind = p_kind and email_hash = p_email_hash and at > since) >= p_max_email
     or (select count(*) from public.login_attempts
        where kind = p_kind and ip = p_ip and at > since) >= p_max_ip then
    return false;
  end if;

  insert into public.login_attempts (kind, email_hash, ip) values (p_kind, p_email_hash, p_ip);
  return true;
end
$$;

-- After a correct password: that email's password attempts stop counting (and stop counting
-- against its IP).
create function clear_login_attempts(p_email_hash text) returns void
language sql
volatile
security invoker
set search_path = ''
as $$
  delete from public.login_attempts where kind = 'password' and email_hash = p_email_hash;
$$;

revoke execute on function take_login_attempt(text, text, text, int, int, int) from public, anon, authenticated;
revoke execute on function clear_login_attempts(text) from public, anon, authenticated;
grant execute on function take_login_attempt(text, text, text, int, int, int) to service_role;
grant execute on function clear_login_attempts(text) to service_role;
grant select, insert, delete on login_attempts to service_role;
