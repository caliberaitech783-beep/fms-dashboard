import { useMemo, useState } from "react";
import {
  FileSpreadsheet,
  FileText,
  Upload,
  Settings2,
  TriangleAlert,
  ChartNoAxesCombined,
  ArrowLeft,
} from "lucide-react";
import {
  dates,
  key,
  reports,
  titles,
  stats,
  type Reading,
  type Machine,
} from "./model";
import { readPair } from "./import";
import { exportData } from "./export";
import "./analytics.css";

interface Props {
  fleet: Machine[];
  api: Reading[];
  initial?: Reading[];
  from: string;
  to: string;
  status: string;
  canExport: boolean;
  back?: () => void;
}
const fmt = (v: number | null) =>
  v == null ? "—" : v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const short = (s: string) => s.split(" -")[0].split("-")[0].trim();
const unique = (a: string[]) => Array.from(new Set(a)).sort();
export default function Analytics({
  fleet,
  api,
  initial = [],
  from,
  to,
  status,
  canExport,
  back,
}: Props) {
  const [portal, setPortal] = useState(initial);
  const [range, setRange] = useState([from, to]);
  const [site, setSite] = useState(""),
    [vin, setVin] = useState("");
  const [idx, setIdx] = useState(0),
    [price, setPrice] = useState(""),
    [idle, setIdle] = useState("15"),
    [rate, setRate] = useState("18");
  const [message, setMessage] = useState(""),
    [settings, setSettings] = useState(false);
  const [sort, setSort] = useState({ name: "", desc: false });
  const [source, setSource] = useState(initial.length ? "Portal" : "API");
  const isPortal = source === "Portal";
  const [start, end] = isPortal ? range : [from, to];
  const days = useMemo(() => dates(start, end), [start, end]);
  const machines = useMemo(
    () =>
      fleet.filter(
        (m) => (!site || m.site === site) && (!vin || m.vin === vin),
      ),
    [fleet, site, vin],
  );
  const data = isPortal ? portal : api;
  const invalid = !days.length || days.length > (isPortal ? 366 : 31);
  const {
    tables,
    all,
    total: t,
    count,
  } = useMemo(
    () =>
      reports(
        data,
        machines,
        invalid ? [] : days,
        price && +price > 0 ? +price : null,
        idle ? +idle : 15,
        rate ? +rate : 18,
      ),
    [data, machines, invalid, days, price, idle, rate],
  );
  const rows = tables[idx].slice();
  const columns = Object.keys(rows[0] || {});
  if (sort.name && columns.includes(sort.name))
    rows.sort((a, b) => {
      const x = a[sort.name],
        y = b[sort.name];
      if (x == null || y == null) return x == null ? 1 : -1;
      return (
        (sort.desc ? -1 : 1) *
        (typeof x === "number" && typeof y === "number"
          ? x - y
          : String(x).localeCompare(String(y), "en", { numeric: true }))
      );
    });
  const sourceName = isPortal ? "CNH Excel" : "CASE API";
  const countDays = days.length * machines.length;
  const note =
    sourceName +
    " | " +
    all.length +
    " of " +
    countDays +
    " machine-days with readings. Missing values excluded. " +
    (idx === 2
      ? "Diesel " +
        (price && +price > 0 ? "INR " + price + "/L" : "price unset") +
        ". Idle includes long idle."
      : idx === 10
        ? "Idle above " +
          (idle || 15) +
          "%, fuel above " +
          (rate || 18) +
          " L/h, meter variance over 1 h."
        : idx === 5
          ? "Ranked by overall L/h, lowest first. Compare similar workloads."
          : "Rates use corresponding hours. Working share includes travel.");
  const acceptFiles = async (files: File[]) => {
    try {
      if (files.some((f) => f.size > 5000000))
        throw Error("Use files smaller than 5 MB");
      const added = readPair(
        await Promise.all(
          files.map(async (f) => new Uint8Array(await f.arrayBuffer())),
        ),
      );
      const ids = new Set(fleet.map((m) => m.vin));
      const selected = added.filter((r) => ids.has(r.vin));
      if (!selected.length)
        throw Error("No matching VINs in the selected FMS fleet");
      const merged = new Map(portal.map((r) => [key(r), r]));
      selected.forEach((r) => merged.set(key(r), r));
      const combined = Array.from(merged.values()),
        d = unique(combined.map((r) => r.date));
      setPortal(combined);
      setRange([d[0], d[d.length - 1]]);
      setSource("Portal");
      setSite("");
      setVin("");
      setMessage(
        selected.length +
          " matched machine-days loaded. " +
          (added.length - selected.length) +
          " outside the selected fleet. Matching dates replaced in this view only.",
      );
    } catch (e) {
      setMessage(
        "Import failed. " +
          (e instanceof Error ? e.message : "Check both files."),
      );
    }
  };
  function save(kind: "PDF" | "Excel") {
    try {
      const bytes = exportData(kind, titles[idx], rows, start, end, note);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([new Uint8Array(bytes)], {
          type:
            kind === "PDF"
              ? "application/pdf"
              : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
      );
      a.download =
        "CASE-" +
        titles[idx].replace(/ /g, "-") +
        "-" +
        start +
        "-" +
        end +
        (kind === "PDF" ? ".pdf" : ".xlsx");
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch {
      setMessage("Unable to export. Check the selected period.");
    }
  }
  const lines = machines
    .map((m) => ({ m, t: stats(all.filter((r) => r.vin === m.vin)) }))
    .filter((x) => x.t.hours != null || x.t.fuel != null);
  const [chart, setChart] = useState("Hours");
  const value = (x: (typeof lines)[number]) =>
    chart === "Fuel"
      ? x.t.fuel
      : chart === "L/h"
        ? x.t.rate
        : chart === "Utilization"
          ? x.t.util
          : x.t.hours;
  const max = Math.max(1, ...lines.map((x) => value(x) ?? 0));
  const gaps = machines.filter((m) => !all.some((r) => r.vin === m.vin));
  const detailed = [4, 6, 7, 9].includes(idx);
  return (
    <div className="ca">
      <div className="ca-top">
        <div>
          {back ? (
            <button onClick={back}>
              <ArrowLeft size={14} /> OEM Reports
            </button>
          ) : (
            <b>CMLL FMS　 /　 OEM REPORTS　 /　 OFFLINE PREVIEW</b>
          )}
          <h1>CASE Analytics</h1>
          <p>
            {isPortal
              ? "Daily portal records · Local dates"
              : "Full calendar days · IST · Global shift times excluded"}
          </p>
        </div>
        <div className="ca-tools">
          <label className="ca-import">
            <Upload size={16} /> Import Excel pair
            <input
              type="file"
              accept=".xlsx"
              multiple
              aria-label="Import Utilization and Consumption together"
              onChange={(e) => {
                void acceptFiles(Array.from(e.target.files || []));
                e.target.value = "";
              }}
            />
          </label>
          <button
            aria-label="Report settings"
            onClick={() => setSettings(!settings)}
          >
            <Settings2 size={16} /> Settings
          </button>
        </div>
      </div>
      <div className="ca-filters">
        <label>
          Source
          <select value={source} onChange={(e) => setSource(e.target.value)}>
            {back && <option value="API">Automatic API</option>}
            <option disabled={!portal.length} value="Portal">
              CNH Excel
            </option>
          </select>
        </label>
        {["From", "Through"].map((name, i) => (
          <label key={name}>
            {name}
            <input
              type="date"
              disabled={!isPortal}
              value={i ? end : start}
              onChange={(e) =>
                setRange(i ? [start, e.target.value] : [e.target.value, end])
              }
            />
          </label>
        ))}
        <label>
          Site
          <select
            value={site}
            onChange={(e) => {
              setSite(e.target.value);
              setVin("");
            }}
          >
            <option value="">All selected sites</option>
            {unique(fleet.map((m) => m.site)).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Machine
          <select value={vin} onChange={(e) => setVin(e.target.value)}>
            <option value="">All machines</option>
            {fleet
              .filter((m) => !site || site === m.site)
              .map((m) => (
                <option value={m.vin} key={m.vin}>
                  {m.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      {settings && (
        <div className="ca-filters">
          {[
            ["Diesel INR/L", price, setPrice],
            ["Idle alert %", idle, setIdle],
            ["Fuel alert L/h", rate, setRate],
          ].map(([label, v, change]) => (
            <label key={String(label)}>
              {String(label)}
              <input
                type="number"
                step="any"
                min="0"
                placeholder="Enter rate"
                value={String(v)}
                onChange={(e) =>
                  (change as (v: string) => void)(
                    +e.target.value >= 0 ? e.target.value : "",
                  )
                }
              />
            </label>
          ))}
          <p>
            Editable review thresholds. Idle cost includes necessary idling.
          </p>
        </div>
      )}
      <p role="status">
        {isPortal
          ? "Select Utilization and Consumption together. Imports stay in this view until you leave."
          : status + " · Change dates in the FMS time filter."}{" "}
        {message}
      </p>
      {invalid ? (
        <p className="ca-alert">
          Select a valid period up to {isPortal ? 366 : 31} days.
        </p>
      ) : (
        <>
          <div className="ca-kpis">
            {[
              [
                "Reporting",
                count + " / " + machines.length,
                all.length + " of " + countDays + " machine-days",
              ],
              ["Total fuel", fmt(t.fuel), "litres"],
              ["Operating", fmt(t.hours), "hours"],
              [
                "Working share",
                fmt(t.util) + (t.util == null ? "" : "%"),
                fmt(t.work) + " working h",
              ],
              ["Overall L/h", fmt(t.rate), fmt(t.workRate) + " working L/h"],
              ["Idle fuel", fmt(t.lost), fmt(t.idleTotal) + " idle h"],
            ].map(([name, v, h]) => (
              <div key={name}>
                <span>{name}</span>
                <strong>{v}</strong>
                <small>{h}</small>
              </div>
            ))}
          </div>
          {gaps.length > 0 && (
            <div className="ca-alert">
              <TriangleAlert size={16} /> No readings in this selection for{" "}
              {gaps.map((m) => short(m.name)).join(", ")}.{" "}
              <button
                onClick={() => {
                  setIdx(10);
                  setSort({ name: "", desc: false });
                }}
              >
                Review gaps
              </button>
            </div>
          )}
          {lines.length > 0 && (
            <div className="ca-charts">
              <section>
                <div className="ca-between">
                  <h3>Machine comparison</h3>
                  <select
                    aria-label="Comparison metric"
                    value={chart}
                    onChange={(e) => setChart(e.target.value)}
                  >
                    {["Hours", "Fuel", "L/h", "Utilization"].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </div>
                {lines.map((x) => (
                  <div className="ca-bar" key={x.m.vin}>
                    <span>{short(x.m.name)}</span>
                    <div>
                      <i style={{ width: (100 * (value(x) ?? 0)) / max + "%" }}>
                        {chart === "Hours" && x.t.util != null && (
                          <em style={{ width: x.t.util + "%" }} />
                        )}
                      </i>
                    </div>
                    <b>{fmt(value(x))}</b>
                  </div>
                ))}
                <p>
                  {chart === "Hours"
                    ? "Teal shows working hours within total operating hours."
                    : chart === "Fuel"
                      ? "Total litres consumed"
                      : chart === "Utilization"
                        ? "Working share of operating hours (%)"
                        : "Litres per operating hour"}
                </p>
              </section>
              <section>
                <div className="ca-between">
                  <h3>Daily fuel</h3>
                  <small>Litres · reported machines</small>
                </div>
                <Daily rows={all} days={days} />
              </section>
            </div>
          )}
          <div className="ca-grid">
            <nav aria-label="CASE reports">
              <b>12 REPORTS</b>
              {titles.map((name, i) => (
                <button
                  key={i}
                  aria-pressed={idx === i}
                  onClick={() => {
                    setIdx(i);
                    setSort({ name: "", desc: false });
                  }}
                >
                  <span>{String(i + 1).padStart(2, "0")}</span>
                  {name}
                </button>
              ))}
            </nav>
            <section>
              <div className="ca-between">
                <h2>
                  <ChartNoAxesCombined size={20} />
                  {titles[idx]}
                </h2>
                {canExport && (
                  <div className="ca-tools">
                    <button
                      disabled={!rows.length || (!isPortal && detailed)}
                      onClick={() => save("PDF")}
                    >
                      <FileText size={16} /> PDF
                    </button>
                    <button
                      disabled={!rows.length || (!isPortal && detailed)}
                      onClick={() => save("Excel")}
                    >
                      <FileSpreadsheet size={16} /> Excel
                    </button>
                  </div>
                )}
              </div>
              <p>{note}</p>
              {!isPortal && (
                <p>
                  Import the Excel pair for workload, separate idle fuel,
                  travel, meters and GPS.
                </p>
              )}
              {idx === 2 && (
                <p>Enter diesel price in Settings to calculate idle cost.</p>
              )}
              {!isPortal && detailed ? (
                <p className="ca-alert">
                  This report needs the portal Excel pair.
                </p>
              ) : !rows.length ? (
                <p>
                  {idx === 10 && all.length
                    ? "No exceptions at these thresholds."
                    : "No records in this selection."}
                </p>
              ) : (
                <div className="ca-table">
                  <table>
                    <thead>
                      <tr>
                        {columns.map((c) => (
                          <th key={c}>
                            <button
                              onClick={() =>
                                setSort({
                                  name: c,
                                  desc: c === sort.name && !sort.desc,
                                })
                              }
                            >
                              {c}
                              {sort.name === c ? (sort.desc ? " ↓" : " ↑") : ""}
                            </button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => (
                        <tr key={i}>
                          {columns.map((c) => (
                            <td key={c}>
                              {typeof r[c] === "number"
                                ? fmt(r[c] as number)
                                : (r[c] ?? "—")}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p>
                {rows.length} rows · Missing values shown as — · Select a column
                to sort
              </p>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
function Daily({ rows, days }: { rows: Reading[]; days: string[] }) {
  const bars = days.map((d) => ({
    d,
    v: stats(rows.filter((r) => r.date === d)).fuel,
  }));
  const max = Math.max(1, ...bars.map((x) => x.v ?? 0));
  return (
    <div className="ca-daily">
      {bars.map(({ v, d }) => (
        <div key={d} title={d + " • " + fmt(v) + " L"}>
          <small>{fmt(v)}</small>
          <i style={{ height: (100 * (v ?? 0)) / max }} />
          <small>{d.slice(5)}</small>
        </div>
      ))}
    </div>
  );
}
