-- Final review A2 (I1): spend can now be logged by founders. Amounts may not be negative.
-- (Zero is allowed: a logged "free" item is still evidence of what was bought.)

alter table spend_entries
  add constraint spend_entries_amount_nonnegative check (amount_cents >= 0);
