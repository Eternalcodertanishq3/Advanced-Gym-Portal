"use client";

import React from "react";
import { submitTestimonial } from "@/actions/marketing/testimonial-actions";
import { toast } from "sonner";
import { Send, Star } from "lucide-react";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

interface TestimonialFormProps {
  isOpen: boolean;
  onClose: () => void;
}

export function TestimonialForm({ isOpen, onClose }: TestimonialFormProps) {
  const [isPending, setIsPending] = React.useState(false);
  const [rating, setRating] = React.useState(0);
  const [hoverRating, setHoverRating] = React.useState(0);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    if (rating === 0) {
      toast.error("Please select a star rating first!");
      return;
    }

    setIsPending(true);
    const formData = new FormData(e.currentTarget);
    const result = await submitTestimonial(formData);

    setIsPending(false);
    if (!result) {
      toast.error("Server connection failed. Please try again.");
      return;
    }

    if (result.success) {
      toast.success(result.message || "Feedback submitted!");
      onClose();
    } else {
      toast.error((result.error as string) || "Something went wrong");
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-xl rounded-[2rem] border-white/10 bg-obsidian-900 p-0 text-white shadow-2xl">
        <div className="absolute left-0 top-0 h-1 w-full bg-gradient-to-r from-transparent via-brand-orange to-transparent" />

        <div className="p-6 sm:p-10">
          <div className="mb-8 pr-8">
            <DialogTitle className="font-display text-2xl font-black uppercase italic tracking-tight text-white sm:text-3xl">
              Share Your <span className="text-brand-orange">Story.</span>
            </DialogTitle>
            <DialogDescription className="mt-1 text-sm font-medium text-white/60">
              Tell the community about your transformation.
            </DialogDescription>
          </div>

          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="space-y-4">
              <span
                id="rating-label"
                className="block text-[10px] font-black uppercase tracking-widest text-brand-orange"
              >
                Rate Your Experience
              </span>
              <div role="radiogroup" aria-labelledby="rating-label" className="flex gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    role="radio"
                    aria-checked={rating === star}
                    aria-label={`Rate ${star} out of 5 stars`}
                    onClick={() => setRating(star)}
                    onMouseEnter={() => setHoverRating(star)}
                    onMouseLeave={() => setHoverRating(0)}
                    className="transform transition-transform hover:scale-110 active:scale-95"
                  >
                    <Star
                      aria-hidden="true"
                      className={`h-8 w-8 ${
                        (hoverRating || rating) >= star
                          ? "fill-brand-orange text-brand-orange shadow-[0_0_15px_rgba(249,115,22,0.3)]"
                          : "fill-none text-white/20"
                      } transition-colors duration-200`}
                    />
                  </button>
                ))}
                <input type="hidden" name="rating" value={rating} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <div className="space-y-2">
                <label
                  htmlFor="author-input"
                  className="text-[10px] font-black uppercase tracking-widest text-brand-orange"
                >
                  Your Full Name
                </label>
                <input
                  id="author-input"
                  required
                  name="author"
                  type="text"
                  autoComplete="name"
                  className="w-full rounded-2xl border border-white/10 bg-white/5 px-5 py-3.5 text-white transition-colors placeholder:text-white/30 focus:border-brand-orange/50 focus:bg-white/10 focus:outline-none"
                />
              </div>
              <div className="space-y-2">
                <label
                  htmlFor="role-input"
                  className="text-[10px] font-black uppercase tracking-widest text-brand-orange"
                >
                  Your Role/Title
                </label>
                <input
                  id="role-input"
                  name="role"
                  type="text"
                  autoComplete="organization-title"
                  className="w-full rounded-2xl border border-white/10 bg-white/5 px-5 py-3.5 text-white transition-colors placeholder:text-white/30 focus:border-brand-orange/50 focus:bg-white/10 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="quote-input"
                className="text-[10px] font-black uppercase tracking-widest text-brand-orange"
              >
                Your Experience
              </label>
              <textarea
                id="quote-input"
                required
                name="quote"
                rows={4}
                className="w-full resize-none rounded-2xl border border-white/10 bg-white/5 px-5 py-3.5 text-white transition-colors placeholder:text-white/30 focus:border-brand-orange/50 focus:bg-white/10 focus:outline-none"
              />
            </div>

            <button
              disabled={isPending}
              type="submit"
              className="group flex w-full items-center justify-center gap-3 rounded-2xl bg-brand-orange py-4 font-black uppercase tracking-[0.2em] text-white shadow-lg shadow-brand-orange/20 transition-colors hover:bg-brand-orange/90 disabled:opacity-50"
            >
              {isPending ? (
                "Submitting..."
              ) : (
                <>
                  Submit Feedback{" "}
                  <Send
                    aria-hidden="true"
                    className="h-5 w-5 transition-transform group-hover:-translate-y-1 group-hover:translate-x-1"
                  />
                </>
              )}
            </button>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}
