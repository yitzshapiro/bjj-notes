import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "BJJ Notes",
    short_name: "BJJ Notes",
    description: "Study jiu-jitsu clips, choose a focus for class and log your rounds.",
    start_url: "/train",
    scope: "/",
    display: "standalone",
    background_color: "#073c35",
    theme_color: "#073c35",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Ask Coach", description: "Find clips for a problem from training.", url: "/coach" },
      { name: "Log a session", description: "Record what happened on the mat.", url: "/train?tab=journal" },
    ],
  };
}
