"use server";

import prisma, { resolveTenantId } from "@/lib/prisma";
import { extractClientIp } from "@/lib/action-utils";
import { rateLimit } from "@/lib/rate-limit";
import { headers } from "next/headers";
import { z } from "zod";

const testimonialSchema = z.object({
  author: z.string().trim().min(2, "Name must be at least 2 characters").max(80),
  role: z.string().trim().max(80).optional(),
  quote: z.string().trim().min(10, "Quote must be at least 10 characters").max(1000),
  rating: z.number().int().min(1).max(5).default(5),
});

export async function submitTestimonial(formData: FormData) {
  try {
    const ip = extractClientIp(await headers());
    const rl = await rateLimit(`testimonial_submit:${ip}`, 5, 3600_000, { failClosed: true });
    if (!rl.success) {
      return { success: false, error: "Too many submissions. Please try again later." };
    }

    const data = {
      author: (formData.get("author") as string) || "",
      role: (formData.get("role") as string) || undefined,
      quote: (formData.get("quote") as string) || "",
      rating: Number(formData.get("rating")) || 5,
    };

    const validated = testimonialSchema.parse(data);
    const tenantId = (await resolveTenantId()) || null;

    await prisma.testimonial.create({
      data: {
        ...validated,
        tenantId,
        isApproved: false,
      },
    });

    return { success: true, message: "Thank you! Your feedback has been submitted for review." };
  } catch (error: unknown) {
    console.error("Testimonial submission error:", error);
    if (error instanceof z.ZodError) {
      return { success: false, error: error.issues[0].message };
    }
    return { success: false, error: "Failed to submit feedback. Please try again." };
  }
}

export async function getApprovedTestimonials() {
  try {
    const tenantId = (await resolveTenantId()) || null;
    const testimonials = await prisma.testimonial.findMany({
      where: tenantId ? { isApproved: true, tenantId } : { isApproved: true, tenantId: null },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    const serializedTestimonials = testimonials.map((t) => ({
      ...t,
      createdAt: t.createdAt ? t.createdAt.toISOString() : null,
      updatedAt: t.updatedAt ? t.updatedAt.toISOString() : null,
    }));
    return { success: true, testimonials: serializedTestimonials };
  } catch {
    return { success: false, testimonials: [] };
  }
}
