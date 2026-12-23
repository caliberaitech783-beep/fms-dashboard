export interface Machine {
  vin: string;
  name: string;
  site: string;
}
// Scope only CASE Analytics. The live fleet and legacy CASE report stay independent.
const connectedDoors = ["G22", "G23", "G26", "G32", "G33"];
export function analyticsFleet(machines: Machine[]): Machine[] {
  const byDoor = new Map<string, Machine>();
  const seen = new Set<string>();
  for (const m of machines) {
    const name = m.name.trim().toUpperCase().match(/^G\d+(?=$|[\s-])/)?.[0];
    const vin = m.vin.trim().toUpperCase();
    if (!name || !connectedDoors.includes(name) || !vin || seen.has(vin) || byDoor.has(name)) continue;
    byDoor.set(name, { ...m, vin, name });
    seen.add(vin);
  }
  return connectedDoors.flatMap(name => byDoor.get(name) ?? []);
}

export type Value = number | null;
export interface Reading {
  vin: string;
  date: string;
  source: "Portal" | "API";
  fuel: Value;
  hours: Value;
  work: Value;
  idle: Value;
  long?: Value;
  workFuel?: Value;
  idleFuel?: Value;
  longFuel?: Value;
  regular?: Value;
  high?: Value;
  light?: Value;
  travel?: Value;
  regularFuel?: Value;
  highFuel?: Value;
  lightFuel?: Value;
  travelFuel?: Value;
  start?: Value;
  end?: Value;
  gps1?: string;
  gps2?: string;
  issue?: string;
}
export type Row = Record<string, string | Value>;
export const titles = [
  "Daily equipment performance",
  "Fuel consumption",
  "Idle losses",
  "Equipment utilization",
  "Workload analysis",
  "Efficiency ranking",
  "Hour meter reconciliation",
  "Travel analysis",
  "Site performance",
  "GPS locations",
  "Exceptions",
  "Monthly management MIS",
];
export const key = (r: Reading) => r.vin + "|" + r.date;
export function dates(from: string, to: string) {
  const days: string[] = [];
  for (
    let t = Date.parse(from);
    t <= Date.parse(to) && days.length < 367;
    t += 86400000
  )
    days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}
export const round = (n: number) => Math.round(n * 100) / 100;
export const ratio = (a: Value, b: Value, f = 1) =>
  a != null && b != null && b > 0 ? round((a * f) / b) : null;
export function sum(rows: Reading[], k: keyof Reading) {
  if (!rows.length || rows.some((r) => typeof r[k] !== "number")) return null;
  return round(rows.reduce((s, r) => s + Number(r[k]), 0));
}
export const plus = (a: Value, b: Value) =>
  a == null || b == null ? null : round(a + b);
