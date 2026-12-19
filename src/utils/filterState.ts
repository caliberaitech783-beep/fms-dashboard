import type { DashboardFilters } from "../types/fleet";
import { getOperationalShiftPeriod } from "./shiftResolver.ts";

type FleetTimePeriod = Pick<DashboardFilters, "dateFrom" | "dateTo" | "timeFrom" | "timeTo">;

function withSelectedShiftPeriod(filters: DashboardFilters, shiftDate: string): DashboardFilters {
  const period = getOperationalShiftPeriod(filters.siteId === "All" && ["EV","Excavators","Other equipment"].includes(filters.fleetGroup ?? "") ? "gauri" : filters.siteId, shiftDate, filters.shift);
  return period
    ? { ...filters, ...period, timePeriodMode: "schedule" }
    : filters.siteId === "All" ? { ...filters, dateFrom: shiftDate, dateTo: shiftDate, timeFrom: "00:00", timeTo: "23:59", timePeriodMode: "schedule" } : filters;
}

export function applyFleetTimePeriod(
  current: DashboardFilters,
  period: FleetTimePeriod,
): DashboardFilters {
  return { ...current, ...period, timePeriodMode: "custom" };
}

export function applyFleetFilterChange<K extends keyof DashboardFilters>(
  current: DashboardFilters,
  key: K,
  value: DashboardFilters[K],
): DashboardFilters {
  let next = { ...current, [key]: value };

  if (key === "fleetGroup") {
    next.assetCategory = value === "Trucks" ? "Truck" : value === "EV" || value === "All" ? "All" : "HEMM";
    next.company = value === "EV" ? "LiuGong" : "All";
    next.assetType = "All";
    next.modelNumber = "All";
    next.contractType = "All";
    next.siteId = "All";
    next.vehicleNumber = "";
    next.status = "All";
  } else if (key === "region") {
    next.siteId = "All";
    next.modelNumber = "All";
  } else if (key === "siteId") {
    next.contractType = "All";
    if (!current.fleetGroup) next.assetCategory = "All";
    next.assetType = "All";
    next.modelNumber = "All";
  } else if (key === "contractType") {
    if (!current.fleetGroup) next.assetCategory = "All";
    next.assetType = "All";
    if (current.fleetGroup !== "EV") next.company = "All";
    next.modelNumber = "All";
  } else if (key === "assetCategory") {
    next.assetType = "All";
    if (current.fleetGroup !== "EV") next.company = "All";
    next.modelNumber = "All";
  } else if (key === "assetType") {
    if (current.fleetGroup !== "EV") next.company = "All";
    next.modelNumber = "All";
  } else if (key === "company") {
    next.modelNumber = "All";
  }

  if (key === "shift" && value === "All") {
    next = { ...next, dateTo: current.dateFrom, timeFrom: "00:00", timeTo: "23:59", timePeriodMode: "schedule" };
  } else if (key === "shift" && ["A", "B", "C"].includes(String(value))) {
    const shiftDate = ["A", "B", "C"].includes(current.shift)
      ? current.dateFrom
      : current.dateTo;
    next = withSelectedShiftPeriod(next, shiftDate);
  } else if ((key === "siteId" || (key === "fleetGroup" && current.timePeriodMode !== "custom")) && ["A", "B", "C"].includes(next.shift)) {
    next = withSelectedShiftPeriod(next, current.dateFrom);
  }

  return next;
}

/** Explicit calendar-day selection uses the OEM daily feed. */
export function liuGongDailyFilters(filters: DashboardFilters): DashboardFilters {
  return { ...filters, company: "LiuGong", shift: "All", timeFrom: "00:00", timeTo: "23:59", timePeriodMode: "custom", modelNumber: "All" };
}

export function previousLiuGongDay(filters: DashboardFilters): DashboardFilters {
  const date = new Date(Date.parse(filters.dateFrom + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  return { ...liuGongDailyFilters(filters), dateFrom: date, dateTo: date, modelNumber: filters.modelNumber };
}
