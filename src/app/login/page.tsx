import { Suspense } from "react";
import { LoginForms } from "./LoginForms";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForms />
    </Suspense>
  );
}
