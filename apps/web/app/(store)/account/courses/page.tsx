/**
 * /account/courses — "আমার কোর্স" (ADV-23 vertical 6, LMS-lite).
 *
 * Lists the courses the signed-in customer CURRENTLY has access
 * to. Access is derived from their orders on every render (see
 * src/courses/service.ts for the rule) — a refunded or returned
 * course order drops off this list by itself; there is no
 * enrolment row to go stale. Logged-out visitors are sent to
 * /account. Flag OFF renders an honest "not enabled" notice — no
 * fake UI for a locked module.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentCustomer } from "@/customer-auth/auth";
import { coursesEnabled } from "@/courses/flags";
import { formatDisplayDate } from "@/lib/format-date";
import { listCustomerCourses } from "@/courses/service";
import { Icon } from "@/components/ui/icon";
import { getRequestLocale } from "@/i18n/server";
import { interpolate, pick } from "@/i18n/locale";
import { ACCOUNT_STRINGS } from "../strings";
import AccountNav from "../account-nav";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  return {
    title: s.coursesMetaTitle,
    description: s.coursesMetaDescription,
    robots: { index: false, follow: false },
  };
}

export default async function AccountCoursesPage() {
  const locale = await getRequestLocale();
  const s = pick(locale, ACCOUNT_STRINGS);
  const customer = await getCurrentCustomer();
  if (customer === null) redirect("/account");

  if (!coursesEnabled()) {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-10 lg:max-w-5xl">
        <h1 className="font-display text-2xl font-bold text-text-main">{s.myCourses}</h1>
        <div className="lg:flex lg:items-start lg:gap-6">
          <AccountNav />
          <div className="min-w-0 flex-1">
            <p className="mt-6 rounded-2xl border border-border bg-card p-5 text-sm leading-6 text-text-muted shadow-card">
              {s.coursesNotEnabled}
            </p>
          </div>
        </div>
      </main>
    );
  }

  const courses = await listCustomerCourses(customer.id);

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-10 lg:max-w-5xl">
      <h1 className="font-display text-2xl font-bold text-text-main">{s.myCourses}</h1>
      <p className="mt-1.5 text-sm leading-6 text-text-muted">
        {s.coursesIntro}
      </p>

      <div className="lg:flex lg:items-start lg:gap-6">
        <AccountNav />
        <div className="min-w-0 flex-1">
      {courses.length === 0 ? (
        <p className="mt-6 rounded-2xl border border-border bg-card p-5 text-sm leading-6 text-text-muted shadow-card">
          {s.coursesNoneBefore}{" "}
          <a href="/shop" className="font-semibold text-primary-strong hover:underline">
            {s.coursesGoShop}
          </a>{" "}
          {s.coursesNoneAfter}
        </p>
      ) : (
        <ul className="mt-6 space-y-4">
          {courses.map((course) => (
            <li
              key={course.productId}
              className="rounded-2xl border border-border bg-card p-5 shadow-card"
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-primary-strong"
                >
                  <span className="text-base" aria-hidden="true">▶</span>
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-base font-bold text-text-main">{course.productName}</h2>
                  <p className="mt-1 text-xs leading-5 text-text-muted">
                    {s.orderLabel} {course.orderNo} · {formatDisplayDate(course.grantedAt, locale)}
                    {course.outline
                      ? ` · ${interpolate(s.coursesModulesLessons, {
                          modules: course.outline.modules.length,
                          lessons: course.outline.totalLessons,
                        })}`
                      : ` · ${s.coursesOutlineUnpublished}`}
                  </p>
                </div>
              </div>
              <a
                href={`/account/courses/${course.productId}`}
                className="brand-gradient mt-4 inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-md transition"
              >
                {s.coursesGoToCourse}
                <Icon name="arrow-right" size={16} />
              </a>
            </li>
          ))}
        </ul>
      )}
        </div>
      </div>
    </main>
  );
}
