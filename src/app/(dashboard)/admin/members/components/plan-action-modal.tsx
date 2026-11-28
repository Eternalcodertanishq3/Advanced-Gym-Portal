"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createSubscription } from "@/actions/admin/subscription-management-actions";

interface PlanOption {
  id: string;
  name: string;
  duration: number;
  price: number;
}

interface PlanActionModalProps {
  memberId: string;
  plans: PlanOption[];
  mode: "renew" | "assign";
  currentPlanId?: string;
  disabled?: boolean;
}

export function PlanActionModal({
  memberId,
  plans,
  mode,
  currentPlanId,
  disabled,
}: PlanActionModalProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<string>(currentPlanId || plans[0]?.id || "");
  const [submitting, setSubmitting] = useState(false);

  const selectedPlan = plans.find((p) => p.id === selectedPlanId);

  const handleConfirm = async () => {
    if (!selectedPlan) {
      toast.error("Please select a membership plan");
      return;
    }

    setSubmitting(true);
    try {
      const startDate = new Date();
      const endDate = new Date(startDate);
      endDate.setDate(endDate.getDate() + (selectedPlan.duration || 30));

      const res = await createSubscription({
        memberId,
        planId: selectedPlan.id,
        startDate,
        endDate,
      });

      if (!res.success) {
        toast.error(res.error || "Failed to update membership plan");
        return;
      }

      toast.success(
        mode === "renew" ? "Membership renewed successfully!" : "Plan assigned successfully!",
      );
      setOpen(false);
      router.refresh();
    } catch {
      toast.error("Failed to save subscription");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {mode === "renew" ? (
          <Button
            type="button"
            disabled={disabled}
            className="mt-2 w-full bg-brand-navy text-white hover:bg-brand-navy/90"
          >
            Renew Plan
          </Button>
        ) : (
          <Button type="button" variant="outline" className="w-full">
            Assign Plan
          </Button>
        )}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === "renew" ? "Renew Membership Plan" : "Assign Membership Plan"}
          </DialogTitle>
          <DialogDescription>
            Select a plan tier to activate for this member starting today.
          </DialogDescription>
        </DialogHeader>

        {plans.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">
            No active plans configured yet. Please create a plan first.
          </p>
        ) : (
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="planSelect">Membership Plan</Label>
              <Select value={selectedPlanId} onValueChange={setSelectedPlanId}>
                <SelectTrigger id="planSelect">
                  <SelectValue placeholder="Choose a plan" />
                </SelectTrigger>
                <SelectContent>
                  {plans.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name} — ₹{p.price.toLocaleString("en-IN")} ({p.duration} days)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={handleConfirm} disabled={submitting || !selectedPlan}>
            {submitting
              ? "Saving..."
              : mode === "renew"
                ? "Confirm Renewal"
                : "Assign Selected Plan"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
