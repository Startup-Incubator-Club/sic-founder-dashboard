-- Final review A3 (I2): one profile per email, case-insensitive. Profiles are written only
-- by the service role (invites and the bootstrap SQL), which always stores lowercase emails.

create unique index profiles_email_lower_key on profiles (lower(email));
