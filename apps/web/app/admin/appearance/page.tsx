import { redirect } from "next/navigation";

// Appearance root has no page of its own — theme management is the
// landing surface (sidebar "থিম" points there). Redirect instead of 404.
export default function AppearancePage() {
  redirect("/admin/appearance/themes");
}
