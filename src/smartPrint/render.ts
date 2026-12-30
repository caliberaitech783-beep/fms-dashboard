import {
  CELL_PADDING_MM, PAGE_MARGIN_MM, numericColumns, pageSize, planPrint, sectionKey,
  type Orientation, type PrintJob, type PrintOptions, type PrintRow, type PrintTable, type TablePart,
} from "./model.ts";

const FOOTER_MM = 8;
/** Room for rounding differences between the screen and the printer. */
const SLACK_MM = 1.5;

export interface RenderResult { pages: number; orientation: Orientation; splitTables: number }

const css = (width: number, height: number, ink: boolean) => `
@page { size: ${width}mm ${height}mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font: 9pt/1.3 Arial, Helvetica, sans-serif; color: #1b1d2e; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.page { position: relative; width: ${width}mm; min-height: ${height - 0.3}mm; padding: ${PAGE_MARGIN_MM}mm ${PAGE_MARGIN_MM}mm ${PAGE_MARGIN_MM + FOOTER_MM}mm; background: white; break-after: page; }
.page:last-child { break-after: auto; }
.foot { position: absolute; left: ${PAGE_MARGIN_MM}mm; right: ${PAGE_MARGIN_MM}mm; bottom: ${PAGE_MARGIN_MM - 2}mm; display: flex; justify-content: space-between; border-top: .2mm solid #b9bdd0; padding-top: 1.2mm; font-size: 7.5pt; color: #555a73; }
.block { display: flow-root; }
.top { display: flex; justify-content: space-between; align-items: flex-start; gap: 6mm; padding-bottom: 2.5mm; border-bottom: .6mm solid ${ink ? "#000" : "#542f91"}; }
.top h1 { margin: 0 0 1mm; font-size: 15pt; line-height: 1.2; color: ${ink ? "#000" : "#542f91"}; }
.top p { margin: 0; font-size: 8.5pt; color: #41465e; }
.top img { height: 10mm; max-width: 38mm; object-fit: contain; ${ink ? "filter: grayscale(1);" : ""} }
.notice { margin: 2mm 0 0; padding: 1.5mm 2mm; border-left: .8mm solid #c58a17; font-size: 8pt; }
.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(32mm, 1fr)); gap: 2mm; padding-top: 3mm; }
.kpis > div { border: .2mm solid #c3c7da; border-radius: 1mm; padding: 1.8mm 2.2mm; }
.kpis span, .kpis small { display: block; font-size: 7pt; color: #555a73; }
.kpis strong { display: block; font-size: 13pt; line-height: 1.3; }
.charts { display: flex; gap: 4mm; padding-top: 3mm; }
.charts figure { flex: 1 1 0; min-width: 0; margin: 0; border: .2mm solid #c3c7da; border-radius: 1mm; padding: 2mm; }
.charts figcaption { font-weight: bold; font-size: 9pt; margin-bottom: 1mm; }
.charts svg { display: block; width: 100%; height: auto; max-height: 55mm; ${ink ? "filter: grayscale(1);" : ""} }
.heading { padding: 4mm 0 1.5mm; font-size: 10.5pt; font-weight: bold; }
.heading small { font-weight: normal; color: #555a73; font-size: 8pt; }
.foot-note { padding-top: 1.5mm; font-size: 7.5pt; color: #555a73; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { padding: .9mm ${CELL_PADDING_MM / 2 - 0.1}mm; border: .2mm solid ${ink ? "#777" : "#c3c7da"}; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th { background: ${ink ? "#fff" : "#542f91"}; color: ${ink ? "#000" : "#fff"}; vertical-align: bottom; line-height: 1.2; ${ink ? "border-bottom: .6mm solid #000;" : ""} }
.num { text-align: right; font-variant-numeric: tabular-nums; }
.even td { background: ${ink ? "#fff" : "#f5f4fb"}; }
.group td { background: ${ink ? "#fff" : "#e6e0f3"}; font-weight: bold; }
.total td { background: ${ink ? "#fff" : "#efeaf8"}; font-weight: bold; border-bottom: .5mm solid ${ink ? "#000" : "#542f91"}; }
td.bad { ${ink ? "font-weight: bold; text-decoration: underline;" : "background: #d92d3a !important; color: white; font-weight: bold;"} }
td.warn { ${ink ? "font-weight: bold;" : "background: #f8ccd3 !important;"} }
.none { padding: 8mm 0; text-align: center; color: #555a73; }
@media screen { html { background: #d9dbe6; } body { padding: 12px; width: calc(${width}mm + 24px); margin: 0 auto; } .page { margin-bottom: 12px; box-shadow: 0 2px 10px #0003; } }
`;

type Item =
  | { type: "block"; node: HTMLElement; height: number; keepWithNext?: boolean }
  | { type: "table"; build: () => { table: HTMLTableElement; body: HTMLElement }; head: number; rows: { node: HTMLElement; height: number; kind: PrintRow["kind"] }[] };

