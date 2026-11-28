"use client";

import React from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AlertTriangle, Trash2, Loader2 } from "lucide-react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Universal Confirmation Modal
// ═══════════════════════════════════════════════════════════════

interface ConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title?: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "danger" | "warning" | "info";
  isLoading?: boolean;
}

export function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title = "Are you absolutely sure?",
  description = "This action cannot be undone. This will permanently delete the record from our servers.",
  confirmText = "Delete",
  cancelText = "Cancel",
  variant = "danger",
  isLoading = false,
}: ConfirmModalProps) {
  const styles = {
    danger: {
      bg: "bg-destructive/10",
      icon: "text-destructive",
      button: "bg-destructive hover:bg-destructive/90 text-destructive-foreground",
      border: "border-destructive/20",
    },
    warning: {
      bg: "bg-amber-500/10",
      icon: "text-amber-500",
      button: "bg-amber-600 hover:bg-amber-700 text-white",
      border: "border-amber-500/20",
    },
    info: {
      bg: "bg-brand-orange/10",
      icon: "text-brand-orange",
      button: "bg-brand-orange hover:bg-brand-orange-hover text-white",
      border: "border-brand-orange/20",
    },
  }[variant];

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isLoading) onClose();
      }}
    >
      <DialogContent className="overflow-hidden rounded-2xl border-border bg-card p-0 shadow-2xl sm:max-w-[420px]">
        <div className="p-6 sm:p-8">
          <div className="flex flex-col items-center space-y-6 text-center">
            <motion.div
              initial={{ scale: 0.85, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className={cn(
                "flex h-16 w-16 items-center justify-center rounded-2xl border",
                styles.bg,
                styles.border,
              )}
            >
              {variant === "danger" ? (
                <Trash2 className={cn("h-8 w-8", styles.icon)} aria-hidden="true" />
              ) : (
                <AlertTriangle className={cn("h-8 w-8", styles.icon)} aria-hidden="true" />
              )}
            </motion.div>

            <div className="space-y-2">
              <DialogTitle className="font-display text-xl font-bold uppercase tracking-widest text-foreground">
                {title}
              </DialogTitle>
              <DialogDescription className="text-sm font-medium leading-relaxed text-muted-foreground">
                {description}
              </DialogDescription>
            </div>
          </div>

          <DialogFooter className="mt-8 grid grid-cols-2 gap-3 sm:space-x-0">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isLoading}
              className="h-11 rounded-xl text-xs font-bold uppercase tracking-widest"
            >
              {cancelText}
            </Button>
            <Button
              type="button"
              onClick={onConfirm}
              disabled={isLoading}
              className={cn(
                "h-11 rounded-xl text-xs font-bold uppercase tracking-widest shadow-sm",
                styles.button,
              )}
            >
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Loading...
                </>
              ) : (
                confirmText
              )}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
