import { resolve } from "node:path";
import { ADVISORS } from "../src/lib/agents/advisors";
import { anthropicClient } from "../src/lib/agents/llm";
import { validateCites } from "../src/lib/agents/runner";
import { loadTeamData } from "../src/lib/data/teamData";
import { adminClient } from "../src/lib/supabase/admin";
import { assertLocalTarget } from "./seed";

/** Manual spot-check against the real model on the seeded teams. Writes nothing to the database. */
async function main(): Promise<void> {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // no .env.local: rely on the real environment
  }
  try {
    assertLocalTarget(process.env.SUPABASE_URL, []);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error("eval:agents needs ANTHROPIC_API_KEY set (in .env.local or the environment).");
    process.exit(1);
  }

  const db = adminClient();
  const { data: teams, error } = await db.from("teams").select("id, name").order("name");
  if (error || !teams || teams.length === 0) {
    console.error("eval:agents found no teams. Run `npm run seed` first.");
    process.exit(1);
  }
  const llm = anthropicClient();
  for (const team of teams) {
    console.log(`\n== ${team.name}`);
    const data = await loadTeamData(db, team.id);
    for (const advisor of ADVISORS) {
      try {
        const cards = await advisor.run(data, llm);
        if (cards.length === 0) console.log(`  ${advisor.name}: no cards`);
        for (const card of cards) {
          const claim = card.claim.length > 80 ? `${card.claim.slice(0, 77)}...` : card.claim;
          const ok = await validateCites(team.id, card);
          console.log(`  ${advisor.name} | ${claim} | cites ${ok ? "valid" : "INVALID"}`);
        }
      } catch (e) {
        console.log(`  ${advisor.name}: failed (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(process.cwd(), "scripts", "eval-agents.ts")) {
  void main();
}
