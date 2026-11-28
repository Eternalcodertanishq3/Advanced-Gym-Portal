"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createWorkoutPlan } from "@/actions/member/workout-management-actions";

interface MemberOption {
  id: string;
  name: string;
}

export function CreateWorkoutForm({ members }: { members: MemberOption[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [estimatedDuration, setEstimatedDuration] = useState("60");
  const [difficulty, setDifficulty] = useState("INTERMEDIATE");
  const [memberId, setMemberId] = useState("TEMPLATE");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error("Please enter a workout routine title");
      return;
    }

    setSubmitting(true);
    try {
      const res = await createWorkoutPlan({
        name: name.trim(),
        description: description.trim() || undefined,
        memberId: memberId !== "TEMPLATE" ? memberId : undefined,
        difficulty,
        estimatedDuration: Number(estimatedDuration) || 60,
      });

      if (!res.success || !res.data) {
        toast.error(res.error || "Failed to create workout plan");
        return;
      }

      toast.success("Workout plan created successfully!");
      router.push(`/trainer/workouts/${res.data.id}`);
      router.refresh();
    } catch {
      toast.error("Could not save workout plan");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="planName">Workout Routine Title</Label>
        <Input
          id="planName"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. 12-Week Hypertrophy Strength Phase 1"
          disabled={submitting}
          required
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="space-y-2">
          <Label htmlFor="estimatedDuration">Session Duration (mins)</Label>
          <Input
            id="estimatedDuration"
            type="number"
            min="15"
            max="180"
            value={estimatedDuration}
            onChange={(e) => setEstimatedDuration(e.target.value)}
            disabled={submitting}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="difficulty">Difficulty Level</Label>
          <Select value={difficulty} onValueChange={setDifficulty} disabled={submitting}>
            <SelectTrigger id="difficulty">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="BEGINNER">Beginner</SelectItem>
              <SelectItem value="INTERMEDIATE">Intermediate</SelectItem>
              <SelectItem value="ADVANCED">Advanced</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="memberId">Assign Client</Label>
          <Select value={memberId} onValueChange={setMemberId} disabled={submitting}>
            <SelectTrigger id="memberId">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="TEMPLATE">Global Template (Unassigned)</SelectItem>
              {members.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="description">Routine Overview & Guidelines</Label>
        <Textarea
          id="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Instructions for warm-up, progressive overload, and rest periods..."
          rows={4}
          disabled={submitting}
        />
      </div>

      <div className="pt-2">
        <Button type="submit" disabled={submitting} className="w-full gap-2 sm:w-auto">
          <Plus className="h-4 w-4" />
          {submitting ? "Saving Plan..." : "Save Workout Plan"}
        </Button>
      </div>
    </form>
  );
}
