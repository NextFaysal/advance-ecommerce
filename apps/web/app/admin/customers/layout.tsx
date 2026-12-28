import { adminPageMetadata } from "@/admin/page-title";

// Tab title only (wave G3): the page below is a client component,
// so its per-page title lives in this passthrough layout.
export const generateMetadata = () => adminPageMetadata("/admin/customers");

export default function AdminSectionLayout({ children }: { children: React.ReactNode }) {
  return children;
}
