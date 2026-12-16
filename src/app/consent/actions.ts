"use server";

import { redirect } from "next/navigation";
import { acceptConsent } from "@/lib/consent";
import { serverClient } from "@/lib/supabase/server";

/** The user id comes from the session, never from the form. */
export async function acceptConsentAction(): Promise<void> {
  const { data } = await (await serverClient()).auth.getUser();
  if (!data.user) redirect("/login");
  await acceptConsent(data.user.id);
  redirect("/");
}
