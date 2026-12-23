import { useEffect, useState } from "react";
import type { DashboardFilters } from "../types/fleet";
import { getFilteredPortalData } from "../services/dataAccess";
import { fetchCaseEquipmentReport } from "../services/adapters/caseEquipmentService";
import Analytics from "./Analytics";
import { analyticsFleet, dates, type Machine, type Reading } from "./model";
export default function CasePage({
  filters,
  refreshKey,
  canExport,
  back,
}: {
  filters: DashboardFilters;
  refreshKey: number;
  canExport: boolean;
  back: () => void;
}) {
  const [data, setData] = useState<{
    fleet: Machine[];
    api: Reading[];
    status: string;
    scope: string;
  }>({ fleet: [], api: [], status: "", scope: "" });
  const scope = JSON.stringify(filters);
  useEffect(() => {
    let disposed = false,
      timer = 0;
    const f: DashboardFilters = JSON.parse(scope);
    async function load() {
      try {
        const { filteredVehicles, sites } = await getFilteredPortalData({
          ...f,
          company: "Case",
          shift: "All",
        });
        if (disposed) return;
        const fleet = analyticsFleet(filteredVehicles
          .filter((v) => v.company === "Case" && v.source === "CASE_EQUIPMENT_LIVE")
          .map((v) => ({
            vin: v.trackerId.trim().toUpperCase(),
            name: v.doorNumber || v.vehicleNumber,
            site:
              v.siteName ||
              sites.find((s) => s.id === v.siteId)?.name ||
              "Unassigned",
          })));
        const allowed = new Set(fleet.map(m => m.vin));
        const days = dates(f.dateFrom, f.dateTo);
        const api: Reading[] = [];
        let latest = 0;
        let pending = 0,
          failed = 0;
        if (days.length <= 31 && fleet.length)
          for (const date of days) {
            if (disposed) return;
            const from = new Date(date + "T00:00:00+05:30").toISOString();
            if (Date.parse(from) >= Date.now()) continue;
            const to = new Date(date + "T23:59:59+05:30").toISOString();
            const result = await fetchCaseEquipmentReport({
              from,
              to,
              forceRefresh: true,
            });
            if (!result) {
              failed++;
              continue;
            }
            if (result.processing) {
              pending++;
              continue;
            }
            latest = Math.max(latest, Date.parse(result.fetchedAt) || 0);
            for (const row of result.rows) {
              if (!allowed.has(row.machine.trim().toUpperCase())) continue;
              const work = row.workingHours,
                idle = row.idleHours;
              api.push({
                date,
                vin: row.machine.trim().toUpperCase(),
                fuel: row.totalFuel,
                source: "API",
                work,
                idle,
                hours:
                  row.operatingHours ??
                  (work != null && idle != null ? work + idle : null),
                issue: row.issues?.join(", "),
              });
            }
          }
        if (disposed) return;
        setData({
          scope,
          api,
          fleet,
          status:
            (latest ? "Latest API collection " + new Date(latest).toLocaleString("en-IN",{timeZone:"Asia/Kolkata"}) + " IST · " : "") +
            "API checked " +
            new Date().toLocaleTimeString("en-IN", {
              timeZone: "Asia/Kolkata",
            }) +
            " IST · " +
            pending +
            " days pending · " +
            failed +
            " failed",
        });
        timer = window.setTimeout(load, pending || failed ? 60000 : 300000);
      } catch {
        if (!disposed) {
          setData((old) => ({
            ...old,
            status: "Unable to refresh fleet. Retrying in a minute.",
          }));
          timer = window.setTimeout(load, 60000);
        }
      }
    }
    void load();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [scope, refreshKey]);
  if (data.scope !== scope)
    return (
      <div>
        <button onClick={back}>Back to OEM reports</button>
        <p>
          {data.status.startsWith("Unable")
            ? data.status
            : "Loading the selected CASE fleet and daily readings…"}
        </p>
      </div>
    );
  return (
    <Analytics
      {...data}
      from={filters.dateFrom}
      to={filters.dateTo}
      back={back}
      canExport={canExport}
    />
  );
}
