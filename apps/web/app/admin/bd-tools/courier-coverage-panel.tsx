"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { useLocale } from "@/i18n/LocaleProvider";
import { pick } from "@/i18n/locale";
import { BD_TOOLS_STRINGS, type BdToolsStrings } from "./strings";

// Row data: district/upazila names are data; zone codes are stable
// keys; eta + delivery-type values are Bangla source strings whose
// DISPLAY labels come from the dictionary (zoneLabel / etaLabel /
// deliveryLabel below) so English staff don't see Bangla cell text.
const POPULAR_AREAS = [
  { district: "Dhaka", upazila: "Mirpur", zone: "Inside Dhaka", eta: "২৪-৪৮ ঘণ্টা", charge: 60, steadfast: "হোম ডেলিভারি", pathao: "হোম ডেলিভারি", redx: "হোম ডেলিভারি", paperfly: "হোম ডেলিভারি" },
  { district: "Chattogram", upazila: "Kotwali", zone: "District City", eta: "৪৮-৭২ ঘণ্টা", charge: 120, steadfast: "হোম ডেলিভারি", pathao: "হোম ডেলিভারি", redx: "হোম ডেলিভারি", paperfly: "হোম ডেলিভারি" },
  { district: "Sylhet", upazila: "Sylhet Sadar", zone: "District City", eta: "৪৮-৭২ ঘণ্টা", charge: 120, steadfast: "হোম ডেলিভারি", pathao: "হোম ডেলিভারি", redx: "হোম ডেলিভারি", paperfly: "হোম ডেলিভারি" },
  { district: "Bogura", upazila: "Bogura Sadar", zone: "District City", eta: "৪৮-৭২ ঘণ্টা", charge: 120, steadfast: "হোম ডেলিভারি", pathao: "হোম ডেলিভারি", redx: "হোম ডেলিভারি", paperfly: "হোম ডেলিভারি" },
  { district: "Cox's Bazar", upazila: "Teknaf", zone: "Remote Upazila", eta: "৩-৫ দিন", charge: 140, steadfast: "হোম ডেলিভারি (সাব-হাব)", pathao: "পয়েন্ট পিকআপ", redx: "পয়েন্ট পিকআপ", paperfly: "হোম ডেলিভারি" },
  { district: "Panchagarh", upazila: "Tetulia", zone: "Remote Upazila", eta: "৩-৫ দিন", charge: 140, steadfast: "হোম ডেলিভারি", pathao: "পয়েন্ট পিকআপ", redx: "পয়েন্ট পিকআপ", paperfly: "হোম ডেলিভারি" },
  { district: "Rangamati", upazila: "Kaptai", zone: "Hill Tracts", eta: "৩-৫ দিন", charge: 150, steadfast: "হোম ডেলিভারি (সীমিত)", pathao: "পয়েন্ট পিকআপ", redx: "পয়েন্ট পিকআপ", paperfly: "হোম ডেলিভারি" },
];

function zoneLabel(s: BdToolsStrings, zone: string): string {
  switch (zone) {
    case "Inside Dhaka":
      return s.covZoneInsideDhaka;
    case "District City":
      return s.covZoneDistrictCity;
    case "Remote Upazila":
      return s.covZoneRemote;
    case "Hill Tracts":
      return s.covZoneHill;
    default:
      return zone;
  }
}

function etaLabel(s: BdToolsStrings, eta: string): string {
  switch (eta) {
    case "২৪-৪৮ ঘণ্টা":
      return s.covEta2448;
    case "৪৮-৭২ ঘণ্টা":
      return s.covEta4872;
    case "৩-৫ দিন":
      return s.covEta35;
    default:
      return eta;
  }
}

function deliveryLabel(s: BdToolsStrings, value: string): string {
  switch (value) {
    case "হোম ডেলিভারি":
      return s.covHome;
    case "হোম ডেলিভারি (সাব-হাব)":
      return s.covHomeSubHub;
    case "হোম ডেলিভারি (সীমিত)":
      return s.covHomeLimited;
    case "পয়েন্ট পিকআপ":
      return s.covPointPickup;
    default:
      return value;
  }
}

export function CourierCoveragePanel() {
  const { locale } = useLocale();
  const s = pick(locale, BD_TOOLS_STRINGS);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedZone, setSelectedZone] = useState<string>("all");

  const filtered = POPULAR_AREAS.filter((a) => {
    const matchSearch =
      a.district.toLowerCase().includes(searchTerm.toLowerCase()) ||
      a.upazila.toLowerCase().includes(searchTerm.toLowerCase());
    const matchZone = selectedZone === "all" || a.zone === selectedZone;
    return matchSearch && matchZone;
  });

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-base font-semibold text-text-main">{s.covTitle}</h2>
        <p className="mt-0.5 text-xs text-text-muted">{s.covIntro}</p>
      </div>

      {/* Filter and Search Bar */}
      <Card className="p-4 bg-surface-2">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder={s.covSearchPlaceholder}
              className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs outline-none focus:border-brand-500"
            />
          </div>
          <select
            value={selectedZone}
            onChange={(e) => setSelectedZone(e.target.value)}
            className="h-10 rounded-lg border border-border bg-card px-3 text-xs outline-none"
          >
            <option value="all">{s.covZoneAll}</option>
            <option value="Inside Dhaka">{s.covZoneInsideDhaka}</option>
            <option value="District City">{s.covZoneDistrictCity}</option>
            <option value="Remote Upazila">{s.covZoneRemote}</option>
            <option value="Hill Tracts">{s.covZoneHill}</option>
          </select>
        </div>
      </Card>

      {/* Coverage Table */}
      <div className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border bg-surface-2 text-text-muted">
            <tr>
              <th className="p-3">{s.covColArea}</th>
              <th className="p-3">{s.covColZone}</th>
              <th className="p-3">{s.covColEta}</th>
              <th className="p-3">{s.covColCharge}</th>
              <th className="p-3">Steadfast</th>
              <th className="p-3">Pathao</th>
              <th className="p-3">RedX</th>
              <th className="p-3">Paperfly</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {filtered.map((item, idx) => (
              <tr key={idx} className="hover:bg-surface-1">
                <td className="p-3">
                  <span className="font-bold text-text-main">{item.upazila}</span>
                  <span className="block text-[11px] text-text-muted">{item.district}</span>
                </td>
                <td className="p-3">
                  <Badge tone={item.zone === "Inside Dhaka" ? "brand" : item.zone === "District City" ? "info" : "neutral"}>
                    {zoneLabel(s, item.zone)}
                  </Badge>
                </td>
                <td className="p-3 font-medium text-text-main">{etaLabel(s, item.eta)}</td>
                <td className="p-3 font-mono font-bold text-text-main">৳ {item.charge}</td>
                <td className="p-3">
                  <Badge tone={item.steadfast.includes("হোম") ? "success" : "warning"}>
                    {deliveryLabel(s, item.steadfast)}
                  </Badge>
                </td>
                <td className="p-3">
                  <Badge tone={item.pathao.includes("হোম") ? "success" : "neutral"}>
                    {deliveryLabel(s, item.pathao)}
                  </Badge>
                </td>
                <td className="p-3">
                  <Badge tone={item.redx.includes("হোম") ? "success" : "neutral"}>
                    {deliveryLabel(s, item.redx)}
                  </Badge>
                </td>
                <td className="p-3">
                  <Badge tone="success">{deliveryLabel(s, item.paperfly)}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
