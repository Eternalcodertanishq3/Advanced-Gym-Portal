"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { UserPlus, Copy, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { inviteStaff } from "@/actions/super-admin/staff-actions";

interface BranchOption {
  id: string;
  name: string;
}

export function CreateAdminForm({ branches }: { branches: BranchOption[] }) {
  const router = useRouter();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [branchId, setBranchId] = useState<string>("NONE");
  const [submitting, setSubmitting] = useState(false);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firstName.trim() || !lastName.trim() || !email.trim() || !phone.trim()) {
      toast.error("Please fill in all required administrator fields");
      return;
    }

    setSubmitting(true);
    try {
      const res = await inviteStaff({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim(),
        role: "ADMIN",
        branchId: branchId !== "NONE" ? branchId : undefined,
      });

      if (!res.success) {
        toast.error(res.error || "Failed to onboard branch administrator");
        return;
      }

      toast.success("Gym Branch Administrator invited successfully!");
      if (res.tempPassword) {
        setTempPassword(res.tempPassword);
      } else {
        router.push("/super-admin/admins");
      }
      router.refresh();
    } catch {
      toast.error("Failed to create administrator");
    } finally {
      setSubmitting(false);
    }
  };

  if (tempPassword) {
    return (
      <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5">
        <p className="text-sm font-semibold text-foreground">
          Administrator created for <span className="text-brand-orange">{email}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          Share this one-time temporary password securely. The admin will be prompted to reset it on
          first login.
        </p>
        <div className="flex items-center gap-2">
          <code className="flex-1 rounded-lg border bg-background px-3 py-2 font-mono text-sm font-bold">
            {tempPassword}
          </code>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              navigator.clipboard.writeText(tempPassword);
              setCopied(true);
              toast.success("Temporary password copied");
              setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          </Button>
        </div>
        <div className="pt-2">
          <Button type="button" onClick={() => router.push("/super-admin/admins")}>
            Go to Gym Admins
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="firstName">First Name</Label>
          <Input
            id="firstName"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            placeholder="Admin First Name"
            disabled={submitting}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="lastName">Last Name</Label>
          <Input
            id="lastName"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            placeholder="Admin Last Name"
            disabled={submitting}
            required
          />
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="email">Email Address</Label>
        <Input
          id="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="admin@gymtenant.com"
          disabled={submitting}
          required
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="phone">Phone Number</Label>
          <Input
            id="phone"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+91 98765 43210"
            disabled={submitting}
            required
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="branchId">Assigned Branch</Label>
          <Select value={branchId} onValueChange={setBranchId} disabled={submitting}>
            <SelectTrigger id="branchId">
              <SelectValue placeholder="Select branch (optional)" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="NONE">Unassigned / HQ</SelectItem>
              {branches.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="pt-2">
        <Button type="submit" disabled={submitting} className="gap-2">
          <UserPlus className="h-4 w-4" />
          {submitting ? "Sending Invitation..." : "Send Dashboard Invitation"}
        </Button>
      </div>
    </form>
  );
}
