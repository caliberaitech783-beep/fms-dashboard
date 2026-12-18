import { useState } from "react";
import {
  Activity,
  Fuel,
  Gauge,
  Truck,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DashboardOverview, EicherLiveDashboardRow, VehiclePerformanceRow } from "../../types/dashboard";
import { formatDateTime, formatEfficiency, formatHours, formatLitres, formatNumber } from "../../utils/formatters";
import { KpiCard } from "../cards/KpiCard";
import "./management.css";
import { DataTable, type DataTableColumn } from "../ui/DataTable";
import { LoadingState } from "../ui/LoadingState";
import { Panel } from "../ui/Panel";
import { StatusBadge } from "../ui/StatusBadge";

import type { DashboardFilters } from "../../types/fleet";
import { previousLiuGongDay, liuGongDailyFilters } from "../../utils/filterState";
import { Button } from "../ui/Button";

interface ManagementDashboardProps {
  filters: DashboardFilters;
  onFiltersChange: (filters: DashboardFilters) => void;
  overview: DashboardOverview | null;
  loading: boolean;
}

const kpiIcons = [Truck, Activity, Fuel, Gauge, Gauge];


export function ManagementDashboard({ overview, loading, filters, onFiltersChange }: ManagementDashboardProps) {
  const [query, search] = useState("");
  if (!overview) {
    return <LoadingState />;
  }

  const daily = overview.liuGongDaily;
  const unit = daily ? "L/hr" : "km/L";
  const vehicleColumns: DataTableColumn<VehiclePerformanceRow>[] = [
    { header: "Vehicle", render: (row) => row.vehicle.vehicleNumber },
    { header: "Fuel", render: (row) => row.vehicle.company === "LiuGong" && row.latestRecord?.fuelConsumedLitres == null ? "—" : formatLitres(row.fuelConsumedLitres), align: "right" },
    { header: "Run", render: (row) => row.vehicle.company === "LiuGong" && row.latestRecord?.engineHours == null ? "—" : formatHours(row.runningHours), align: "right" },
    { header: "Distance (km)", render: (row) => row.hasDistance === false ? "—" : formatNumber(row.distanceKm, 1), align: "right" },
    { header: daily ? "Fuel rate" : "Efficiency", render: (row) => formatEfficiency(row.efficiency, row.vehicle.company === "LiuGong" || row.vehicle.assetCategory !== "Truck" ? "L/hr" : "km/L"), align: "right" },
  ];
  if (daily && filters.shift === "All") vehicleColumns.splice(3, 1);
  const idleColumns: DataTableColumn<VehiclePerformanceRow>[] = [
    ...vehicleColumns.slice(0, 3),
    { header: "Idle", render: (row) => row.vehicle.company === "LiuGong" && row.latestRecord?.idleHours == null ? "—" : formatHours(row.idleHours), align: "right" },
    { header: "Idling %", render: (row) => row.idlePercentage == null ? "—" : `${formatNumber(row.idlePercentage, 1)}%`, align: "right" },
    ...vehicleColumns.slice(3),
  ];

  const eicherLiveColumns: DataTableColumn<EicherLiveDashboardRow>[] = [
    { header: "Registration", render: (row) => row.registrationNumber, className: "min-w-36" },
    { header: "Chassis", render: (row) => row.chassisNumber, className: "min-w-44" },
    { header: "Status", render: (row) => <StatusBadge status={row.status} /> },
    { header: "Speed", render: (row) => metricText(row.speedKph, "km/h", 1), align: "right" },
    { header: "Odometer", render: (row) => metricText(row.odometerKm, "km", 1), align: "right" },
    { header: "Direction", render: (row) => metricText(row.vehicleDirection, "deg", 0), align: "right" },
    { header: "Location", render: (row) => row.currentLocation || coordinateText(row.latitude, row.longitude), className: "min-w-64" },
    { header: "Device", render: (row) => row.deviceId || "-", className: "min-w-36" },
    { header: "GPS Time", render: (row) => formatDateTime(row.gpsTimestamp), className: "min-w-36" },
    { header: "Last Update", render: (row) => formatDateTime(row.lastSuccessfulUpdate), className: "min-w-36" },
  ];
  const showEicherLiveLocations = Array.isArray(overview.eicherLiveLocations);
  const waiting = loading && overview.fleetIdlingPercentage == null && !overview.modelPerformance.length;
  const models = overview.modelPerformance.filter(row => row.efficiencyUnit === unit && row.efficiency != null);
  const notice = overview.periodNotice || (loading ? "Updating dashboard…" : "");
  const placeholder = <div className="chart-message">{waiting ? "Loading shift data…" : "No readings for this selection"}</div>;

  return (
    <>
    <div className="management-board" aria-busy={loading}>
      {notice && <p role="status" className="text-xs text-coal-600">{notice}</p>}
      {daily && !loading && !overview.hasDailyReadings && (
        filters.shift !== "All" || filters.timeFrom !== "00:00" || filters.timeTo !== "23:59"
          ? <Button onClick={() => onFiltersChange(liuGongDailyFilters(filters))}>Use daily totals</Button>
          : <Button onClick={() => onFiltersChange(previousLiuGongDay(filters))}>View previous day</Button>
      )}
      <div className="management-kpis grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {overview.kpis.map((metric, index) => {
          const Icon = kpiIcons[index] ?? Activity;
          return <KpiCard key={metric.label} metric={metric} icon={<Icon className="h-5 w-5" />} />;
        })}
      </div>

      {showEicherLiveLocations ? (
        <Panel className="management-locations" title="Eicher Live Location Data" subtitle="Latest VECV location records for the selected Eicher fleet">
          <DataTable
            columns={eicherLiveColumns}
            rows={overview.eicherLiveLocations ?? []}
            getRowKey={(row) => row.vehicleId}
          />
        </Panel>
      ) : <>

      <div className="management-charts grid grid-cols-1 gap-2 lg:grid-cols-2">
        <Panel title={daily ? "Fuel rate by model · L/hr" : "Truck Model Efficiency · km/L"} subtitle={daily ? "Fuel consumed per engine hour" : "Distance travelled per litre of fuel"}>
          {!models.length ? placeholder :
          <ResponsiveContainer width="100%" height="100%">
            <BarChart margin={{ top: 20, right: 12, left: 0, bottom: 0 }} data={models}>
              <CartesianGrid strokeDasharray="3 3" stroke="#d5def1" />
              <XAxis dataKey="name" fontSize={11} minTickGap={6} height={24} />
              <YAxis width={38} fontSize={11} />
              <Tooltip cursor={false} formatter={(value: number) => [formatNumber(value, 2) + " " + unit, daily ? "Fuel rate" : "Efficiency"]} />
              <Bar isAnimationActive={false} maxBarSize={44} dataKey="efficiency" name={unit} fill="#6840a7" radius={[4, 4, 0, 0]}>
                <LabelList dataKey="efficiency" position="top" fill="#23253e" fontSize={12} formatter={formatBarValue} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>}
        </Panel>
        <Panel title="Cumulative Idling %" subtitle={daily ? (filters.shift === "All" ? "Weighted by engine hours" : "Weighted by engine hours · Truck idling estimated") : "Weighted by engine hours · Scania uses adjusted idling"}>
          {overview.fleetIdlingPercentage == null ? placeholder :
          <ResponsiveContainer width="100%" height="100%">
            <BarChart margin={{ top: 22, right: 12, left: 0, bottom: 0 }} data={[{ name: "Selected fleet", idling: overview.fleetIdlingPercentage }]}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#d5def1" />
              <XAxis dataKey="name" fontSize={11} height={24} />
              <YAxis width={44} fontSize={11} domain={[0, 100]} unit="%" />
              <Tooltip cursor={false} formatter={(value: number) => [formatNumber(value, 1) + "%", "Idling"]} />
              <Bar isAnimationActive={false} maxBarSize={100} dataKey="idling" name="Idling %" fill="#ef5360" radius={[4, 4, 0, 0]}>
                <LabelList dataKey="idling" position="top" fill="#23253e" fontSize={13} formatter={(value: unknown) => formatNumber(Number(value), 1) + "%"} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>}
        </Panel>



      </div>

      <div className="management-ranks grid grid-cols-1 gap-2 lg:grid-cols-3">
        {[
          { title: daily ? "Highest fuel rates · L/hr" : "Top 10 FE Vehicles", rows: overview.highEfficiencyVehicles },
          { title: daily ? "Lowest remaining fuel rates · L/hr" : "Bottom 10 Low-efficiency Vehicles", rows: overview.lowEfficiencyVehicles },
          { title: "Top 10 Idle Vehicles", rows: overview.idleVehicles, columns: idleColumns },
        ].map(({ title, rows, columns }) => (
          <Panel key={title} title={title}>
            {rows.length ? <DataTable columns={columns ?? vehicleColumns} rows={rows} getRowKey={row => row.vehicle.id} /> : placeholder}
          </Panel>
        ))}
      </div>
      </>}

    </div>
    {overview.details && !overview.eicherLiveLocations && <section className="my-3 rounded-xl border border-coal-200 bg-white p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <strong>Fleet details · {overview.details.length}</strong>
        <input type="search" aria-label="Search fleet" className="rounded-lg border border-coal-200 p-2" placeholder="Vehicle, OEM, model, site…" value={query} onChange={e=>search(e.target.value)} />
      </div>
      <DataTable columns={[
        {header:"Vehicle",render:r=>r.vehicle.vehicleNumber},
        {header:"OEM",render:r=>r.vehicle.company},
        {header:"Model",render:r=>r.vehicle.modelNumber || "—"},
        {header:"Site",render:r=>r.vehicle.siteName || "—"},
        {header:"Distance (km)",render:r=>r.hasDistance ? formatNumber(r.distanceKm,2) : "—"},
        {header:"Fuel",render:r=>r.latestRecord?.fuelConsumedLitres == null ? "—" : formatLitres(r.fuelConsumedLitres)},
        {header:"Run",render:r=>r.latestRecord?.engineHours == null ? "—" : formatHours(r.runningHours)},
        {header:"Idling",render:r=>metricText(r.idlePercentage ?? null,"%",1)},
      ]} rows={overview.details.filter(({vehicle:v})=>[v.vehicleNumber,v.company,v.modelNumber,v.siteName].join(" ").toLowerCase().includes(query.trim().toLowerCase()))} getRowKey={r=>r.vehicle.id} />
    </section>}
    </>
  );
}

function coordinateText(latitude: number | null, longitude: number | null): string {
  if (latitude === null || longitude === null) return "-";
  return `${formatNumber(latitude, 6)}, ${formatNumber(longitude, 6)}`;
}

function metricText(value: number | null, unit: string, digits: number): string {
  return value === null ? "-" : `${formatNumber(value, digits)} ${unit}`;
}

function formatBarValue(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? formatNumber(value, 2) : "";
}
