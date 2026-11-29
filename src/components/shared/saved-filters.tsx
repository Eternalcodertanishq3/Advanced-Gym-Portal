"use client";

import React, { useState, useEffect } from "react";
import { Bookmark, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface SavedFilterPreset {
  id: string;
  name: string;
  filters: {
    search: string;
    branchId?: string;
  };
}

interface SavedFiltersProps {
  storageKey: string;
  currentFilters: {
    search: string;
    branchId?: string;
  };
  onApplyFilters: (filters: { search: string; branchId: string }) => void;
}

export function SavedFilters({ storageKey, currentFilters, onApplyFilters }: SavedFiltersProps) {
  const [presets, setPresets] = useState<SavedFilterPreset[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [presetName, setPresetName] = useState("");

  useEffect(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          setPresets(
            parsed.filter(
              (p): p is SavedFilterPreset =>
                p &&
                typeof p.id === "string" &&
                typeof p.name === "string" &&
                p.filters &&
                typeof p.filters.search === "string",
            ),
          );
        }
      }
    } catch (err) {
      console.error("Failed to load saved filter presets:", err);
    }
  }, [storageKey]);

  const savePresets = (newPresets: SavedFilterPreset[]) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(newPresets));
      setPresets(newPresets);
    } catch (err) {
      console.error("Failed to save filter presets:", err);
      toast.error("Failed to save preset");
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!presetName.trim()) {
      toast.error("Please enter a preset name");
      return;
    }

    const newPreset: SavedFilterPreset = {
      id: Math.random().toString(36).substring(2, 9),
      name: presetName.trim(),
      filters: {
        search: currentFilters.search,
        branchId: currentFilters.branchId,
      },
    };

    const updated = [newPreset, ...presets];
    savePresets(updated);
    setPresetName("");
    setIsOpen(false);
    toast.success(`Filter preset "${newPreset.name}" saved!`);
  };

  const handleDelete = (id: string) => {
    const updated = presets.filter((p) => p.id !== id);
    savePresets(updated);
    toast.success("Filter preset deleted");
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          aria-expanded={isOpen}
          className={cn(
            "inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-dashed px-3 text-xs font-semibold transition-colors hover:bg-surface-elevated/40 active:scale-[0.98]",
            isOpen
              ? "border-brand-orange/40 bg-brand-orange/5 text-brand-orange"
              : "border-border text-txt-secondary",
          )}
        >
          <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
          Save Active Filter
        </button>

        {presets.map((preset) => (
          <div
            key={preset.id}
            className="group inline-flex h-9 items-center overflow-hidden rounded-xl border border-border bg-card shadow-sm transition-colors hover:border-brand-orange/30"
          >
            <button
              type="button"
              onClick={() =>
                onApplyFilters({
                  search: preset.filters.search,
                  branchId: preset.filters.branchId || "ALL",
                })
              }
              className="h-full px-3 text-xs font-semibold text-foreground transition-colors hover:bg-brand-orange/5 hover:text-brand-orange"
            >
              {preset.name}
            </button>
            <button
              type="button"
              onClick={() => handleDelete(preset.id)}
              className="flex h-full items-center border-l border-border/60 px-2 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
              aria-label={`Delete preset ${preset.name}`}
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>

      {isOpen && (
        <form
          onSubmit={handleSave}
          className="surface-card-static relative z-10 flex max-w-sm items-center gap-2 rounded-xl border border-border p-2.5 shadow-sm duration-200 animate-in fade-in slide-in-from-top-1"
        >
          <input
            type="text"
            aria-label="Filter preset name"
            placeholder="Preset Name (e.g. Morning Rush)"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            className="flex-1 bg-transparent px-2 text-xs font-medium text-foreground outline-none placeholder:text-muted-foreground"
            autoFocus
          />
          <button
            type="submit"
            className="inline-flex h-7 items-center justify-center rounded-lg bg-brand-orange px-2.5 text-xs font-bold text-white transition-colors hover:bg-brand-orange/90 active:scale-[0.98]"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            aria-label="Cancel saving filter"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </form>
      )}
    </div>
  );
}
