import { redirect } from "next/navigation";
import { getCtx } from "@/lib/supabase/server";
import { GithubSection } from "./GithubSection";

export const dynamic = "force-dynamic";

/** Founder's connections. Founders only, own team. */
export default async function ConnectionsPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await getCtx();
  if (!ctx) redirect("/login");
  if (ctx.role !== "founder") redirect("/staff");
  // Called as a function (not <GithubSection />) so its reads happen here, before rendering.
  const github = await GithubSection({ ctx, notice: (await props.searchParams)?.github });

  return (
    <main>
      <h1>Connections</h1>
      {github}
    </main>
  );
}
