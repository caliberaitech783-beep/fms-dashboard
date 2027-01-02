import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Truck, Pickaxe, Zap, Forklift, Settings2, RefreshCw, RotateCcw, SlidersHorizontal } from "lucide-react";
import type { DashboardFilters } from "../../types/fleet";
import type { FilterOptions } from "../../hooks/useFleetFilters";
import "./categories.css";
import { SHIFT_OPTIONS } from "../../constants/shifts";
import { Button } from "../ui/Button";
import { TimePeriodPicker } from "./TimePeriodPicker";
import { applyFleetTimePeriod } from "../../utils/filterState";

const regionOptions = ["WCL", "NCL"].map((value) => ({ value, label: value }));

interface GlobalFiltersProps {
  viewReports?: () => void;
  title: string;
  filters: DashboardFilters;
  options: FilterOptions;
  setFilter: <K extends keyof DashboardFilters>(key: K, value: DashboardFilters[K]) => void;
  setFilters: Dispatch<SetStateAction<DashboardFilters>>;
  resetFilters: () => void;
  onRefresh: () => void;
  refreshing?: boolean;
}

export function GlobalFilters({
  title, viewReports,
  filters,
  options,
  setFilter,
  setFilters,
  resetFilters,
  onRefresh,
  refreshing,
}: GlobalFiltersProps) {
  const loaders = filters.fleetGroup === "Payloaders";
  const [open, setOpen] = useState(true);
  return (
    <>
    <section className="category-picker" aria-label="Equipment category">
      <div className="category-tabs">
        {([
          ["Trucks", "Diesel fleet", Truck], ["Excavators", "Digging equipment", Pickaxe],
          ["EV", "Trucks & payloaders", Zap], ["Payloaders", "Diesel loaders", Forklift],
          ["Other equipment", "Graders & dozers", Settings2],
        ] as const).map(([name, sub, Icon]) =>
          <button key={name} aria-pressed={filters.fleetGroup === name} onClick={() => setFilter("fleetGroup", name)}>
            <Icon size={23} /><span>{name}<small>{sub}</small></span>
          </button>)}
      </div>
      <div className="category-oems">
        {filters.fleetGroup === "EV" && <>
          EV type
          {(["All", "Truck", "HEMM"] as const).map((type,i) =>
            <button key={type} aria-pressed={filters.assetCategory === type} onClick={() => setFilter("assetCategory", type)}>
              {["All EVs","EV Trucks","EV Payloaders"][i]}
            </button>)}
        </>}
        OEM
        {[...(filters.fleetGroup === "EV" || loaders ? [] : ["All"]), ...options.companies].map(make =>
          <button key={make} aria-pressed={filters.company === make} onClick={() => setFilter("company", make as DashboardFilters["company"])}>
            {make === "All" ? "All OEMs" : make === "Case" ? "CASE" : make}
          </button>)}
        <button style={{marginLeft:"auto"}} aria-pressed={filters.fleetGroup === "All"} onClick={() => setFilter("fleetGroup","All")}>All fleet</button>
        {viewReports && <button onClick={viewReports}>View reports →</button>}
      </div>
    </section>
    <aside aria-label="Fleet filters" className="filter-panel brand-band rounded-lg p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" aria-label={open ? "Collapse filters" : "Open filters"} aria-expanded={open}
          onClick={() => setOpen(!open)} className="flex items-center gap-3 text-left">
          <SlidersHorizontal className="h-9 w-9 rounded-lg bg-white p-2 text-ore-700" />
          <span>
            <span className="block text-xs font-bold uppercase tracking-widest">Mining operations</span>
            <span className="filter-title block text-xl font-bold">{title}</span>
          </span>
        </button>
        {open && (
          <div className="flex gap-2">
            <Button disabled={refreshing} icon={<RefreshCw className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} />} onClick={onRefresh}>{refreshing ? "Updating…" : "Refresh"}</Button>
            <Button icon={<RotateCcw className="h-4 w-4" />} onClick={resetFilters}>Reset</Button>
          </div>
        )}
      </div>
      {open && (
        <div className="fleet-fields mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-8">
          <TimePeriodPicker dailyOnly={loaders}
            dateFrom={filters.dateFrom}
            dateTo={filters.dateTo}
            timeFrom={filters.timeFrom}
            timeTo={filters.timeTo}
            onApply={(period) => {
              setFilters((current) => applyFleetTimePeriod(current, period));
            }}
          />
          <FilterSelect label="Shift" value={filters.shift} options={loaders ? [{value:"All",label:"Daily totals"}] : [{ value: "All", label: "All Shifts" }, ...SHIFT_OPTIONS.map((shift) => ({ value: shift.value, label: shift.label }))]} onChange={(value) => setFilter("shift", value as DashboardFilters["shift"])} />
          <FilterSelect label="Region" value={filters.region ?? (loaders ? "All" : "WCL")} options={loaders ? [{value:"All",label:"All regions"},...regionOptions] : regionOptions} onChange={(value) => setFilter("region", value === "All" ? undefined : value as DashboardFilters["region"])} />
          <FilterSelect label="Site" value={filters.siteId} options={[{ value: "All", label: "All sites" }, ...options.sites.filter((site) => (loaders && !filters.region) || site.group === (filters.region ?? "WCL")).map(({ value, label }) => ({ value, label }))]} onChange={(value) => setFilter("siteId", value)} />
          <FilterSelect label="Model" value={filters.modelNumber} options={withAll(options.models)} onChange={(value) => setFilter("modelNumber", value)} />
          <FilterSelect label="Types of work" value={filters.contractType} options={withAll(options.contracts, "All Work Types")} onChange={(value) => setFilter("contractType", value as DashboardFilters["contractType"])} />
        </div>
      )}
    </aside>
    </>
  );
}

interface FilterSelectProps {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
}

type FilterOption = { value: string; label: string; group?: string };

function FilterSelect({ label, value, options, onChange }: FilterSelectProps) {
  const ungroupedOptions = options.filter((option) => !option.group);
  const groupedOptions = options.reduce<Record<string, typeof options>>((groups, option) => {
    if (!option.group) {
      return groups;
    }

    return {
      ...groups,
      [option.group]: [...(groups[option.group] ?? []), option],
    };
  }, {});

  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-coal-500">{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 w-full rounded-md border border-coal-200 bg-white px-3 text-sm text-coal-800 outline-none transition focus:border-ore-600 focus:ring-2 focus:ring-ore-100"
      >
        {ungroupedOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        {Object.entries(groupedOptions).map(([group, grouped]) => (
          <optgroup key={group} label={group}>
            {grouped.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

function withAll(values: string[], allLabel = "All"): { value: string; label: string }[] {
  return [{ value: "All", label: allLabel }, ...values.map((value) => ({ value, label: value }))];
}
