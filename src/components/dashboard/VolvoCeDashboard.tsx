import { useState } from "react";
import type { DashboardFilters } from "../../types/fleet";
import type { CeFleet } from "../../services/volvoCeService";
import { formatDateTime, formatNumber } from "../../utils/formatters";
import { DataTable, type DataTableColumn } from "../ui/DataTable";
import { Panel } from "../ui/Panel";
import "./management.css";

type Row = CeFleet["rows"][number];
const metric = (n: number | null) => n == null ? "—" : formatNumber(n, 1);
function engine(row: Row) {
  if (row.running == null || !row.engineAt) return "Unknown";
  if (!(Date.now() - Date.parse(row.engineAt) < 30 * 60000)) return "Stale";
  return row.running ? "Running" : "Off";
}
const columns: DataTableColumn<Row>[] = [
  { header: "Equipment", render: row => <><strong>{row.equipment}</strong>{row.equipment !== row.pin && <div className="text-xs text-coal-500">{row.pin}</div>}</> },
  { header: "Model", render: row => row.model },
  { header: "Site", render: row => row.location },
  { header: "Engine", render: engine },
  { header: "Fuel level", align: "right", render: row => row.level == null ? "—" : metric(row.level) + "%" },
  { header: "Operating (h)", align: "right", render: row => metric(row.hours) },
  { header: "Idle (h)", align: "right", render: row => metric(row.idle) },
  { header: "Fuel used (L)", align: "right", render: row => metric(row.litres) },
  { header: "Last reading", render: row => formatDateTime(row.lastReading) },
];

export default function VolvoCeDashboard({ fleet, filters }: { fleet: CeFleet; filters: DashboardFilters }) {
  const [all, setAll] = useState(false);
  const rows = all ? fleet.rows : fleet.rows.filter(row =>
    (!filters.region || filters.region === row.site?.location) &&
    (filters.siteId === "All" || filters.siteId === row.site?.id) &&
    (filters.contractType === "All" || filters.contractType === row.site?.contractType) &&
    (filters.modelNumber === "All" || filters.modelNumber === row.model));
  const delayed = Date.now() - Date.parse(fleet.syncedAt) > 30 * 60000;
  return <div className="management-board">
    <Panel title="Volvo CE · Excavators"
      subtitle={"Last sync " + formatDateTime(fleet.syncedAt) + " · Every 15 minutes" + (delayed ? " · Sync delayed" : "")}
      actions={<button className="rounded border border-coal-200 px-3 py-2 text-sm font-semibold text-ore-700" aria-pressed={all} onClick={() => setAll(!all)}>
        {all ? "Use dashboard filters" : "Show all connected (" + fleet.rows.length + ")"}
      </button>}>
      <p className="mb-3 text-sm text-coal-600">{all ? "All connected sites and models" : "Selected fleet"} · {rows.length} of {fleet.rows.length} machines. Operating hours, idle hours and fuel used are lifetime totals. Date and shift filters do not apply.</p>
      {rows.length ? <DataTable rows={rows} columns={columns} getRowKey={row => row.pin} /> :
        <p className="py-5 text-center">No excavators match these filters. Select Show all connected to see the full Volvo CE fleet.</p>}
    </Panel>
  </div>;
}
