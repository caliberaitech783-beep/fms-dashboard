import { Printer, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/Button";
import { columnKey, defaultPrintOptions, emptyColumns, sectionKey, type PrintJob, type PrintOptions } from "./model";
import { renderPrint, zoomPreview, type RenderResult } from "./render";
import "./smartPrint.css";

const PREFERENCES_KEY = "fms.smartPrint.v1";
const LOGO_URL = "/caliber-logo.png";

function savedOptions(): PrintOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "{}") as Partial<PrintOptions>;
    return { ...defaultPrintOptions, paper: saved.paper === "A3" ? "A3" : "A4", inkSaver: saved.inkSaver === true };
  } catch {
    return defaultPrintOptions;
  }
}

/** The preview shows the finished pages, and Print sends exactly those pages to the printer. */
export default function SmartPrintDialog({ job, onClose }: { job: PrintJob; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [frameReady, setFrameReady] = useState(false);
  const [options, setOptions] = useState(savedOptions);
  const [result, setResult] = useState<RenderResult | null>(null);
  const [error, setError] = useState("");
  const update = (change: Partial<PrintOptions>) => setOptions(current => ({ ...current, ...change }));
  const toggle = (key: string) => {
    const excluded = new Set(options.excluded);
    if (!excluded.delete(key)) excluded.add(key);
    update({ excluded });
  };

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  useEffect(() => {
    try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ paper: options.paper, inkSaver: options.inkSaver })); } catch { /* Private browsing can refuse storage. */ }
  }, [options.paper, options.inkSaver]);

  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!frameReady || !doc) return;
    let current = true;
    setResult(null);
    setError("");
    // A short pause keeps the controls responsive while several boxes are ticked in a row.
    const timer = window.setTimeout(() => {
      renderPrint(doc, job, options, new URL(LOGO_URL, window.location.origin).href, () => current).then(value => {
        if (!current || !value) return;
        zoomPreview(doc, frame.current!.clientWidth);
        setResult(value);
      }).catch(() => { if (current) setError("The print layout could not be made. Close this window and try again."); });
    }, 80);
    return () => { current = false; window.clearTimeout(timer); };
  }, [frameReady, job, options]);

  // Clicking the preview, or printing, moves the keyboard into the frame, where the window's own Escape does not reach.
  useEffect(() => {
    const doc = frame.current?.contentDocument;
    if (!frameReady || !doc) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    doc.addEventListener("keydown", escape);
    return () => doc.removeEventListener("keydown", escape);
  }, [frameReady, onClose]);

  useEffect(() => {
    const fit = () => {
      const doc = frame.current?.contentDocument;
      if (doc && result) zoomPreview(doc, frame.current!.clientWidth);
    };
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [result]);

  const print = () => {
    const target = frame.current?.contentWindow;
    if (!target) return;
    // Browsers suggest the page title as the PDF file name.
    const title = document.title;
    document.title = job.title;
    target.addEventListener("afterprint", () => { document.title = title; }, { once: true });
    target.focus();
    target.print();
  };

  const sections = [
    ...(job.kpis.length ? [{ key: sectionKey("kpis"), label: "Summary numbers" }] : []),
    ...(job.charts.length ? [{ key: sectionKey("charts"), label: "Charts" }] : []),
    ...job.tables.map((table, index) => ({ key: sectionKey(`table:${index}`), label: table.title })),
  ];

  return (
    <dialog ref={dialog} className="smart-print" aria-labelledby="smart-print-title" onCancel={event => { event.preventDefault(); onClose(); }}>
      <header>
        <div>
          <h2 id="smart-print-title">Smart Print</h2>
          <p role="status">{error || (result
            ? `${result.pages} ${result.pages === 1 ? "page" : "pages"} · ${options.paper} ${result.orientation}${result.splitTables ? " · Wide columns continue in a second part" : ""}`
            : "Arranging pages…")}</p>
        </div>
        <button type="button" aria-label="Close Smart Print" onClick={onClose}><X size={20} /></button>
      </header>
      <div className="smart-print-body">
        <form onSubmit={event => { event.preventDefault(); print(); }}>
          <Choice label="Paper" value={options.paper} choices={[["A4", "A4"], ["A3", "A3"]]} onChange={paper => update({ paper })} />
          <Choice label="Direction" value={options.orientation} choices={[["auto", "Automatic"], ["portrait", "Portrait"], ["landscape", "Landscape"]]} onChange={orientation => update({ orientation })} />
          <Choice label="Text size" value={options.textSize} choices={[["auto", "Automatic"], ["large", "Large"], ["compact", "Compact"]]} onChange={textSize => update({ textSize })} />
          <Check label="Leave out empty columns" checked={options.hideEmpty} onChange={() => update({ hideEmpty: !options.hideEmpty })} />
          <Check label="Save ink (black and white)" checked={options.inkSaver} onChange={() => update({ inkSaver: !options.inkSaver })} />
          {sections.length > 1 && <fieldset><legend>Sections</legend>
            {sections.map(({ key, label }) => <Check key={key} label={label} checked={!options.excluded.has(key)} onChange={() => toggle(key)} />)}
          </fieldset>}
          {job.tables.map((table, index) => {
            if (options.excluded.has(sectionKey(`table:${index}`))) return null;
            const empty = options.hideEmpty ? emptyColumns(table) : [];
            return <details key={index} open={job.tables.length === 1}>
              <summary>{job.tables.length === 1 ? "Columns" : `Columns: ${table.title}`}</summary>
              {table.columns.map((column, i) => !empty.includes(i) &&
                <Check key={i} label={column} checked={!options.excluded.has(columnKey(index, i))} onChange={() => toggle(columnKey(index, i))} />)}
            </details>;
          })}
          <div className="smart-print-action">
            <Button type="submit" variant="primary" disabled={!result} icon={<Printer className="h-4 w-4" />}>Print or save PDF</Button>
          </div>
        </form>
        <iframe ref={frame} title="Print preview" srcDoc="<!doctype html><html><head></head><body></body></html>" onLoad={() => setFrameReady(true)} />
      </div>
    </dialog>
  );
}

function Choice<T extends string>({ label, value, choices, onChange }: { label: string; value: T; choices: [T, string][]; onChange: (value: T) => void }) {
  return <label className="smart-print-choice">{label}
    <select value={value} onChange={event => onChange(event.target.value as T)}>
      {choices.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select>
  </label>;
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return <label className="smart-print-check"><input type="checkbox" checked={checked} onChange={onChange} />{label}</label>;
}
