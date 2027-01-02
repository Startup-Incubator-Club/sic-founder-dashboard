import type { MetadataRoute } from "next";

/** Lets founders add the dashboard to a phone's home screen, where it opens as its own app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "SIC Founder Dashboard",
    short_name: "SIC",
    description: "SIC x Keshif founder dashboard",
    start_url: "/",
    display: "standalone",
    background_color: "#0b0a0f",
    theme_color: "#0b0a0f",
    icons: (["any", "maskable"] as const).flatMap((purpose) => [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose },
    ]),
  };
}
