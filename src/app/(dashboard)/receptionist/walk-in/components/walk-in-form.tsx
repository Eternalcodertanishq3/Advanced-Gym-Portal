"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Sparkles, Ticket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { generateVisitorPass } from "@/actions/admin/receptionist-actions";

export function WalkInForm() {
  const router = useRouter();
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [purpose, setPurpose] = useState("1-Day Trial Pass");
  const [submitting, setSubmitting] = useState(false);
  const [issuedPass, setIssuedPass] = useState<{ passCode: string; name: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firstName.trim() || !lastName.trim() || phone.trim().length < 7) {
      toast.error("First name, last name, and valid phone number are required");
      return;
    }

    setSubmitting(true);
    try {
      const validUntil = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const fullName = `${firstName.trim()} ${lastName.trim()}`.trim();
      const res = await generateVisitorPass({
        name: fullName,
        phone: phone.trim(),
        email: email.trim() || undefined,
        purpose: purpose.trim() || "Trial Walk-In",
        validUntil,
      });

      if (!res.success || !res.data) {
        toast.error(res.error || "Failed to issue trial pass");
        return;
      }

      toast.success(`Trial pass ${res.data.passCode} issued for ${fullName}`);
      setIssuedPass({ passCode: res.data.passCode, name: fullName });
      setFirstName("");
      setLastName("");
      setPhone("");
      setEmail("");
      router.refresh();
    } catch {
      toast.error("Could not issue visitor pass");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {issuedPass && (
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3">
            <Ticket className="h-5 w-5 text-emerald-500" />
            <div>
              <p className="text-sm font-semibold">Trial Pass Issued for {issuedPass.name}</p>
              <p className="font-mono text-xs text-muted-foreground">
                Pass Code: <span className="font-bold text-foreground">{issuedPass.passCode}</span>{" "}
                • Valid for 24 hours
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => router.push("/receptionist/visitor-pass")}
          >
            View All Passes
          </Button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="firstName">First Name</Label>
            <Input
              id="firstName"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              placeholder="John"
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
              placeholder="Doe"
              disabled={submitting}
              required
            />
          </div>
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
            <Label htmlFor="email">Email Address</Label>
            <Input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="john.doe@example.com"
              disabled={submitting}
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="purpose">Visit Purpose / Interested Program</Label>
          <Input
            id="purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="e.g. Strength Training, Trial Pass, Weight Loss"
            disabled={submitting}
          />
        </div>

        <div className="pt-2">
          <Button type="submit" disabled={submitting} className="w-full gap-2 sm:w-auto">
            <Sparkles className="h-4 w-4" />
            {submitting ? "Issuing Pass..." : "Issue 1-Day Trial Pass"}
          </Button>
        </div>
      </form>
    </div>
  );
}
