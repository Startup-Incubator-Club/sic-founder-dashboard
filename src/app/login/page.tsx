import { Suspense } from "react";
import { LoginForms } from "./LoginForms";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  // Seeded users are the only ones with passwords; in production everyone signs in by email link.
  const showPassword = process.env.VERCEL_ENV !== "production";
  return (
    <Suspense>
      <LoginForms showPassword={showPassword} />
    </Suspense>
  );
}
