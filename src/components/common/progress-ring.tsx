"use client";

import React from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

interface ProgressRingProps {
  progress: number; // 0 to 100
  size?: number;
  strokeWidth?: number;
  color?: "gold" | "green" | "cyan" | "orange" | "crimson";
  showValue?: boolean;
  label?: string;
  className?: string;
}

export function ProgressRing({
  progress,
  size = 120,
  strokeWidth = 8,
  color = "gold",
  showValue = true,
  label,
  className,
}: ProgressRingProps) {
  const safeProgress = Math.min(Math.max(progress, 0), 100);

  const radius = (size - strokeWidth) / 2;
  const circumference = radius * 2 * Math.PI;
  const offset = circumference - (safeProgress / 100) * circumference;

  const colorMap = {
    gold: "text-gold-500 dark:text-gold-400",
    green: "text-success dark:text-neon-green",
    cyan: "text-info dark:text-electric-cyan",
    orange: "text-brand-orange",
    crimson: "text-crimson",
  };

  const strokeColorMap = {
    gold: "stroke-gold-500 dark:stroke-gold-400",
    green: "stroke-success dark:stroke-neon-green",
    cyan: "stroke-info dark:stroke-electric-cyan",
    orange: "stroke-brand-orange",
    crimson: "stroke-crimson",
  };

  return (
    <div
      role="progressbar"
      aria-valuenow={safeProgress}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label || "Progress"}
      className={cn("relative flex flex-col items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} className="-rotate-90 transform" aria-hidden="true">
        {/* Background track */}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          className="stroke-muted"
          strokeWidth={strokeWidth}
          fill="transparent"
        />
        {/* Progress track */}
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          className={cn("transition-colors duration-300", strokeColorMap[color])}
          strokeWidth={strokeWidth}
          fill="transparent"
          strokeDasharray={circumference}
          initial={{ strokeDashoffset: circumference }}
          animate={{ strokeDashoffset: offset }}
          transition={{ duration: 1.2, ease: "easeOut" }}
          strokeLinecap="round"
        />
      </svg>

      {/* Center content */}
      <div className="absolute flex flex-col items-center justify-center text-center">
        {showValue && (
          <motion.span
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.3, duration: 0.4 }}
            className={cn("font-mono text-xl font-bold tabular-nums", colorMap[color])}
          >
            {safeProgress}%
          </motion.span>
        )}
        {label && (
          <motion.span
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.5, duration: 0.4 }}
            className="mt-1 text-[10px] uppercase tracking-wider text-muted-foreground"
          >
            {label}
          </motion.span>
        )}
      </div>
    </div>
  );
}
