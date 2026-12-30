import { Printer } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../components/ui/Button";
import type { PrintJob } from "./model";

const SmartPrintDialog = lazy(() => import("./SmartPrintDialog"));

/** The job is made when the button is pressed, so a live refresh behind the window does not change the pages. */
export function SmartPrintButton({ createJob, disabled, label = "Smart Print" }: { createJob: () => PrintJob; disabled?: boolean; label?: string }) {
  const [job, setJob] = useState<PrintJob | null>(null);
  return <>
    <Button icon={<Printer className="h-4 w-4" />} disabled={disabled} onClick={() => setJob(createJob())}>{label}</Button>
    {/* Outside the page, so that page styles such as Equipment Master's do not reach the window. */}
    {job && createPortal(<Suspense fallback={null}><SmartPrintDialog job={job} onClose={() => setJob(null)} /></Suspense>, document.body)}
  </>;
}
