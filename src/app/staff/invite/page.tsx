import { requireStaffCtx } from "../guard";
import { InviteForms } from "./InviteForms";

export const dynamic = "force-dynamic";

export default async function InvitePage() {
  const ctx = await requireStaffCtx();
  if (ctx.role !== "staff") {
    return (
      <main>
        <h1>Invites</h1>
        <p className="muted">Only SIC staff can invite people.</p>
      </main>
    );
  }
  const { data } = await ctx.db.from("teams").select("id, name").order("name");
  return (
    <main>
      <h1>Invites</h1>
      <p className="muted">Sign-in is invite-only. Founders get a link by email and join their team.</p>
      <InviteForms teams={(data ?? []) as { id: string; name: string }[]} />
    </main>
  );
}
