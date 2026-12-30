"use client";

import { useActionState } from "react";
import type { FormState } from "../../(founder)/(gated)/log/form-state";
import { createTeamAction, inviteAction } from "./actions";

export function InviteForms({ teams }: { teams: { id: string; name: string }[] }) {
  const [teamState, teamAction, teamPending] = useActionState<FormState, FormData>(createTeamAction, {});
  const [inviteState, inviteFormAction, invitePending] = useActionState<FormState, FormData>(inviteAction, {});
  const note = (s: FormState) =>
    s.message && (
      <p role={s.ok ? "status" : "alert"} className={s.ok ? "success" : "error"}>{s.message}</p>
    );
  return (
    <div className="pair">
      <section>
        <h2>Create a team</h2>
        <form action={teamAction} className="form">
          <label>
            Team name
            <input name="name" required />
          </label>
          {note(teamState)}
          <button type="submit" disabled={teamPending}>Create team</button>
        </form>
      </section>

      <section>
        <h2>Invite someone</h2>
        <form action={inviteFormAction} className="form">
          <label>
            Email
            <input name="email" type="email" required />
          </label>
          <label>
            Role
            <select name="role" defaultValue="founder">
              <option value="founder">Founder</option>
              <option value="staff">Staff</option>
              <option value="keshif">Keshif</option>
              <option value="reviewer">Reviewer</option>
            </select>
          </label>
          <label>
            Team (founders only)
            <select name="teamId" defaultValue="">
              <option value="">No team</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </label>
          {note(inviteState)}
          <button type="submit" disabled={invitePending}>Send invite</button>
        </form>
      </section>
    </div>
  );
}
