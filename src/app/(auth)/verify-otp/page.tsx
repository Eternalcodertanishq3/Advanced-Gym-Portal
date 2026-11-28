"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ShieldCheck, ArrowLeft, RefreshCw, ArrowRight, Mail } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { verify2FAOtp, resend2FAOtp } from "@/actions/auth/two-factor-actions";

// ═══════════════════════════════════════════════════════════════
// 🦅 EAGLE GYM — Dashboard Consistent OTP Verification Page
// ═══════════════════════════════════════════════════════════════

function VerifyOTPContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const initialEmail = searchParams.get("email") || "";

  const [email, setEmail] = useState(initialEmail);
  const [otp, setOtp] = useState(["", "", "", "", "", ""]);
  const [isLoading, setIsLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [countdown, setCountdown] = useState(59);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setInterval(() => {
      setCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [countdown]);

  const handleChange = (index: number, value: string) => {
    const clean = value.replace(/\D/g, "");
    if (clean.length > 1) {
      const digits = clean.slice(0, 6).split("");
      const next = [...otp];
      digits.forEach((d, idx) => {
        if (index + idx < 6) next[index + idx] = d;
      });
      setOtp(next);
      const focusIdx = Math.min(index + digits.length, 5);
      inputRefs.current[focusIdx]?.focus();
      return;
    }

    const newOtp = [...otp];
    newOtp[index] = clean;
    setOtp(newOtp);

    if (clean && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === "Backspace" && !otp[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      toast.error("Please enter your account email address");
      return;
    }

    const otpString = otp.join("");
    if (otpString.length < 6) {
      toast.error("Please enter the complete 6-digit code");
      return;
    }

    setIsLoading(true);
    try {
      const res = await verify2FAOtp(trimmedEmail, otpString);
      if (res.success) {
        toast.success("Identity verified!");
        router.push("/login");
        router.refresh();
      } else {
        toast.error(res.error || "Invalid verification code");
      }
    } catch {
      toast.error("Verification failed. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleResend = async () => {
    if (countdown > 0 || resending) return;
    setResending(true);
    try {
      const res = await resend2FAOtp(email.trim().toLowerCase() || undefined);
      if (res.success) {
        setCountdown(60);
        toast.success("A new verification code has been sent.");
      } else {
        toast.error(res.error || "Failed to resend verification code");
      }
    } catch {
      toast.error("Failed to resend verification code");
    } finally {
      setResending(false);
    }
  };

  const formattedCountdown = `0:${countdown.toString().padStart(2, "0")}`;

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background">
      {/* Premium Background Pattern */}
      <div className="absolute inset-0 z-0">
        <div className="bg-mesh-gradient absolute inset-0 opacity-30 dark:opacity-20" />
      </div>

      <div className="relative z-10 w-full max-w-[480px] px-6">
        <motion.div
          className="surface-card p-8 text-center sm:p-10"
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.4 }}
        >
          <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl border border-brand-orange/20 bg-brand-orange/10">
            <ShieldCheck className="h-8 w-8 text-brand-orange" />
          </div>
          <h1 className="mb-2 text-2xl font-bold text-foreground">Verify Identity</h1>
          <p className="mb-8 text-sm font-medium text-txt-secondary">
            We've sent a secure 6-digit code to your email. <br className="hidden sm:block" />
            Please enter it below to confirm access.
          </p>

          <form onSubmit={handleSubmit} className="space-y-6">
            {!initialEmail && (
              <div className="relative text-left">
                <Mail className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-txt-tertiary" />
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter your email address"
                  aria-label="Email address"
                  required
                  className="surface-input h-11 w-full pl-10 text-sm"
                />
              </div>
            )}

            <div className="flex justify-between gap-2 sm:gap-4">
              {otp.map((digit, i) => (
                <input
                  key={i}
                  ref={(el) => {
                    inputRefs.current[i] = el;
                  }}
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={digit}
                  aria-label={`Digit ${i + 1}`}
                  onChange={(e) => handleChange(i, e.target.value)}
                  onKeyDown={(e) => handleKeyDown(i, e)}
                  className="h-14 w-11 rounded-xl border-2 border-surface-border bg-surface-sunken text-center text-2xl font-bold text-foreground outline-none transition-all focus:border-brand-orange focus:ring-4 focus:ring-brand-orange/10 sm:h-16 sm:w-14"
                />
              ))}
            </div>

            <div className="space-y-4">
              <button
                type="submit"
                disabled={isLoading}
                className="btn-primary h-12 w-full text-base font-bold shadow-brand-glow"
              >
                {isLoading ? (
                  <div className="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                ) : (
                  <>
                    Verify & Continue
                    <ArrowRight className="h-5 w-5" />
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleResend}
                disabled={countdown > 0 || resending}
                className="inline-flex items-center gap-2 text-xs font-bold text-txt-tertiary transition-colors hover:text-brand-orange disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${resending ? "animate-spin" : ""}`} />
                {resending
                  ? "Sending new code..."
                  : countdown > 0
                    ? `Resend code in ${formattedCountdown}`
                    : "Resend verification code"}
              </button>
            </div>
          </form>

          <div className="mt-10 border-t border-surface-border pt-6">
            <Link
              href="/login"
              className="group inline-flex items-center gap-2 text-sm font-bold text-txt-tertiary transition-all hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-1" />
              Back to Sign In
            </Link>
          </div>
        </motion.div>
      </div>
    </div>
  );
}

export default function VerifyOTPPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-background">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-orange border-t-transparent" />
        </div>
      }
    >
      <VerifyOTPContent />
    </Suspense>
  );
}
