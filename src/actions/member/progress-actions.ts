"use server";

import prisma from "@/lib/prisma";
import { auth } from "@/auth";
import { revalidatePath } from "next/cache";
import { mkdir, writeFile } from "fs/promises";
import { join } from "path";
import crypto from "crypto";
import { serializeData } from "@/lib/utils";

const ALLOWED_IMAGE_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/**
 * Adds a new progress photo.
 */
export async function addProgressPhoto(formData: FormData) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { success: false, error: "Unauthorized" };
    }

    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
    });

    if (!member) {
      return { success: false, error: "Member profile not found" };
    }

    const file = formData.get("file") as File | null;
    const rawPhotoType = (formData.get("photoType") as string) || "FRONT";
    const photoType = ["FRONT", "SIDE", "BACK"].includes(rawPhotoType) ? rawPhotoType : "FRONT";
    const weight = formData.get("weight") as string;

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

    const progressPhoto = await prisma.progressPhoto.create({
      data: {
        memberId: member.id,
        photoUrl,
        photoType,
        weight: weight ? parseFloat(weight) : null,
      },
    });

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
    const session = await auth();
    if (!session?.user?.id) {
      return { success: false, error: "Unauthorized" };
    }

    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
    });

    if (!member) {
      return { success: false, error: "Member profile not found" };
    }

    const [measurements, photos, goals] = await Promise.all([
      prisma.progress.findMany({
        where: { memberId: member.id },
        orderBy: { createdAt: "asc" },
        take: 100,
      }),
      prisma.progressPhoto.findMany({
        where: { memberId: member.id },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
      prisma.goal.findMany({
        where: { memberId: member.id },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    ]);

    return {
      success: true,
      data: serializeData({
        measurements,
        photos,
        goals,
      }),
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
    const session = await auth();
    if (!session?.user?.id) {
      return { success: false, error: "Unauthorized" };
    }

    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
    });

    if (!member) {
      return { success: false, error: "Member profile not found" };
    }

    const progress = await prisma.progress.create({
      data: {
        memberId: member.id,
        weight: data.weight ?? undefined,
        height: data.height ?? undefined,
        bodyFat: data.bodyFat ?? undefined,
        chest: data.chest ?? undefined,
        waist: data.waist ?? undefined,
        hips: data.hips ?? undefined,
        biceps: data.biceps ?? undefined,
        thighs: data.thighs ?? undefined,
        shoulders: data.shoulders ?? undefined,
        forearms: data.forearms ?? undefined,
        calves: data.calves ?? undefined,
        neck: data.neck ?? undefined,
        notes: data.notes ?? undefined,
      },
    });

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
    const session = await auth();
    if (!session?.user?.id) return { success: false, error: "Unauthorized" };

    const member = await prisma.member.findUnique({
      where: { userId: session.user.id },
    });
    if (!member) return { success: false, error: "Member profile not found" };

    const goal = await prisma.goal.findUnique({ where: { id: goalId } });
    if (!goal) return { success: false, error: "Goal not found" };

    if (goal.memberId !== member.id) {
      return { success: false, error: "Forbidden: You can only update your own goals" };
    }

    const isAchieved = newValue >= Number(goal.targetValue);

    await prisma.goal.update({
      where: { id: goalId },
      data: {
        currentValue: newValue,
        isAchieved,
        achievedAt: isAchieved ? new Date() : null,
      },
    });

    revalidatePath("/member/progress");
    return { success: true };
  } catch {
    return { success: false, error: "Failed to update goal" };
  }
}