export function stats(rs: Reading[]) {
  const s = (k: keyof Reading) => sum(rs, k);
  const fuel = s("fuel"),
    hours = s("hours"),
    work = s("work"),
    idle = s("idle"),
    long = s("long"),
    workFuel = s("workFuel");
  // The API reports combined idle. The portal separates ON/Idle from long idle.
  const idleTotal =
    rs.every((r) => r.idle != null && (r.source === "API" || r.long != null)) &&
    rs.length
      ? round(rs.reduce((n, r) => n + Number(r.idle) + Number(r.long ?? 0), 0))
      : null;
  const lost = plus(s("idleFuel"), s("longFuel"));
  return {
    fuel,
    hours,
    work,
    idle,
    long,
    workFuel,
    idleTotal,
    lost,
    rate: ratio(fuel, hours),
    workRate: ratio(workFuel, work),
    util: ratio(work, hours, 100),
    idleShare: ratio(idleTotal, hours, 100),
    s,
  };
}
export function reports(
  input: Reading[],
  fleet: Machine[],
  days: string[],
  price: Value,
  idleLimit: number,
  rateLimit: number,
) {
  const lookup = new Map(input.map((r) => [key(r), r]));
  const valid = (r: Reading) =>
    r.hours != null || r.fuel != null || r.work != null || r.idle != null;
  const all: Reading[] = [],
    tables: Row[][] = titles.map(() => []);
  const named = new Map(fleet.map((m) => [m.vin, m]));
  const summary = (rs: Reading[]) => {
    const t = stats(rs);
    return {
      "Operating h": t.hours,
      "Working h": t.work,
      "Idle h": t.idleTotal,
      "Fuel L": t.fuel,
      "L/h": t.rate,
      "Utilization %": t.util,
    };
  };
  for (const m of fleet) {
    const rs: Reading[] = [];
    for (const date of days) {
      const r = lookup.get(m.vin + "|" + date);
      const id = { Machine: m.name, Site: m.site, Date: date };
      const flag = (Issue: string) =>
        tables[10].push({ ...id, VIN: m.vin, Issue });
      if (!r || !valid(r)) {
        flag(r?.issue || "No readings");
        continue;
      }
      rs.push(r);
      all.push(r);
      const t = stats([r]);
      tables[0].push({ ...id, ...summary([r]), Source: r.source });
      if (r.issue) flag(r.issue);
      if (r.fuel == null || r.hours == null || r.work == null || r.idle == null)
        flag("Incomplete metrics");
      if (t.idleShare != null && t.idleShare > idleLimit)
        flag("Idle " + t.idleShare + "% exceeds " + idleLimit + "%");
      if (t.rate != null && t.rate > rateLimit)
        flag(t.rate + " L/h exceeds " + rateLimit + " L/h");
      if (r.source === "Portal") {
        const delta =
          r.end != null && r.start != null ? round(r.end - r.start) : null;
        const diff =
          delta != null && r.hours != null ? round(delta - r.hours) : null;
        const check =
          diff == null
            ? "Incomplete meter data"
            : Math.abs(diff) > 1 || Number(delta) < 0
              ? "Check meter"
              : "OK";
        tables[6].push({
          ...id,
          "Open h": r.start ?? null,
          "Close h": r.end ?? null,
          "Delta h": delta,
          "Operating h": r.hours,
          "Variance h": diff,
          Check: check,
        });
        if (check !== "OK") flag(check);
        tables[9].push({
          ...id,
          VIN: m.vin,
          "Start coordinates": r.gps1 || null,
          "End coordinates": r.gps2 || null,
        });
      }
    }
    if (!rs.length) continue;
    const t = stats(rs),
      s = t.s,
      id = { Machine: m.name, Site: m.site, Days: rs.length };
    tables[1].push({
      ...id,
      "Total L": t.fuel,
      "Overall L/h": t.rate,
      "Working L": t.workFuel,
      "Working L/h": t.workRate,
      "ON/Idle L": s("idleFuel"),
      "Long idle L": s("longFuel"),
      "Travel L": s("travelFuel"),
    });
    tables[2].push({
      ...id,
      "Idle incl. long h": t.idleTotal,
      "Long idle h": t.long,
      "Idle %": t.idleShare,
      "Idle incl. long L": t.lost,
      "Idle cost INR":
        price != null && t.lost != null ? round(price * t.lost) : null,
    });
    tables[3].push({
      ...id,
      "Operating h": t.hours,
      "Working h": t.work,
      "Idle h": t.idleTotal,
      "Working %": t.util,
      "Idle %": t.idleShare,
    });
    for (const [mode, h, l] of [
      ["Work", "regular", "regularFuel"],
      ["High", "high", "highFuel"],
      ["Light", "light", "lightFuel"],
      ["Travel", "travel", "travelFuel"],
    ] as const) {
      tables[4].push({
        ...id,
        Mode: mode,
        Hours: s(h),
        Litres: s(l),
        "L/h": ratio(s(l), s(h)),
        "Share of working %": ratio(s(h), t.work, 100),
      });
    }
    tables[5].push({
      Rank: null,
      ...id,
      "Overall L/h": t.rate,
      "Working L/h": t.workRate,
      "Utilization %": t.util,
      "High load h": s("high"),
    });
    tables[7].push({
      ...id,
      "Travel h": s("travel"),
      "Travel L": s("travelFuel"),
      "Travel L/h": ratio(s("travelFuel"), s("travel")),
      "Travel % of working": ratio(s("travel"), t.work, 100),
    });
  }
  tables[5]
    .sort(
      (a, b) =>
        Number(a["Overall L/h"] ?? Infinity) -
        Number(b["Overall L/h"] ?? Infinity),
    )
    .forEach((row, i) => {
      if (row["Overall L/h"] != null) row.Rank = i + 1;
    });
  for (const site of new Set(fleet.map((m) => m.site))) {
    const rs = all.filter((r) => named.get(r.vin)?.site === site);
    tables[8].push({
      Site: site,
      "Reporting machines": new Set(rs.map((r) => r.vin)).size,
      "Machine-days": rs.length,
      ...summary(rs),
    });
  }
  for (const month of new Set(days.map((d) => d.slice(0, 7)))) {
    for (const m of fleet) {
      const rs = all.filter((r) => r.vin === m.vin && r.date.startsWith(month));
      tables[11].push({
        Month: month,
        Machine: m.name,
        Site: m.site,
        Days: rs.length,
        ...summary(rs),
        "Idle fuel L": stats(rs).lost,
      });
    }
  }
  return {
    tables,
    all,
    total: stats(all),
    count: new Set(all.map((r) => r.vin)).size,
  };
}
