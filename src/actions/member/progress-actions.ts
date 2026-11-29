"use server";

import { requireActionContext } from "@/lib/action-utils";
import { withTenantRLS } from "@/lib/rls";
import { revalidatePath } from "next/cache";
import { mkdir, writeFile } from "fs/promises";
import { join } from "path";
import crypto from "crypto";
import { serializeData } from "@/lib/utils";
import { z } from "zod";

const ALLOWED_IMAGE_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

const optionalPositiveMetric = (max = 1000) =>
  z.number().finite().min(0).max(max).optional().nullable();

const AddMeasurementSchema = z.object({
  weight: optionalPositiveMetric(500),
  height: optionalPositiveMetric(300),
  bodyFat: optionalPositiveMetric(100),
  chest: optionalPositiveMetric(300),
  waist: optionalPositiveMetric(300),
  hips: optionalPositiveMetric(300),
  biceps: optionalPositiveMetric(150),
  thighs: optionalPositiveMetric(200),
  shoulders: optionalPositiveMetric(300),
  forearms: optionalPositiveMetric(150),
  calves: optionalPositiveMetric(150),
  neck: optionalPositiveMetric(150),
  notes: z.string().trim().max(500).optional().nullable(),
});

const GoalValueSchema = z.number().finite().min(0).max(100000);

/**
 * Adds a new progress photo.
 */
export async function addProgressPhoto(formData: FormData) {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const member = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      }),
    );

    if (!member) {
      return { success: false, error: "Member profile not found" };
    }

    const file = formData.get("file") as File | null;
    const rawPhotoType = (formData.get("photoType") as string) || "FRONT";
    const photoType = ["FRONT", "SIDE", "BACK"].includes(rawPhotoType) ? rawPhotoType : "FRONT";
    const rawWeight = formData.get("weight") as string | null;
    let parsedWeight: number | null = null;
    if (rawWeight !== null && rawWeight !== "") {
      const n = Number(rawWeight);
      if (!Number.isFinite(n) || n < 0 || n > 500) {
        return { success: false, error: "Invalid weight measurement" };
      }
      parsedWeight = n;
    }

    if (!file) {
      return { success: false, error: "No image file provided" };
    }

    const ext = ALLOWED_IMAGE_MIME[file.type];
    if (!ext) {
      return { success: false, error: "Only JPEG, PNG, or WebP images are allowed" };
    }

    if (file.size > MAX_PHOTO_BYTES) {
      return { success: false, error: "Image must be 5MB or smaller" };
    }

    const bytes = await file.arrayBuffer();
    const buffer = new Uint8Array(bytes);

    const fileName = `progress_${member.id}_${crypto.randomUUID()}.${ext}`;
    const uploadDir = join(process.cwd(), "public", "uploads", "progress");
    await mkdir(uploadDir, { recursive: true });
    const uploadPath = join(uploadDir, fileName);

    await writeFile(uploadPath, buffer);
    const photoUrl = `/uploads/progress/${fileName}`;

    const progressPhoto = await withTenantRLS(ctx.rlsScope, (tx) =>
      tx.progressPhoto.create({
        data: {
          memberId: member.id,
          tenantId: ctx.tenantId!,
          photoUrl,
          photoType,
          weight: parsedWeight,
        },
      }),
    );

    revalidatePath("/member/progress");
    return { success: true, data: serializeData(progressPhoto) };
  } catch (error) {
    console.error("Error uploading progress photo:", error);
    return { success: false, error: "Failed to upload photo" };
  }
}

/**
 * Fetches all progress data for the authenticated member.
 */
export async function getMemberProgress() {
  try {
    const ctx = await requireActionContext(["MEMBER"]);

    const result = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });

      if (!member) return null;

      const [measurements, photos, goals] = await Promise.all([
        tx.progress.findMany({
          where: { memberId: member.id, tenantId: ctx.tenantId! },
          orderBy: { createdAt: "asc" },
          take: 100,
        }),
        tx.progressPhoto.findMany({
          where: { memberId: member.id, tenantId: ctx.tenantId! },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
        tx.goal.findMany({
          where: { memberId: member.id, tenantId: ctx.tenantId! },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
      ]);

      return { measurements, photos, goals };
    });

    if (!result) {
      return { success: false, error: "Member profile not found" };
    }

    return {
      success: true,
      data: serializeData(result),
    };
  } catch (error) {
    console.error("Error fetching progress:", error);
    return { success: false, error: "Failed to load progress data" };
  }
}

/**
 * Adds a new measurement entry.
 */
export async function addMeasurement(data: any) {
  try {
    const parsed = AddMeasurementSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const ctx = await requireActionContext(["MEMBER"]);
    const input = parsed.data;

    const progress = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return null;

      return tx.progress.create({
        data: {
          memberId: member.id,
          tenantId: ctx.tenantId!,
          weight: input.weight ?? undefined,
          height: input.height ?? undefined,
          bodyFat: input.bodyFat ?? undefined,
          chest: input.chest ?? undefined,
          waist: input.waist ?? undefined,
          hips: input.hips ?? undefined,
          biceps: input.biceps ?? undefined,
          thighs: input.thighs ?? undefined,
          shoulders: input.shoulders ?? undefined,
          forearms: input.forearms ?? undefined,
          calves: input.calves ?? undefined,
          neck: input.neck ?? undefined,
          notes: input.notes ?? undefined,
        },
      });
    });

    if (!progress) {
      return { success: false, error: "Member profile not found" };
    }

    revalidatePath("/member/progress");
    return { success: true, data: serializeData(progress) };
  } catch (error) {
    console.error("Error adding measurement:", error);
    return { success: false, error: "Failed to save measurement" };
  }
}

/**
 * Updates progress on a goal owned by the authenticated member.
 */
export async function updateGoalProgress(goalId: string, newValue: number) {
  try {
    const parsedVal = GoalValueSchema.safeParse(newValue);
    if (!parsedVal.success) {
      return { success: false, error: "Invalid goal value" };
    }

    const ctx = await requireActionContext(["MEMBER"]);

    const outcome = await withTenantRLS(ctx.rlsScope, async (tx) => {
      const member = await tx.member.findFirst({
        where: { userId: ctx.userId, tenantId: ctx.tenantId! },
        select: { id: true },
      });
      if (!member) return { error: "Member profile not found" as const };

      const goal = await tx.goal.findFirst({
        where: { id: goalId, tenantId: ctx.tenantId! },
      });
      if (!goal) return { error: "Goal not found" as const };

      if (goal.memberId !== member.id) {
        return { error: "Forbidden: You can only update your own goals" as const };
      }

      const isAchieved = parsedVal.data >= Number(goal.targetValue);

      await tx.goal.update({
        where: { id: goalId },
        data: {
          currentValue: parsedVal.data,
          isAchieved,
          achievedAt: isAchieved ? new Date() : null,
        },
      });

      return { ok: true as const };
    });

    if ("error" in outcome) {
      return { success: false, error: outcome.error };
    }

    revalidatePath("/member/progress");
    return { success: true };
  } catch {
    return { success: false, error: "Failed to update goal" };
  }
}