/** Lay a job out as real pages in the preview document, so that what is shown is what the printer gets. */
export async function renderPrint(doc: Document, job: PrintJob, options: PrintOptions, logoUrl: string, isCurrent = () => true): Promise<RenderResult | null> {
  const header = await buildHeader(doc, job, logoUrl);
  // A newer choice may have started while the logo loaded. Everything below runs in one go.
  if (!isCurrent()) return null;
  const plan = planPrint(job.tables, options);
  const size = pageSize(options.paper, plan.orientation);
  doc.head.replaceChildren(el(doc, "style", "", css(size.width, size.height, options.inkSaver)), el(doc, "title", "", job.title));
  doc.documentElement.lang = "en";
  doc.body.replaceChildren();
  doc.body.style.removeProperty("zoom");

  const staging = el(doc, "div", "page");
  doc.body.append(staging);
  const pxPerMm = staging.getBoundingClientRect().width / size.width;
  const capacity = (size.height - PAGE_MARGIN_MM * 2 - FOOTER_MM - SLACK_MM) * pxPerMm;
  const height = (node: Element) => node.getBoundingClientRect().height;

  const staged: { node: HTMLElement; keepWithNext?: boolean }[] = [{ node: header }];
  if (job.kpis.length && !options.excluded.has(sectionKey("kpis"))) staged.push({ node: buildKpis(doc, job) });
  if (job.charts.length && !options.excluded.has(sectionKey("charts"))) {
    // Wide charts get the full page width, because two side by side would make their labels too small to read.
    const perRow = job.charts.some(chart => chart.width / chart.height > 2.2) ? 1 : 2;
    for (let i = 0; i < job.charts.length; i += perRow) staged.push({ node: buildCharts(doc, job.charts.slice(i, i + perRow), perRow) });
  }
  const items: Item[] = staged.map(({ node }) => { staging.append(node); return { type: "block", node, height: height(node) }; });

  /** Measure one table (or one part of a split table) at a text size. */
  const measureTable = (table: PrintTable, part: TablePart, fontPt: number): Extract<Item, { type: "table" }> => {
    const build = () => buildTable(doc, table, part, fontPt);
    const { table: node, body } = build();
    const rows = buildRows(doc, table, part);
    body.append(...rows);
    staging.append(node);
    const measured = rows.map((row, i) => ({ node: row, height: height(row), kind: table.rows[i].kind }));
    const head = height(node.tHead!) + 1;
    node.remove();
    return { type: "table", build, head, rows: measured };
  };

  const tableItems = (reduce: number): Item[] => plan.tables.flatMap(({ index, fontPt, parts, hiddenEmpty }) => {
    const table = job.tables[index];
    const count = table.rows.filter(row => row.kind === "row").length;
    const result = parts.flatMap((part, i): Item[] => {
      const heading = el(doc, "div", "block heading", table.title);
      heading.append(el(doc, "small", "", `  ${count.toLocaleString("en-IN")} ${count === 1 ? "row" : "rows"}${parts.length > 1 ? ` | columns part ${i + 1} of ${parts.length}` : ""}`));
      staging.append(heading);
      return [{ type: "block", node: heading, height: height(heading), keepWithNext: true }, measureTable(table, part, fontPt - reduce)];
    });
    if (hiddenEmpty.length) {
      const note = el(doc, "div", "block foot-note", `Left out because no row has a value: ${hiddenEmpty.join(", ")}.`);
      staging.append(note);
      result.push({ type: "block", node: note, height: height(note) });
    }
    return result;
  });

  let pages = paginate([...items, ...tableItems(0)], capacity);
  // A nearly empty last page wastes paper. Use slightly smaller text when that removes it.
  if (options.textSize === "auto" && pages.length > 1 && pages[pages.length - 1].used < capacity * 0.25
    && plan.tables.length && plan.tables.every(table => table.fontPt >= 8)) {
    const tighter = paginate([...items, ...tableItems(0.5)], capacity);
    if (tighter.length < pages.length) pages = tighter;
  }

  staging.remove();
  const printed = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date());
  pages.forEach((page, index) => {
    const sheet = el(doc, "div", "page");
    page.content.forEach(entry => {
      if (entry.type === "block") { sheet.append(entry.node); return; }
      const { table, body } = entry.build();
      body.append(...entry.rows);
      sheet.append(table);
    });
    if (sheet.childElementCount === 1 && index === 0 && pages.length === 1) sheet.append(el(doc, "p", "none", "Nothing is selected to print."));
    const foot = el(doc, "div", "foot");
    foot.append(el(doc, "span", "", `CMLL FMS | ${job.title}`), el(doc, "span", "", `Printed ${printed} IST | Page ${index + 1} of ${pages.length}`));
    sheet.append(foot);
    doc.body.append(sheet);
  });
  return { pages: pages.length, orientation: plan.orientation, splitTables: plan.tables.filter(table => table.parts.length > 1).length };
}

