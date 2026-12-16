-- Task 16: sign-in link cooldown.
--
--   * profiles.last_link_sent_at: when a self-service sign-in link was last emailed.
--     requestSignInLink skips the send while it is under 10 minutes old. Clients
--     already cannot update profiles (0002), so only the service role sets it.

alter table profiles add column last_link_sent_at timestamptz;
