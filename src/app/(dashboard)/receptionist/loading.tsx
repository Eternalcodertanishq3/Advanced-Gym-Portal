import { Loader2 } from "lucide-react";

export default function ReceptionistLoading() {
  return (
    <div className="flex min-h-[50vh] w-full items-center justify-center">
      <div className="flex flex-col items-center gap-3">
        <Loader2 className="h-10 w-10 animate-spin text-brand-orange" />
        <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
          Loading Reception Desk...
        </p>
      </div>
    </div>
  );
}