/** Fit the preview to its frame. This does not change the printed size. */
export function zoomPreview(doc: Document, frameWidth: number) {
  doc.body.style.removeProperty("zoom");
  const natural = doc.body.getBoundingClientRect().width;
  if (!natural) return;
  doc.head.querySelector("#preview-zoom")?.remove();
  const style = el(doc, "style", "", `@media screen { body { zoom: ${Math.min(1, frameWidth / natural)}; } }`);
  style.id = "preview-zoom";
  doc.head.append(style);
}

type PageEntry = { type: "block"; node: HTMLElement } | { type: "table"; build: Extract<Item, { type: "table" }>["build"]; rows: HTMLElement[] };
interface Page { content: PageEntry[]; used: number }

export function paginate(items: Item[], capacity: number): Page[] {
  let page: Page = { content: [], used: 0 };
  const pages = [page];
  const next = () => { page = { content: [], used: 0 }; pages.push(page); };

  items.forEach((item, index) => {
    if (item.type === "block") {
      const following = items[index + 1];
      // A heading stays with the column titles and first rows of its table.
      const extra = item.keepWithNext && following?.type === "table"
        ? following.head + following.rows.slice(0, 3).reduce((sum, row) => sum + row.height, 0) : 0;
      if (page.content.length && page.used + item.height + extra > capacity) next();
      page.content.push({ type: "block", node: item.node });
      page.used += item.height;
      return;
    }
    let entry: Extract<PageEntry, { type: "table" }> | null = null;
    item.rows.forEach((row, i) => {
      // Never leave a group title alone at the bottom of a page.
      let needed = row.height;
      for (let j = i; item.rows[j]?.kind === "group" && item.rows[j + 1]; j++) needed += item.rows[j + 1].height;
      if (entry && page.used + needed > capacity) { next(); entry = null; }
      if (!entry) {
        entry = { type: "table", build: item.build, rows: [] };
        page.content.push(entry);
        page.used += item.head;
      }
      entry.rows.push(row.node);
      page.used += row.height;
    });
  });
  return pages;
}

async function buildHeader(doc: Document, job: PrintJob, logoUrl: string) {
  const block = el(doc, "div", "block");
  const top = el(doc, "div", "top");
  const words = el(doc, "div");
  words.append(el(doc, "h1", "", job.title), ...job.meta.filter(Boolean).map(line => el(doc, "p", "", line)));
  const logo = doc.createElement("img");
  logo.alt = "";
  logo.src = logoUrl;
  top.append(words, logo);
  block.append(top);
  // Printing before the logo has loaded would leave a gap.
  await logo.decode().catch(() => logo.remove());
  if (job.notice) block.append(el(doc, "p", "notice", job.notice));
  return block;
}

function buildKpis(doc: Document, job: PrintJob) {
  const block = el(doc, "div", "block kpis");
  block.style.display = "grid";
  job.kpis.forEach(kpi => {
    const card = el(doc, "div");
    card.append(el(doc, "span", "", kpi.label), el(doc, "strong", "", kpi.value));
    if (kpi.note) card.append(el(doc, "small", "", kpi.note));
    block.append(card);
  });
  return block;
}

function buildCharts(doc: Document, charts: PrintJob["charts"], perRow: number) {
  const block = el(doc, "div", "charts");
  charts.forEach(chart => {
    const figure = el(doc, "figure");
    figure.style.maxWidth = `${100 / perRow}%`;
    const svg = doc.importNode(chart.svg, true);
    svg.setAttribute("viewBox", `0 0 ${chart.width} ${chart.height}`);
    svg.removeAttribute("style");
    figure.append(el(doc, "figcaption", "", chart.title), svg);
    block.append(figure);
  });
  return block;
}

function buildTable(doc: Document, source: PrintTable, part: TablePart, fontPt: number) {
  const table = doc.createElement("table");
  table.style.fontSize = `${fontPt}pt`;
  const group = doc.createElement("colgroup");
  part.widths.forEach(width => { const col = doc.createElement("col"); col.style.width = `${width}%`; group.append(col); });
  const numeric = numericColumns(source);
  const row = doc.createElement("tr");
  part.columns.forEach(column => row.append(el(doc, "th", numeric[column] ? "num" : "", source.columns[column])));
  table.append(group);
  table.createTHead().append(row);
  return { table, body: table.createTBody() as HTMLElement };
}

function buildRows(doc: Document, source: PrintTable, part: TablePart) {
  const numeric = numericColumns(source);
  let index = 0;
  return source.rows.map(row => {
    const node = el(doc, "tr", row.kind === "row" ? (index++ % 2 ? "even" : "") : row.kind);
    if (row.kind === "group") {
      const cell = doc.createElement("td");
      cell.colSpan = part.columns.length;
      cell.style.paddingLeft = `${1.1 + (row.level ?? 0) * 4}mm`;
      cell.textContent = row.cells[0];
      node.append(cell);
      return node;
    }
    part.columns.forEach(column => {
      const value = row.cells[column] ?? "";
      node.append(el(doc, "td", [numeric[column] ? "num" : "", row.tones?.[column] ?? ""].filter(Boolean).join(" "), value || "—"));
    });
    return node;
  });
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className = "", text?: string) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
