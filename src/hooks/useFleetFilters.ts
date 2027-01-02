import { useCallback, useEffect, useMemo, useState } from "react";
import type { DashboardFilters, Site, Vehicle } from "../types/fleet";

import { getPortalData } from "../services/dataAccess";
import { applyFleetFilterChange } from "../utils/filterState";
import { DASHBOARD_SITES } from "../constants/sites";
import { uniqueSorted, vehicleGroup, isLiveOemSource } from "../utils/filters";

import { currentShiftPeriod } from "../utils/shiftResolver";

const defaultFilters: DashboardFilters = {
  dateFrom: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()),
  dateTo: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()),
  timeFrom: "00:00",
  timeTo: "23:59",
  timePeriodMode: "schedule",
  shift: "A",
  siteId: "site-wcl-sasti-ocm",
  region: "WCL",
  contractType: "All",
  fleetGroup: "Trucks",
  assetCategory: "Truck",
  assetType: "All",
  company: "Volvo",
  modelNumber: "All",
  vehicleNumber: "",
  status: "All",
  lead: "All",
};

export interface FilterOptions {
  sites: { value: string; label: string; group?: string }[];
  contracts: string[];
  categories: string[];
  assetTypes: string[];
  companies: string[];
  models: string[];
  statuses: string[];
}

const makes = {
  Trucks: ["Volvo", "Scania", "LiuGong", "Eicher"],
  Excavators: ["Volvo", "LiuGong"],
  EV: ["LiuGong"],
  Payloaders: ["LiuGong"],
  "Other equipment": ["Case"],
  All: ["Volvo", "Scania", "LiuGong", "Eicher", "Case"],
};

function initialFilters(management: boolean): DashboardFilters {
  if (!management) return defaultFilters;
  return { ...defaultFilters, ...currentShiftPeriod(defaultFilters.siteId) };
}

export function useFleetFilters(management: boolean) {
  const [filters, setFilters] = useState<DashboardFilters>(() => initialFilters(management));
  const sites: Site[] = DASHBOARD_SITES;
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);

  useEffect(() => {
    let mounted = true;

    getPortalData().then((data) => {
      if (!mounted) {
        return;
      }

      setVehicles(data.vehicles);
    }).catch(() => { /* Site options remain available even if OEM data is unavailable. */ });

    return () => {
      mounted = false;
    };
  }, []);

  const options = useMemo<FilterOptions>(() => {
    const siteVehicles = vehicles.filter((vehicle) => (
      isLiveOemSource(vehicle.source) && (filters.fleetGroup === "All" || vehicleGroup(vehicle) === filters.fleetGroup) &&
      (filters.siteId === "All" || vehicle.siteId === filters.siteId) && (!filters.region || Boolean(vehicle.siteId?.toLowerCase().includes(`-${filters.region.toLowerCase()}-`)))
    ));
    const contractVehicles = siteVehicles.filter((vehicle) => (
      filters.contractType === "All" || vehicle.contractType === filters.contractType
    ));
    const categoryVehicles = contractVehicles.filter((vehicle) => (
      filters.assetCategory === "All" || vehicle.assetCategory === filters.assetCategory
    ));
    const typeVehicles = categoryVehicles.filter((vehicle) => (
      filters.assetType === "All" || vehicle.assetType === filters.assetType
    ));
    const companyVehicles = typeVehicles.filter((vehicle) => (
      filters.company === "All" || vehicle.company === filters.company
    ));

    const availableCompanies = makes[filters.fleetGroup ?? "All"];
    return {
      sites: sites.map((site) => ({ value: site.id, label: site.name, group: site.location })),
      contracts: uniqueSorted(sites.map((site) => site.contractType)),
      categories: ["Truck", "HEMM"],
      assetTypes: uniqueSorted(categoryVehicles.map((vehicle) => vehicle.assetType)),
      companies: filters.fleetGroup === "Payloaders" ? makes.Payloaders : [...new Set([...availableCompanies, ...typeVehicles.map(v => v.company)])],
      models: uniqueSorted(companyVehicles.map((vehicle) => vehicle.modelNumber)),
      statuses: uniqueSorted(companyVehicles.map((vehicle) => vehicle.status)),
    };
  }, [
    filters.fleetGroup,
    filters.assetCategory,
    filters.assetType,
    filters.company,
    filters.contractType,
    filters.siteId,
    filters.region,
    sites,
    vehicles,
  ]);

  const setFilter = useCallback(
    <K extends keyof DashboardFilters>(key: K, value: DashboardFilters[K]) => {
      setFilters((current) => applyFleetFilterChange(current, key, value));
    },
    [],
  );

  const resetFilters = useCallback(() => setFilters(initialFilters(management)), [management]);

  return useMemo(
    () => ({ filters, setFilter, setFilters, resetFilters, options }),
    [filters, options, resetFilters, setFilter],
  );
}
