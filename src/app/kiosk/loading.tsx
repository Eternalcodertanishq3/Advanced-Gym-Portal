import { Loader2 } from "lucide-react";

export default function KioskLoading() {
  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-3">
        <Loader2 className="h-12 w-12 animate-spin text-brand-orange" />
        <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">
          Starting Check-In Kiosk...
        </p>
      </div>
    </div>
  );
}
